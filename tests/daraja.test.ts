import "fake-indexeddb/auto";
import { randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireAdmin, Unauthorized } from "../server/auth";
import { apiErrorMessage } from "../src/lib/apiError";
import {
  buildStkPushBody, buildStkQueryBody, callbackUrlFor, DARAJA_TILL_TRANSACTION, DarajaError,
  evaluateCallback, foldStkQuery, nairobiTimestamp, newDarajaReference, normalizeShortcode,
  parseCallback, requestAccessToken, resetDarajaCache, SANDBOX_BUSINESS_SHORTCODE, SANDBOX_PASSKEY,
  SANDBOX_TILL_NUMBER, stkPassword, stkPush, testDarajaCredentials, validateDarajaInput,
  wholeShillingAmount, type DarajaCredentials,
} from "../server/daraja";
import { credentialsKeyReady, open, seal, SecretsError } from "../server/secrets";
import { db } from "../src/lib/db";
import {
  darajaInputReady, DarajaSetupError, darajaStatus, removeDarajaKeys, saveDarajaKeys,
  testDarajaKeys, type DarajaStatus,
} from "../src/lib/darajaKeys";

/*
 * Money straight into the shop's Till, so the careless way is not an option.
 *
 * These pin down the pieces a wrong guess would cost real money on: the
 * password and Nairobi timestamp Safaricom expects, a whole-shilling amount,
 * folding Safaricom's many answers into paid/pending/failed without guessing,
 * and refusing a callback whose amount or phone is not the one asked for. The
 * stored-key lock is tested too: sealed text must not open after tampering or
 * with another key.
 */

const KEY_B64 = randomBytes(32).toString("base64");

const creds: DarajaCredentials = {
  environment: "sandbox",
  businessShortcode: "174379",
  tillNumber: "174379",
  consumerKey: "ck_test_abc",
  consumerSecret: "cs_test_def",
  passkey: "pass_test_ghi",
};

