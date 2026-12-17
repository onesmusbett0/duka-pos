import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chargeMpesa, emailFor, fromSubunit, mpesaCodeFrom, mpesaState, PaystackError,
  paystackConfigured, paystackMode, toSubunit, verifyMpesa,
} from "../server/paystack";
import { checkMpesaPayment, PaymentsError, providerLabel, refreshPaymentCheck, shopPayments, startMpesaPayment, waitForMpesa, type MpesaCheck } from "../src/lib/payments";
import { formatPhone, isKenyanPhone, normalizePhone } from "../shared/phone";
import { db } from "../src/lib/db";

/*
 * Money, so the careless way is not an option.
 *
 * These pin down the three things a wrong guess would cost real money on: the
 * amount must reach Paystack in cents, the phone must reach it in the shape
 * Paystack's Kenya pages ask for, and a payment that is still being approved
 * must never be mistaken for one that failed. The waiting loop is exercised with
 * the sleep handed in, so the tests stay quick even though the real wait is
 * about three minutes.
 */

const KEY = "sk_test_9f2a";

/** A stand-in for fetch that answers once, in JSON. */
function respond(body: unknown, status = 200) {
  return vi.fn(async (_url: string, _init: RequestInit) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

const headersOf = (init: RequestInit) => init.headers as Record<string, string>;

afterEach(() => {
  delete process.env.PAYSTACK_SECRET_KEY;
  delete process.env.PAYSTACK_EMAIL;
  vi.unstubAllGlobals();
});

describe("charging M-Pesa", () => {
  it("sends cents, a country code and the provider Paystack expects", async () => {
    process.env.PAYSTACK_SECRET_KEY = KEY;
    const fetchMock = respond({ status: true, data: { reference: "duka-1", status: "pay_offline", display_text: "Check your phone" } });
    vi.stubGlobal("fetch", fetchMock);

    const charge = await chargeMpesa({ phone: "0712 345 678", amount: 250.5 });
    expect(charge.reference).toBe("duka-1");
    expect(charge.displayText).toBe("Check your phone");

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://api.paystack.co/charge");
    expect(init.method).toBe("POST");
    expect(headersOf(init).authorization).toBe(`Bearer ${KEY}`);

    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.amount).toBe(25050);
    expect(body.currency).toBe("KES");
    expect(body.mobile_money).toEqual({ phone: "+254712345678", provider: "mpesa" });
    expect(body.reference).toMatch(/^duka-/);
    expect(body.email).toBe("254712345678@example.com");
  });

  it("gives every attempt its own reference, so a retry is a new charge", async () => {
    process.env.PAYSTACK_SECRET_KEY = KEY;
    const fetchMock = respond({ status: true, data: { reference: "duka-1", status: "pay_offline" } });
    vi.stubGlobal("fetch", fetchMock);

    await chargeMpesa({ phone: "0712345678", amount: 100 });
    await chargeMpesa({ phone: "0712345678", amount: 100 });

    const sent = fetchMock.mock.calls.map(([, init]) => (JSON.parse(String(init.body)) as { reference: string }).reference);
    expect(sent[0]).toMatch(/^duka-/);
    expect(sent[0]).not.toBe(sent[1]);
  });

  it("refuses a number that is not Kenyan before spending a request", async () => {
    process.env.PAYSTACK_SECRET_KEY = KEY;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(chargeMpesa({ phone: "12345", amount: 100 })).rejects.toThrow(/Kenyan/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses to charge nothing", async () => {
    process.env.PAYSTACK_SECRET_KEY = KEY;
    await expect(chargeMpesa({ phone: "0712345678", amount: 0 })).rejects.toThrow(/nothing to charge/);
  });

  it("says so plainly when the shop has no key", async () => {
    await expect(chargeMpesa({ phone: "0712345678", amount: 100 })).rejects.toBeInstanceOf(PaystackError);
  });

  it("repeats Paystack's own reason when it refuses", async () => {
    process.env.PAYSTACK_SECRET_KEY = KEY;
    vi.stubGlobal("fetch", respond({ status: false, message: "Amount is below the minimum" }, 400));
    await expect(chargeMpesa({ phone: "0712345678", amount: 1 })).rejects.toThrow("Amount is below the minimum");
  });
});

describe("checking what happened", () => {
  it("turns a successful verification into a paid result with the code", async () => {
    process.env.PAYSTACK_SECRET_KEY = KEY;
    const fetchMock = respond({ status: true, data: { status: "success", amount: 25050, receipt_number: "QK123ABC", message: null } });
    vi.stubGlobal("fetch", fetchMock);

    const result = await verifyMpesa("duka-1");
    expect(result).toMatchObject({ state: "paid", code: "QK123ABC", amount: 250.5 });
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://api.paystack.co/transaction/verify/duka-1");
  });

  it("keeps a payment that is still being approved open", async () => {
    process.env.PAYSTACK_SECRET_KEY = KEY;
    vi.stubGlobal("fetch", respond({ status: true, data: { status: "pay_offline", amount: 25050 } }));
    expect((await verifyMpesa("duka-1")).state).toBe("pending");
  });

  it("passes on why a payment failed, and no code", async () => {
    process.env.PAYSTACK_SECRET_KEY = KEY;
    vi.stubGlobal("fetch", respond({ status: true, data: { status: "failed", amount: 25050, message: "Insufficient funds", gateway_response: "Declined" } }));
    const result = await verifyMpesa("duka-1");
    expect(result.state).toBe("failed");
    expect(result.message).toBe("Insufficient funds");
    expect(result.code).toBeUndefined();
  });

  it("folds Paystack's many statuses into three, never guessing at a loss", () => {
    expect(mpesaState("success")).toBe("paid");
    expect(mpesaState("failed")).toBe("failed");
    expect(mpesaState("reversed")).toBe("failed");
    for (const unfinished of ["pay_offline", "ongoing", "pending", "processing", "queued", "abandoned", ""]) {
      expect(mpesaState(unfinished)).toBe("pending");
    }
  });

  it("finds the M-Pesa code wherever Paystack put it", () => {
    expect(mpesaCodeFrom({ receipt_number: "A" })).toBe("A");
    expect(mpesaCodeFrom({ authorization: { receipt_number: "B" } })).toBe("B");
    expect(mpesaCodeFrom({ metadata: { receipt_number: "C" } })).toBe("C");
    expect(mpesaCodeFrom({ metadata: "not an object" })).toBeUndefined();
    expect(mpesaCodeFrom({})).toBeUndefined();
  });
});

describe("money and identity", () => {
  it("counts shillings as cents in both directions", () => {
    expect(toSubunit(250)).toBe(25000);
    expect(toSubunit(0.1 + 0.2)).toBe(30);
    expect(fromSubunit(25050)).toBe(250.5);
  });

  it("derives an email from the phone, or uses the shop's own", () => {
    expect(emailFor("254712345678")).toBe("254712345678@example.com");
    process.env.PAYSTACK_EMAIL = "till@shop.co.ke";
    expect(emailFor("254712345678")).toBe("till@shop.co.ke");
  });

  it("reports the mode without ever returning the key", () => {
    expect(paystackConfigured()).toBe(false);
    expect(paystackMode()).toBeNull();
    process.env.PAYSTACK_SECRET_KEY = "sk_test_abc";
    expect(paystackConfigured()).toBe(true);
    expect(paystackMode()).toBe("test");
    process.env.PAYSTACK_SECRET_KEY = "sk_live_abc";
    expect(paystackMode()).toBe("live");
    process.env.PAYSTACK_SECRET_KEY = "not-a-paystack-key";
    expect(paystackMode()).toBeNull();
  });
});

describe("Kenyan phone numbers", () => {
  it("accepts the ways a shopkeeper might write one", () => {
    expect(normalizePhone("0712 345 678")).toBe("254712345678");
    expect(normalizePhone("+254 712 345 678")).toBe("254712345678");
    expect(normalizePhone("0712-345-678")).toBe("254712345678");
    expect(normalizePhone("0112345678")).toBe("254112345678");
    expect(normalizePhone("712345678")).toBe("254712345678");
  });

  it("refuses what is not a Kenyan mobile", () => {
    expect(normalizePhone("999")).toBeNull();
    expect(normalizePhone("")).toBeNull();
    expect(normalizePhone("0812345678")).toBeNull();
    expect(isKenyanPhone("12345")).toBe(false);
  });

  it("reads a number back the way a Kenyan says it", () => {
    expect(formatPhone("254712345678")).toBe("0712 345 678");
    expect(isKenyanPhone("0712345678")).toBe(true);
  });
});

describe("the till asking the shop's server for money", () => {
  it("will not ask unless the till is paired", async () => {
    await db.syncState.clear();
    await expect(startMpesaPayment("0712345678", 250)).rejects.toBeInstanceOf(PaymentsError);
  });

  it("sends the till's token and the phone the server expects", async () => {
    await db.syncState.put({ id: "sync", cursor: 0, deviceId: "d1", token: "tok", lastSyncAt: null, lastError: null });
    const fetchMock = respond({ reference: "duka-9", displayText: "Check your phone" });
    vi.stubGlobal("fetch", fetchMock);

    const started = await startMpesaPayment("0712 345 678", 250);
    expect(started.reference).toBe("duka-9");

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("/api/payments/mpesa");
    expect(headersOf(init).authorization).toBe("Bearer tok");
    expect(JSON.parse(String(init.body))).toEqual({ phone: "254712345678", amount: 250 });
  });

  it("repeats the server's reason when a payment is refused", async () => {
    await db.syncState.put({ id: "sync", cursor: 0, deviceId: "d1", token: "tok", lastSyncAt: null, lastError: null });
    vi.stubGlobal("fetch", respond({ error: "Online payments are not set up on this shop's server." }, 503));
    await expect(startMpesaPayment("0712345678", 250)).rejects.toThrow("not set up");
  });

  it("asks about one payment by its reference", async () => {
    await db.syncState.put({ id: "sync", cursor: 0, deviceId: "d1", token: "tok", lastSyncAt: null, lastError: null });
    const fetchMock = respond({ state: "pending", message: "Still waiting", amount: 250 });
    vi.stubGlobal("fetch", fetchMock);

    const result = await checkMpesaPayment("duka-9");
    expect(result.state).toBe("pending");
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/payments/mpesa?reference=duka-9");
    expect(headersOf(fetchMock.mock.calls[0][1]).authorization).toBe("Bearer tok");
  });
});

describe("waiting for the customer's answer", () => {
  const pending = async (): Promise<MpesaCheck> => ({ state: "pending", message: "", amount: 250 });

  it("returns as soon as the payment is paid", async () => {
    let calls = 0;
    const result = await waitForMpesa("r", {}, {
      timeout: 10_000, interval: 1, sleep: async () => {},
      check: async () => {
        calls += 1;
        return calls < 3
          ? { state: "pending", message: "", amount: 250 }
          : { state: "paid", code: "QK1", message: "Payment received.", amount: 250 };
      },
    });
    expect(calls).toBe(3);
    expect(result?.state).toBe("paid");
    expect(result?.code).toBe("QK1");
  });

  it("stops at a failure and keeps the reason", async () => {
    const result = await waitForMpesa("r", {}, {
      timeout: 10_000, interval: 1, sleep: async () => {},
      check: async () => ({ state: "failed", message: "Insufficient funds", amount: 250 }),
    });
    expect(result?.state).toBe("failed");
    expect(result?.message).toBe("Insufficient funds");
  });

  it("gives up when nobody answers in time", async () => {
    const result = await waitForMpesa("r", {}, { timeout: 50, interval: 10, sleep: async () => {}, check: pending });
    expect(result).toBeNull();
  });

  it("stops when the shopkeeper walks away", async () => {
    const signal = { cancel: false };
    let sleeps = 0;
    const result = await waitForMpesa("r", signal, {
      timeout: 10_000, interval: 1,
      sleep: async () => { sleeps += 1; if (sleeps === 2) signal.cancel = true; },
      check: pending,
    });
    expect(result).toBeNull();
    expect(sleeps).toBe(2);
  });

  it("treats a dropped connection as a blip, not a lost payment", async () => {
    let calls = 0;
    const result = await waitForMpesa("r", {}, {
      timeout: 10_000, interval: 1, sleep: async () => {},
      check: async () => {
        calls += 1;
        if (calls === 1) throw new PaymentsError("No internet, so the payment request could not be sent.");
        return { state: "paid", code: "QK2", message: "Payment received.", amount: 250 };
      },
    });
    expect(calls).toBe(2);
    expect(result?.state).toBe("paid");
  });

  it("stops at once when the server refuses the ask", async () => {
    let calls = 0;
    await expect(waitForMpesa("r", {}, {
      timeout: 10_000, interval: 1, sleep: async () => {},
      check: async () => { calls += 1; throw new PaymentsError("Unknown device token", 401); },
    })).rejects.toThrow("Unknown device token");
    expect(calls).toBe(1);
  });
});

describe("asking the server how it takes money", () => {
  it("reads the mode and provider from the health answer", async () => {
    refreshPaymentCheck();
    vi.stubGlobal("fetch", respond({ ok: true, env: { paystack: true, paystackMode: "test", daraja: false, darajaMode: null } }));
    expect(await shopPayments()).toEqual({ configured: true, mode: "test", provider: "paystack", reachable: true });
  });

  it("uses Safaricom Daraja ahead of Paystack when the shop has saved keys", async () => {
    refreshPaymentCheck();
    vi.stubGlobal("fetch", respond({ ok: true, env: { paystack: true, paystackMode: "live", daraja: true, darajaMode: "test" } }));
    expect(await shopPayments()).toEqual({ configured: true, mode: "test", provider: "daraja", reachable: true });
  });

  it("uses live Daraja when its keys are live", async () => {
    refreshPaymentCheck();
    vi.stubGlobal("fetch", respond({ ok: true, env: { paystack: false, paystackMode: null, daraja: true, darajaMode: "live" } }));
    expect(await shopPayments()).toEqual({ configured: true, mode: "live", provider: "daraja", reachable: true });
  });

  it("says no provider when neither is set up", async () => {
    refreshPaymentCheck();
    vi.stubGlobal("fetch", respond({ ok: true, env: { paystack: false, paystackMode: null, daraja: false, darajaMode: null } }));
    expect(await shopPayments()).toEqual({ configured: false, mode: null, provider: null, reachable: true });
  });

  it("names each provider plainly for the counter", () => {
    expect(providerLabel("daraja")).toBe("Safaricom");
    expect(providerLabel("paystack")).toBe("Paystack");
    expect(providerLabel(null)).toBe("The payment provider");
  });

  it("says the server could not be asked, rather than that it said no", async () => {
    refreshPaymentCheck();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    expect(await shopPayments()).toEqual({ configured: false, mode: null, provider: null, reachable: false });
  });
});