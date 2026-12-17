import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db, uid, type Product, type Sale, type SaleItem, type Settings } from "../src/lib/db";
import {
  SHARED_SETTINGS, applyRemote, pendingCount, queue, queueDelete, rowForServer, takeBatch,
} from "../src/lib/sync/engine";

/*
 * The sync engine's local half, against a real IndexedDB (an in-memory one).
 * Two things are worth pinning down here: what leaves the device, and who wins
 * when both tills touched the same row.
 */

function settings(overrides: Partial<Settings> = {}): Settings {
  return {
    id: "shop", setupDone: true, shopName: "Mwangi Mart", owner: "Grace", location: "Kilimani",
    phone: "0722000000", till: "123456", kraPin: "A012345678Z", vatEnabled: true,
    passcodeHash: "deadbeef", passcodeSalt: "cafe", theme: "dark", paperWidth: 58,
    autoPrint: true, beep: false, scannerPrefix: "", scannerSuffix: "", receiptMessage: "Asante!",
    printerName: "BlueTooth-58", lastBackupAt: null, receiptCounter: 7, ...overrides,
  };
}

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: "p1", name: "Unga 2kg", price: 145, cost: 120, stock: 12, lowAt: 2,
    barcode: "6161100120006", category: "Staples", vat: true, sort: 0, ...overrides,
  };
}

beforeEach(async () => {
  await Promise.all([
    db.products.clear(), db.sales.clear(), db.saleItems.clear(), db.stockMovements.clear(),
    db.expenses.clear(), db.settings.clear(), db.outbox.clear(), db.tombstones.clear(), db.syncState.clear(),
  ]);
});

describe("what leaves the till", () => {
  it("never sends the passcode", () => {
    const outgoing = rowForServer("settings", settings() as unknown as Record<string, unknown>);
    const data = outgoing.data as Record<string, unknown>;
    expect(data.shopName).toBe("Mwangi Mart");
    expect(data.vatEnabled).toBe(true);
    expect(data).not.toHaveProperty("passcodeHash");
    expect(data).not.toHaveProperty("passcodeSalt");
    expect(JSON.stringify(outgoing)).not.toContain("deadbeef");
  });

  it("leaves the printer, paper and theme with the till that owns them", () => {
    for (const field of ["paperWidth", "printerName", "theme", "autoPrint", "beep", "till", "receiptCounter"]) {
      expect(SHARED_SETTINGS as readonly string[]).not.toContain(field);
    }
    const data = rowForServer("settings", settings() as unknown as Record<string, unknown>).data as Record<string, unknown>;
    expect(data).not.toHaveProperty("paperWidth");
    expect(data.receiptMessage).toBe("Asante!");
  });

  it("sends a product's photo as a URL, never as bytes", () => {
    const outgoing = rowForServer("products", {
      ...product(), photoUrl: "https://blob/abc.webp", photoHash: "abc", imageBlob: { size: 10 },
    });
    expect(outgoing.photoUrl).toBe("https://blob/abc.webp");
    expect(outgoing).not.toHaveProperty("imageBlob");
  });
});

describe("who wins when both tills touched a row", () => {
  it("takes the newer change", async () => {
    await db.products.put(product({ name: "Old name", clientAt: 1_000 }));
    await applyRemote({ products: [{ ...product({ name: "New name", clientAt: 2_000 }) }] });
    expect((await db.products.get("p1"))?.name).toBe("New name");
  });

  it("refuses an older change, so a slow till cannot undo newer work", async () => {
    await db.products.put(product({ name: "Newer here", clientAt: 5_000 }));
    const result = await applyRemote({ products: [{ ...product({ name: "Stale", clientAt: 1_000 }) }] });
    expect(result.skipped).toBe(1);
    expect((await db.products.get("p1"))?.name).toBe("Newer here");
  });

  it("still takes an older change when the till is adopting the shop's data", async () => {
    await db.products.put(product({ name: "Local demo", clientAt: 5_000 }));
    await applyRemote({ products: [{ ...product({ name: "The shop's", clientAt: 1_000 }) }] }, { force: true });
    expect((await db.products.get("p1"))?.name).toBe("The shop's");
  });

  it("a removal travels as a tombstone and takes the row away", async () => {
    await db.products.put(product({ clientAt: 1_000 }));
    const result = await applyRemote({ products: [{ id: "p1", clientAt: 2_000, deleted: true }] });
    expect(result.removed).toBe(1);
    expect(await db.products.get("p1")).toBeUndefined();
  });

  it("a tombstone for a row this till never had is not an error", async () => {
    const result = await applyRemote({ products: [{ id: "never-seen", clientAt: 2_000, deleted: true }] });
    expect(result.removed).toBe(0);
    expect(result.skipped).toBe(1);
  });
});

