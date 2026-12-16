import "fake-indexeddb/auto";
import Dexie from "dexie";
import { describe, expect, it } from "vitest";
import { db } from "../src/lib/db";

/*
 * A till that has been used for months gets updated, not replaced.
 *
 * Syncing added three tables and a few indexes, which is a schema version bump.
 * If that upgrade went wrong, an existing shop would open to an empty shelf - so
 * it is worth proving rather than assuming: build the database exactly as it was
 * before, put a product in it, then open it with today's code.
 */

describe("an existing till's database", () => {
  it("keeps its shop when the sync tables arrive", async () => {
    const name = "duka";
    await Dexie.delete(name);

    // The schema as it stood before any of this existed.
    const before = new Dexie(name);
    before.version(1).stores({
      products: "id, barcode, category, sort",
      sales: "id, createdAt, receiptNo",
      saleItems: "id, saleId, productId",
      stockMovements: "id, productId, createdAt",
      expenses: "id, createdAt",
      settings: "id",
    });
    await before.open();
    await before.table("products").add({
      id: "p1", name: "Unga 2kg", price: 145, cost: 120, stock: 12, lowAt: 2,
      barcode: "6161100120006", category: "Staples", vat: true, sort: 0,
    });
    await before.table("sales").add({
      id: "s1", receiptNo: "MM-1", createdAt: Date.now(), subtotal: 145,
      discount: 0, vatIncluded: 0, total: 145, payment: "Cash",
    });
    before.close();
    expect(before.verno).toBe(1);

    // Now open it with the code that ships today.
    await db.open();
    expect(db.verno).toBe(2);

    const product = await db.products.get("p1");
    expect(product?.name).toBe("Unga 2kg");
    expect(product?.stock).toBe(12);
    expect((await db.sales.get("s1"))?.receiptNo).toBe("MM-1");

    // The new tables are there and usable, which is what the engine needs.
    expect(await db.outbox.count()).toBe(0);
    expect(await db.tombstones.count()).toBe(0);
    expect(await db.syncState.get("sync")).toBeUndefined();

    await db.syncState.put({ id: "sync", cursor: 0, deviceId: "d1", token: "t", lastSyncAt: null, lastError: null });
    expect((await db.syncState.get("sync"))?.deviceId).toBe("d1");

    // The old rows have no clientAt yet; the engine stamps one when they are
    // first offered to the shop rather than refusing them.
    expect(product?.clientAt).toBeUndefined();
  }, 30_000);
});
