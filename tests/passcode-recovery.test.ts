import "fake-indexeddb/auto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requireSetupCode, Unauthorized } from "../server/auth";
import verifyHandler from "../api/recovery/verify";
import { db, hashPasscode, verifyPasscode, type Settings } from "../src/lib/db";
import { buildBackupObject } from "../src/lib/backup";
import { importBackup, settingsForBackup } from "../src/lib/repositories";
import { verifyShopSetupCode } from "../src/lib/recovery";

/*
 * Losing the six-digit passcode must not mean losing the shop. The owner can
 * prove they know the shop setup code to the server, then save a fresh hash on
 * the till; nothing about the passcode leaves the device, and a backup restore
 * never brings an old passcode back.
 */

const req = (headers: Record<string, string>, method = "POST") =>
  ({ headers, method }) as unknown as IncomingMessage;

function recorder() {
  let body = "";
  const res = {
    statusCode: 0,
    setHeader: () => {},
    end: (chunk?: string) => { body = chunk ?? ""; },
  } as unknown as ServerResponse;
  return {
    res,
    result: () => ({ status: res.statusCode, body: body ? JSON.parse(body) : null }),
  };
}

const settings = (over: Partial<Settings> = {}): Settings => ({
  id: "shop", setupDone: true, shopName: "Mwangi Mart", owner: "Grace", location: "Kilimani",
  phone: "", till: "", kraPin: "", vatEnabled: true, passcodeHash: "local-hash", passcodeSalt: "local-salt",
  theme: "light", paperWidth: 80, autoPrint: false, beep: true, scannerPrefix: "", scannerSuffix: "",
  receiptMessage: "", printerName: "", lastBackupAt: null, receiptCounter: 1, ...over,
});

beforeEach(async () => {
  delete process.env.SHOP_SETUP_CODE;
  await Promise.all([db.products.clear(), db.sales.clear(), db.saleItems.clear(), db.settings.clear(), db.outbox.clear()]);
});

afterEach(() => {
  delete process.env.SHOP_SETUP_CODE;
  vi.unstubAllGlobals();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("checking the shop setup code for passcode recovery", () => {
  it("accepts the deployment's setup code and refuses anything else", async () => {
    process.env.SHOP_SETUP_CODE = "shop-code-123";
    await expect(requireSetupCode(req({ "x-shop-setup-code": "shop-code-123" }))).resolves.toBeUndefined();
    await expect(requireSetupCode(req({ "x-shop-setup-code": "nope" }))).rejects.toThrow("isn't right");
    await expect(requireSetupCode(req({}))).rejects.toBeInstanceOf(Unauthorized);
  });

  it("stays closed when the deployment has no setup code", async () => {
    await expect(requireSetupCode(req({ "x-shop-setup-code": "shop-code-123" }))).rejects.toThrow(/no shop setup code/);
  });

  it("answers the recovery endpoint only for the right code and method", async () => {
    process.env.SHOP_SETUP_CODE = "shop-code-123";

    const ok = recorder();
    await verifyHandler(req({ "x-shop-setup-code": "shop-code-123" }), ok.res);
    expect(ok.result()).toEqual({ status: 200, body: { ok: true } });

    const wrong = recorder();
    await verifyHandler(req({ "x-shop-setup-code": "nope" }), wrong.res);
    expect(wrong.result()).toEqual({ status: 401, body: { error: "That shop setup code isn't right." } });

    const get = recorder();
    await verifyHandler(req({}, "GET"), get.res);
    expect(get.result().status).toBe(405);
  });

  it("sends the code once in the header and never stores it", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await verifyShopSetupCode("  shop-code-123  ");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/recovery/verify");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["x-shop-setup-code"]).toBe("shop-code-123");
    expect(init.body).toBeUndefined();
    expect(JSON.stringify(await db.settings.toArray())).not.toContain("shop-code-123");
  });

  it("explains a wrong code and an offline till in plain words", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ error: "That shop setup code isn't right." }), { status: 401 },
    )));
    await expect(verifyShopSetupCode("nope")).rejects.toThrow("That shop setup code isn't right.");

    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    await expect(verifyShopSetupCode("shop-code-123")).rejects.toThrow(/No internet/);
  });
});

describe("what a reset and a backup keep", () => {
  it("replaces the old passcode hash with the new one", async () => {
    const oldLock = await hashPasscode("123456");
    const before = settings({ passcodeHash: oldLock.hash, passcodeSalt: oldLock.salt });
    expect(await verifyPasscode("123456", before)).toBe(true);

    const newLock = await hashPasscode("654321");
    const after = { ...before, passcodeHash: newLock.hash, passcodeSalt: newLock.salt };
    expect(await verifyPasscode("123456", after)).toBe(false);
    expect(await verifyPasscode("654321", after)).toBe(true);
  });

  it("leaves passcode fields out of both local and cloud backups", async () => {
    await db.settings.put(settings({ passcodeHash: "secret-hash", passcodeSalt: "secret-salt" }));

    expect(settingsForBackup([settings({ passcodeHash: "secret-hash", passcodeSalt: "secret-salt" })])[0])
      .not.toHaveProperty("passcodeHash");
    const cloud = await buildBackupObject();
    expect(cloud.settings[0]).not.toHaveProperty("passcodeHash");
    expect(cloud.settings[0]).not.toHaveProperty("passcodeSalt");
    expect(JSON.stringify(cloud)).not.toContain("secret-hash");
  });

  it("keeps this till's lock when importing an older backup that still has a passcode", async () => {
    await db.settings.put(settings({ passcodeHash: "current-hash", passcodeSalt: "current-salt" }));
    const backup = {
      app: "duka", version: 1, exportedAt: new Date().toISOString(), products: [], sales: [], saleItems: [],
      settings: [{ ...settings({ shopName: "Restored Shop", passcodeHash: "old-hash", passcodeSalt: "old-salt" }) }],
    };
    const file = { text: async () => JSON.stringify(backup) } as unknown as File;

    await importBackup(file);

    const restored = await db.settings.get("shop");
    expect(restored?.shopName).toBe("Restored Shop");
    expect(restored?.passcodeHash).toBe("current-hash");
    expect(restored?.passcodeSalt).toBe("current-salt");
  });
});