describe("shared settings", () => {
  it("takes the shop's name but keeps this till's printer and passcode", async () => {
    await db.settings.put(settings());
    await applyRemote({
      settings: [{
        id: "shop", clientAt: 9_000,
        data: { shopName: "Mwangi Mart - Kilimani", vatEnabled: false, passcodeHash: "stolen" },
      }],
    });

    const stored = (await db.settings.get("shop"))!;
    expect(stored.shopName).toBe("Mwangi Mart - Kilimani");
    expect(stored.vatEnabled).toBe(false);
    // None of this was in the shared document, so none of it may have changed.
    expect(stored.printerName).toBe("BlueTooth-58");
    expect(stored.paperWidth).toBe(58);
    expect(stored.theme).toBe("dark");
    expect(stored.passcodeHash).toBe("deadbeef");
    expect((stored as unknown as Record<string, unknown>).data).toBeUndefined();
  });
});

describe("the outbox", () => {
  it("collapses repeated edits of the same row into one note", async () => {
    await queue("products", "p1");
    await queue("products", "p1");
    await queue("products", "p2");
    expect(await pendingCount()).toBe(2);
  });

  it("remembers a deletion separately, so the tombstone can be sent", async () => {
    await queueDelete("products", "p1", 4_000);
    const tombstone = await db.tombstones.get("products:p1");
    expect(tombstone?.clientAt).toBe(4_000);
    expect(await pendingCount()).toBe(1);
  });

  it("keeps the ids it was given", async () => {
    const id = uid();
    await queue("sales", id);
    expect((await db.outbox.get(`sales:${id}`))?.id).toBe(id);
  });
});

describe("what one request carries", () => {
  function sale(id: string): Sale {
    return {
      id, receiptNo: id, createdAt: 1_000, subtotal: 145, discount: 0,
      vatIncluded: 21.8, total: 145, payment: "Cash",
    };
  }

  function item(id: string, saleId: string): SaleItem {
    return { id, saleId, productId: "p1", name: "Unga 2kg", price: 145, cost: 120, qty: 1, vat: true };
  }

  it("sends a sale before the items that point at it, whatever order they were noted", async () => {
    await db.sales.put(sale("s1"));
    await db.saleItems.put(item("i1", "s1"));
    // The item was noted first, which is what used to happen: IndexedDB sorts
    // equal timestamps by key, and "saleItems:..." comes before "sales:...".
    await queue("saleItems", "i1", 1);
    await queue("sales", "s1", 2);

    const keys = (await takeBatch()).map((entry) => entry.key);
    expect(keys).toContain("sales:s1");
    expect(keys).toContain("saleItems:i1");
    expect(keys.indexOf("sales:s1")).toBeLessThan(keys.indexOf("saleItems:i1"));
  });

  it("holds an item back when its sale misses the capped request", async () => {
    for (let i = 0; i < 501; i += 1) {
      const id = `s${i}`;
      await db.sales.put(sale(id));
      await queue("sales", id, 1_000 + i);
    }
    await db.saleItems.put(item("i500", "s500"));
    await queue("saleItems", "i500", 9_000);

    const first = await takeBatch();
    expect(first).toHaveLength(500);
    expect(first.map((entry) => entry.key)).not.toContain("saleItems:i500");

    // Once the first 500 are up, the last sale and its item travel together.
    await db.outbox.bulkDelete(first.map((entry) => entry.key));
    const second = (await takeBatch()).map((entry) => entry.key);
    expect(second).toContain("sales:s500");
    expect(second).toContain("saleItems:i500");
  });

  it("sends an item on its own once its sale is already in the shop", async () => {
    await db.saleItems.put(item("i1", "s1"));
    await queue("saleItems", "i1");
    expect((await takeBatch()).map((entry) => entry.key)).toEqual(["saleItems:i1"]);
  });
});