function respond(body: unknown, status = 200) {
  return vi.fn(async (_url: string, _init: RequestInit) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

beforeEach(() => {
  process.env.DARAJA_CREDENTIALS_KEY = KEY_B64;
  resetDarajaCache();
});

afterEach(() => {
  delete process.env.DARAJA_CREDENTIALS_KEY;
  delete process.env.DARAJA_CALLBACK_URL;
  delete process.env.SHOP_SETUP_CODE;
  vi.unstubAllGlobals();
  resetDarajaCache();
});

describe("sealing the shop's keys", () => {
  it("opens what it sealed", () => {
    const sealed = seal("consumer-secret-value");
    expect(sealed).not.toContain("consumer-secret-value");
    expect(open(sealed)).toBe("consumer-secret-value");
    expect(seal("")).toSatisfy((s: string) => open(s) === "");
  });

  it("seals equal values differently each time", () => {
    expect(seal("same")).not.toBe(seal("same"));
  });

  it("refuses a tampered value instead of returning nonsense", () => {
    const sealed = seal("passkey");
    const parts = sealed.split(".");
    parts[2] = parts[2][0] === "A" ? `B${parts[2].slice(1)}` : `A${parts[2].slice(1)}`;
    expect(() => open(parts.join("."))).toThrow(SecretsError);
    expect(() => open("not-sealed")).toThrow(/unreadable/i);
  });

  it("refuses to open with a different master key", () => {
    const sealed = seal("passkey");
    process.env.DARAJA_CREDENTIALS_KEY = randomBytes(32).toString("base64");
    expect(() => open(sealed)).toThrow(/could not be opened/i);
  });

  it("reports whether the deployment has a usable master key", () => {
    expect(credentialsKeyReady()).toBe(true);
    process.env.DARAJA_CREDENTIALS_KEY = "too-short";
    expect(credentialsKeyReady()).toBe(false);
    expect(() => seal("x")).toThrow(SecretsError);
    delete process.env.DARAJA_CREDENTIALS_KEY;
    expect(credentialsKeyReady()).toBe(false);
  });
});

describe("building Safaricom's request", () => {
  it("stamps the timestamp in Nairobi time, whatever the server zone", () => {
    expect(nairobiTimestamp(new Date("2026-01-15T10:30:45Z"))).toBe("20260115133045");
    expect(nairobiTimestamp(new Date("2026-01-15T22:30:00Z"))).toBe("20260116013000");
  });

  it("makes the password from Till, passkey and timestamp", () => {
    const timestamp = "20260115133045";
    const expected = Buffer.from(`174379pass_test_ghi${timestamp}`, "utf8").toString("base64");
    expect(stkPassword("174379", "pass_test_ghi", timestamp)).toBe(expected);
  });

  it("builds a Buy Goods STK push with the Store shortcode as the password and the Till as PartyB", () => {
    const reference = newDarajaReference();
    expect(reference).toMatch(/^DK[0-9A-F]{10}$/);
    expect(reference).toHaveLength(12);

    const timestamp = "20260115133045";
    const body = buildStkPushBody({
      businessShortcode: "4300000", tillNumber: "4399469", passkey: "pass_test_ghi", timestamp,
      phone: "254712345678", amount: 250, reference,
      callbackUrl: "https://duka.example/api/payments/daraja/callback",
    });
    expect(body).toMatchObject({
      BusinessShortCode: "4300000",
      TransactionType: DARAJA_TILL_TRANSACTION,
      Amount: 250,
      PartyA: "254712345678",
      PartyB: "4399469",
      PhoneNumber: "254712345678",
      CallBackURL: "https://duka.example/api/payments/daraja/callback",
      AccountReference: reference,
      Timestamp: timestamp,
      Password: stkPassword("4300000", "pass_test_ghi", timestamp),
    });
    expect(body.AccountReference.length).toBeLessThanOrEqual(12);
  });

  it("builds the status query with the same Store shortcode, password and timestamp as the push", () => {
    const timestamp = "20260115133045";
    expect(buildStkQueryBody({ businessShortcode: "4300000", passkey: "pass_test_ghi", timestamp, checkoutRequestId: "ws_CO_1" }))
      .toEqual({
        BusinessShortCode: "4300000",
        Password: stkPassword("4300000", "pass_test_ghi", timestamp),
        Timestamp: timestamp,
        CheckoutRequestID: "ws_CO_1",
      });
  });

  it("refuses only whole-shilling amounts", () => {
    expect(wholeShillingAmount(250)).toBe(250);
    expect(wholeShillingAmount("120")).toBe(120);
    expect(() => wholeShillingAmount(250.5)).toThrow(/whole shillings/i);
    expect(() => wholeShillingAmount(0)).toThrow(/nothing to charge/i);
    expect(() => wholeShillingAmount(-5)).toThrow(/nothing to charge/i);
  });

  it("checks the Store shortcode, Till number and every key with plain messages", () => {
    expect(normalizeShortcode(" 174379 ")).toBe("174379");
    expect(() => normalizeShortcode("12")).toThrow(/Till number/i);
    expect(() => normalizeShortcode("12", "Store or Head Office shortcode")).toThrow(/Store or Head Office/i);

    const sandbox = validateDarajaInput({ environment: "sandbox", consumerKey: " ck ", consumerSecret: " cs " });
    expect(sandbox).toEqual({
      environment: "sandbox",
      businessShortcode: SANDBOX_BUSINESS_SHORTCODE,
      tillNumber: SANDBOX_TILL_NUMBER,
      consumerKey: "ck",
      consumerSecret: "cs",
      passkey: SANDBOX_PASSKEY,
    });

    const full = validateDarajaInput({
      environment: "live", businessShortcode: " 4300000 ", tillNumber: " 4399469 ",
      consumerKey: " ck ", consumerSecret: " cs ", passkey: " pk ",
    });
    expect(full).toEqual({
      environment: "live", businessShortcode: "4300000", tillNumber: "4399469",
      consumerKey: "ck", consumerSecret: "cs", passkey: "pk",
    });

    expect(() => validateDarajaInput({ ...full, environment: "mars" as never })).toThrow(/Sandbox/);
    expect(() => validateDarajaInput({ ...full, consumerKey: " " })).toThrow(/Consumer Key/);
    expect(() => validateDarajaInput({ ...full, consumerSecret: "" })).toThrow(/Consumer Secret/);
    expect(() => validateDarajaInput({ ...full, passkey: "" })).toThrow(/Passkey/);
    expect(() => validateDarajaInput({ ...full, businessShortcode: "abc" })).toThrow(/Store or Head Office/);
    expect(() => validateDarajaInput({ ...full, tillNumber: "12" })).toThrow(/Till number/);
  });

  it("works out the public HTTPS callback from the deployment that received the request", () => {
    expect(callbackUrlFor("duka.example", "https")).toBe("https://duka.example/api/payments/daraja/callback");
    process.env.DARAJA_CALLBACK_URL = "https://shop.co.ke/api/payments/daraja/callback";
    expect(callbackUrlFor("duka.example")).toBe("https://shop.co.ke/api/payments/daraja/callback");
    delete process.env.DARAJA_CALLBACK_URL;
    expect(() => callbackUrlFor(undefined)).toThrow(DarajaError);
  });
});

describe("reading Safaricom's answers", () => {
  it("treats processing as pending, zero as paid and any other code as failed", () => {
    expect(foldStkQuery({ ResponseCode: "0", errorCode: "500.001.1001", errorMessage: "The transaction is being processed" }).state).toBe("pending");
    expect(foldStkQuery({ ResponseCode: "0" }).state).toBe("pending");
    expect(foldStkQuery({ ResultCode: "0", ResultDesc: "ok" })).toMatchObject({ state: "paid", resultCode: "0" });
    expect(foldStkQuery({ ResultCode: 0, ResultDesc: "ok" })).toMatchObject({ state: "paid", resultCode: "0" });
    expect(foldStkQuery({ ResultCode: "1032", ResultDesc: "Cancelled by user" })).toMatchObject({ state: "failed", message: "Cancelled by user" });
  });

  it("refuses to call a confusing answer paid", () => {
    expect(() => foldStkQuery(null)).toThrow(DarajaError);
    expect(() => foldStkQuery({ errorMessage: "Something else entirely" }, 400)).toThrow(DarajaError);
  });

  it("pulls the receipt, amount and phone out of Safaricom's callback", () => {
    const payload = {
      Body: {
        stkCallback: {
          MerchantRequestID: "29115-34620561-1",
          CheckoutRequestID: "ws_CO_191220191020363925",
          ResultCode: 0,
          ResultDesc: "The service request is processed successfully.",
          CallbackMetadata: {
            Item: [
              { Name: "Amount", Value: 250 },
              { Name: "MpesaReceiptNumber", Value: "NLJ7RT61SV" },
              { Name: "TransactionDate", Value: 20191219102115 },
              { Name: "PhoneNumber", Value: 254712345678 },
            ],
          },
        },
      },
    };
    expect(parseCallback(payload)).toMatchObject({
      checkoutRequestId: "ws_CO_191220191020363925",
      resultCode: 0,
      amount: 250,
      receipt: "NLJ7RT61SV",
      phone: "254712345678",
    });
    expect(parseCallback({ Body: { somethingElse: true } })).toBeNull();
    expect(parseCallback("nonsense")).toBeNull();
  });

  const charge = { reference: "DK123", phone: "254712345678", amount: 250, status: "pending" };
  const good = {
    checkoutRequestId: "ws_CO_1", merchantRequestId: "m1", resultCode: 0, resultDesc: "ok",
    amount: 250, receipt: "NLJ7RT61SV", phone: "254712345678",
  };

  it("marks a matching success paid", () => {
    expect(evaluateCallback(charge, good)).toMatchObject({ state: "paid", amountPaid: 250, code: "NLJ7RT61SV" });
  });

  it("refuses a success for a different amount, phone, or with no receipt", () => {
    expect(evaluateCallback(charge, { ...good, amount: 249 })).toMatchObject({ state: "failed", resultCode: "amount_mismatch" });
    expect(evaluateCallback(charge, { ...good, phone: "254711111111" })).toMatchObject({ state: "failed", resultCode: "phone_mismatch" });
    expect(evaluateCallback(charge, { ...good, receipt: undefined })).toMatchObject({ state: "failed" });
    expect(evaluateCallback(charge, { ...good, amount: undefined })).toMatchObject({ state: "failed" });
  });

  it("treats a non-zero callback result as failed, with Safaricom's reason", () => {
    expect(evaluateCallback(charge, { ...good, resultCode: 1032, resultDesc: "Request cancelled by user" }))
      .toEqual({ state: "failed", resultCode: "1032", resultDesc: "Request cancelled by user" });
  });
});

describe("talking to Safaricom", () => {
  it("trades the key and secret for a token, then pushes with it", async () => {
    const fetchMock = vi.fn(async (url: string, _init: RequestInit) => {
      if (String(url).includes("/oauth/")) {
        return new Response(JSON.stringify({ access_token: "tok_1", expires_in: "3599" }), { status: 200 });
      }
      return new Response(JSON.stringify({
        MerchantRequestID: "m-1", CheckoutRequestID: "ws_CO_1", ResponseCode: "0", ResponseDescription: "Success",
      }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const pushed = await stkPush(creds, {
      phone: "254712345678", amount: 250,
      callbackUrl: "https://duka.example/api/payments/daraja/callback",
      reference: "DK1234567890", timestamp: "20260115133045",
    });
    expect(pushed).toMatchObject({ checkoutRequestId: "ws_CO_1", merchantRequestId: "m-1", reference: "DK1234567890" });

    const [oauthUrl, oauthInit] = fetchMock.mock.calls[0];
    expect(String(oauthUrl)).toBe("https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials");
    expect((oauthInit.headers as Record<string, string>).authorization)
      .toBe(`Basic ${Buffer.from("ck_test_abc:cs_test_def").toString("base64")}`);

    const [pushUrl, pushInit] = fetchMock.mock.calls[1];
    expect(String(pushUrl)).toBe("https://sandbox.safaricom.co.ke/mpesa/stkpush/v1/processrequest");
    expect((pushInit.headers as Record<string, string>).authorization).toBe("Bearer tok_1");
    const body = JSON.parse(String(pushInit.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      BusinessShortCode: "174379", Amount: 250, PartyA: "254712345678", PartyB: "174379",
      PhoneNumber: "254712345678", TransactionType: DARAJA_TILL_TRANSACTION,
      Timestamp: "20260115133045", AccountReference: "DK1234567890",
    });
    expect(body.Password).toBe(stkPassword("174379", "pass_test_ghi", "20260115133045"));
  });

  it("reuses a fresh token instead of asking every time", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      String(url).includes("/oauth/")
        ? new Response(JSON.stringify({ access_token: "tok_1", expires_in: 3600 }), { status: 200 })
        : new Response(JSON.stringify({ CheckoutRequestID: "ws_CO_1", ResponseCode: "0" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await requestAccessToken(creds);
    await requestAccessToken(creds);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("gets a new token once when Safaricom says the old one expired", async () => {
    let oauthCalls = 0;
    let pushCalls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes("/oauth/")) {
        oauthCalls += 1;
        return new Response(JSON.stringify({ access_token: `tok_${oauthCalls}`, expires_in: 3600 }), { status: 200 });
      }
      pushCalls += 1;
      if (pushCalls === 1) return new Response(JSON.stringify({ errorMessage: "Invalid token" }), { status: 401 });
      return new Response(JSON.stringify({ CheckoutRequestID: "ws_CO_2", ResponseCode: "0" }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const pushed = await stkPush(creds, {
      phone: "254712345678", amount: 100, callbackUrl: "https://duka.example/api/payments/daraja/callback", reference: "DKAAAAAAAAAA",
    });
    expect(pushed.checkoutRequestId).toBe("ws_CO_2");
    expect(oauthCalls).toBe(2);
    expect(pushCalls).toBe(2);
  });

  it("repeats Safaricom's own refusal reason", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) =>
      String(url).includes("/oauth/")
        ? new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 })
        : new Response(JSON.stringify({ ResponseCode: "1", ResponseDescription: "Invalid shortcode" }), { status: 200 })));

    await expect(stkPush(creds, {
      phone: "254712345678", amount: 100, callbackUrl: "https://duka.example/api/payments/daraja/callback", reference: "DKAAAAAAAAAA",
    })).rejects.toThrow("Invalid shortcode");
  });

  it("tests typed keys against OAuth without sending a prompt", async () => {
    const fetchMock = respond({ access_token: "tok", expires_in: "3599" });
    vi.stubGlobal("fetch", fetchMock);
    const result = await testDarajaCredentials({ ...creds });
    expect(result.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/oauth/v1/generate");
  });

  it("reports a wrong key or secret from OAuth as a refusal", async () => {
    vi.stubGlobal("fetch", respond({ error: "invalid_client", error_description: "Invalid credentials" }, 400));
    await expect(testDarajaCredentials({ ...creds })).rejects.toThrow(/Invalid credentials/);
  });

  it("says plainly when the server cannot reach Safaricom, and names Live or Sandbox on a key refusal", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    await expect(requestAccessToken({ ...creds, consumerKey: "ck_net" }, { force: true }))
      .rejects.toThrow(/could not be reached from the shop's server/);

    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 400 })));
    await expect(testDarajaCredentials({ ...creds, environment: "live", consumerKey: "ck_live" }))
      .rejects.toThrow(/match the Live app on the Daraja portal/);
    log.mockRestore();
  });
});

describe("who may change the shop's keys", () => {
  const req = (headers: Record<string, string>) => ({ headers }) as unknown as IncomingMessage;

  it("lets the shop's setup code save keys before this till has paired", async () => {
    process.env.SHOP_SETUP_CODE = "shop-code-123";
    expect(await requireAdmin(req({ "x-shop-setup-code": "shop-code-123" }))).toEqual({ kind: "setup", label: "setup-code" });
  });

  it("refuses a wrong setup code, a missing one, or none set on the server", async () => {
    process.env.SHOP_SETUP_CODE = "shop-code-123";
    await expect(requireAdmin(req({ "x-shop-setup-code": "nope" }))).rejects.toBeInstanceOf(Unauthorized);
    await expect(requireAdmin(req({}))).rejects.toBeInstanceOf(Unauthorized);
    delete process.env.SHOP_SETUP_CODE;
    await expect(requireAdmin(req({ "x-shop-setup-code": "shop-code-123" }))).rejects.toBeInstanceOf(Unauthorized);
  });
});

describe("the till sending keys once to the server", () => {
  const headersOf = (init: RequestInit) => init.headers as Record<string, string>;
  const input = {
    environment: "sandbox" as const, businessShortcode: "", tillNumber: "",
    consumerKey: "ck", consumerSecret: "cs", passkey: "",
  };
  const status = (over: Partial<DarajaStatus> = {}): DarajaStatus => ({
    configured: true, stored: true, environment: "live", businessShortcode: "4300000",
    tillNumber: "4399469", updatedAt: 1700000000000, credentialsKey: true, ...over,
  });

  it("uses the setup code header when this till has not paired yet", async () => {
    await db.syncState.clear();
    const fetchMock = respond({ status: status({ configured: false, stored: false, environment: null, businessShortcode: null, tillNumber: null }), message: "saved" });
    vi.stubGlobal("fetch", fetchMock);

    const result = await saveDarajaKeys(input, "shop-code-123");
    expect(result.message).toBe("saved");
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("/api/payments/daraja");
    expect(init.method).toBe("POST");
    expect(headersOf(init)["x-shop-setup-code"]).toBe("shop-code-123");
    expect(headersOf(init).authorization).toBeUndefined();
    expect(JSON.parse(String(init.body))).toEqual({ action: "save", ...input });
  });

  it("uses the till's own token once it is paired", async () => {
    await db.syncState.put({ id: "sync", cursor: 0, deviceId: "d1", token: "tok", lastSyncAt: null, lastError: null });
    const fetchMock = respond(status());
    vi.stubGlobal("fetch", fetchMock);

    const result = await darajaStatus();
    expect(result).toMatchObject({
      configured: true, stored: true, environment: "live",
      businessShortcode: "4300000", tillNumber: "4399469",
    });
    expect(headersOf(fetchMock.mock.calls[0][1]).authorization).toBe("Bearer tok");
  });

  it("refuses to call the server with no token and no setup code", async () => {
    await db.syncState.clear();
    await expect(darajaStatus()).rejects.toBeInstanceOf(DarajaSetupError);
  });

  it("sends test and remove requests with the right method and body", async () => {
    await db.syncState.put({ id: "sync", cursor: 0, deviceId: "d1", token: "tok", lastSyncAt: null, lastError: null });
    const fetchMock = respond({ ok: true, message: "fine" });
    vi.stubGlobal("fetch", fetchMock);

    await testDarajaKeys(input);
    expect(fetchMock.mock.calls[0][1].method).toBe("POST");
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toEqual({
      action: "test", environment: "sandbox", consumerKey: "ck", consumerSecret: "cs",
    });

    await testDarajaKeys();
    expect(JSON.parse(String(fetchMock.mock.calls[1][1].body))).toEqual({ action: "test" });

    await removeDarajaKeys();
    expect(fetchMock.mock.calls[2][1].method).toBe("DELETE");
  });

  it("allows sandbox with only a key and secret, and live only with both numbers and a passkey", () => {
    const base = { businessShortcode: "", tillNumber: "", consumerKey: "", consumerSecret: "", passkey: "" };
    expect(darajaInputReady({ ...base, environment: "sandbox", consumerKey: "ck", consumerSecret: "cs" })).toBe(true);
    expect(darajaInputReady({ ...base, environment: "sandbox", consumerKey: "ck" })).toBe(false);
    expect(darajaInputReady({
      ...base, environment: "live", consumerKey: "ck", consumerSecret: "cs", passkey: "pk",
    })).toBe(false);
    expect(darajaInputReady({
      ...base, environment: "live", consumerKey: "ck", consumerSecret: "cs", passkey: "pk",
      businessShortcode: "4300000", tillNumber: "4399469",
    })).toBe(true);
  });

  it("lets a saved live setup change its numbers without typing the keys again", () => {
    const savedLive = status();
    expect(darajaInputReady({
      environment: "live", businessShortcode: "4300000", tillNumber: "4399469",
      consumerKey: "", consumerSecret: "", passkey: "",
    }, savedLive)).toBe(true);
    expect(darajaInputReady({
      environment: "sandbox", businessShortcode: "", tillNumber: "",
      consumerKey: "", consumerSecret: "", passkey: "",
    }, savedLive)).toBe(false);
  });

  it("repeats the server's plain reason when it refuses, and never reads keys back", async () => {
    await db.syncState.put({ id: "sync", cursor: 0, deviceId: "d1", token: "tok", lastSyncAt: null, lastError: null });
    vi.stubGlobal("fetch", respond({ error: "This deployment has no credential key yet" }, 503));
    await expect(saveDarajaKeys(input)).rejects.toThrow("no credential key yet");
  });

  it("reads a useful message from an error object instead of showing [object Object]", async () => {
    await db.syncState.put({ id: "sync", cursor: 0, deviceId: "d1", token: "tok", lastSyncAt: null, lastError: null });
    vi.stubGlobal("fetch", respond({ error: { code: "500", message: "Something broke upstream" } }, 500));
    await expect(saveDarajaKeys(input)).rejects.toThrow("Something broke upstream");
  });

  it("explains plainly when the shop's server does not have the key endpoint yet", async () => {
    await db.syncState.put({ id: "sync", cursor: 0, deviceId: "d1", token: "tok", lastSyncAt: null, lastError: null });
    vi.stubGlobal("fetch", respond({ error: { code: "404", message: "The page could not be found" } }, 404));
    await expect(saveDarajaKeys(input)).rejects.toThrow(/does not have the Safaricom key feature yet/);
  });
});

describe("reading error bodies from the server", () => {
  it("handles plain strings, nested errors, code-only errors and anything else", () => {
    expect(apiErrorMessage({ error: "plain words" }, 400)).toBe("plain words");
    expect(apiErrorMessage({ error: { code: "500", message: "Nested reason" } }, 500)).toBe("Nested reason");
    expect(apiErrorMessage({ error: { code: "NOT_FOUND" } }, 404)).toBe("The server refused that (NOT_FOUND).");
    expect(apiErrorMessage({ message: "Top level reason" }, 502)).toBe("Top level reason");
    expect(apiErrorMessage(null, 503)).toBe("The server refused that (503).");
    expect(apiErrorMessage("<html>not json</html>", 500)).toBe("The server refused that (500).");
  });
});
