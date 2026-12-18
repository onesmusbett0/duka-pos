import "fake-indexeddb/auto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, uid, type Product } from "../src/lib/db";
import { enrollTill, queue, sync } from "../src/lib/sync/engine";

/*
 * Two real tills, one real shop.
 *
 * This runs the app's own sync engine over the deployed API and the live
 * database, with a fresh browser's worth of IndexedDB for each counter. It is
 * skipped unless DUKA_E2E is set, because it needs the network and the shop's
 * secrets:
 *
 *   $env:DUKA_E2E = "1"; npx vitest run tests/two-tills.e2e.test.ts
 *
 * The interesting case is the last one: an edit made on one counter while the
 * other was offline must not be undone when the offline one finally catches up.
 */

const enabled = process.env.DUKA_E2E === "1";
const base = process.env.DUKA_API_BASE ?? "https://duka-pos-eight.vercel.app";
const setupCode = process.env.SHOP_SETUP_CODE ?? "";
const TIMEOUT = 60_000;

// The engine speaks same-origin paths, as it does in the browser.
const realFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    realFetch(typeof input === "string" && input.startsWith("/") ? base + input : input, init)) as typeof fetch;
});
afterAll(() => { globalThis.fetch = realFetch; });

const TABLES = [
  "products", "sales", "saleItems", "stockMovements", "expenses", "settings",
  "outbox", "tombstones", "syncState",
] as const;

/** A brand new browser: nothing of the other till's copy survives. */
async function freshTill() {
  for (const table of TABLES) await db.table(table).clear();
}

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: uid(), name: "E2E Unga 2kg", price: 145, cost: 120, stock: 8, lowAt: 2,
    barcode: "6161100120006", category: "Staples", vat: true, sort: 0, ...overrides,
  };
}

const created: string[] = [];
const receiptCodes: string[] = [];

describe.skipIf(!enabled)("two tills and one shop", () => {
  beforeAll(() => {
    if (!setupCode) throw new Error("SHOP_SETUP_CODE is not set; run with the project's environment");
  });

  afterAll(async () => {
    // Leave the shop as it was found.
    const { neon } = await import("@neondatabase/serverless");
    const sql = neon(process.env.DATABASE_URL!);
    await sql`delete from products where id = any(${created})`;
    await sql`delete from devices where name like 'E2E %'`;
  });

  it("pairs the first counter and puts its till's data in the shop", async () => {
    await freshTill();
    const item = product({ name: "E2E First counter" });
    created.push(item.id);
    await db.products.put({ ...item, clientAt: Date.now() });
    await queue("products", item.id);

    const result = await enrollTill(setupCode, "E2E Counter one");
    expect(result.pushed).toBeGreaterThan(0);

    const state = await db.syncState.get("sync");
    expect(state?.deviceId).toBeTruthy();
    expect(state?.token).toHaveLength(64);
    expect(state?.receiptCode).toMatch(/^[A-Z]+$/);
    receiptCodes.push(state!.receiptCode!);
  }, TIMEOUT);

  it("shows the second counter the shop's data when it joins", async () => {
    await freshTill();
    await enrollTill(setupCode, "E2E Counter two", { adopt: true });
    const state = await db.syncState.get("sync");
    expect(state?.receiptCode).toMatch(/^[A-Z]+$/);
    expect(receiptCodes).not.toContain(state?.receiptCode);

    // Whatever the first counter pushed is now on this one, from the shop.
    const mine = (await db.products.toArray()).find((p) => p.name === "E2E First counter");
    expect(mine).toBeDefined();
    expect(mine?.price).toBe(145);
    expect(mine?.clientAt).toBeTypeOf("number");
  }, TIMEOUT);

  it("carries a change from the second counter back to the first", async () => {
    await freshTill();
    await enrollTill(setupCode, "E2E Counter two", { adopt: true });

    const mine = (await db.products.toArray()).find((p) => p.name === "E2E First counter")!;
    await db.products.put({ ...mine, price: 155, clientAt: Date.now() });
    await queue("products", mine.id);
    const pushed = await sync();
    expect(pushed.pushed).toBeGreaterThan(0);

    // Now the first counter's turn.
    await freshTill();
    await enrollTill(setupCode, "E2E Counter one", { adopt: true });
    const seen = (await db.products.toArray()).find((p) => p.id === mine.id);
    expect(seen?.price).toBe(155);
  }, TIMEOUT);

  it("will not let a till that was offline undo newer work", async () => {
    // The newer edit from the previous case is already in the shop.
    await freshTill();
    await enrollTill(setupCode, "E2E Counter two", { adopt: true });
    const newest = (await db.products.toArray()).find((p) => p.name === "E2E First counter")!;
    expect(newest.price).toBe(155);

    // A till that has been sitting on an old copy pushes its stale edit.
    await freshTill();
    await enrollTill(setupCode, "E2E Counter one", { adopt: true });
    await db.products.put({ ...newest, price: 999, clientAt: Date.now() - 600_000 });
    await queue("products", newest.id);
    await sync();

    // Read it back from a third counter: the stale 999 must not have taken.
    await freshTill();
    await enrollTill(setupCode, "E2E Counter three", { adopt: true });
    const after = (await db.products.toArray()).find((p) => p.id === newest.id);
    expect(after?.price).toBe(155);
    expect(after?.price).not.toBe(999);
  }, TIMEOUT);
});
