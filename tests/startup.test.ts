import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { db } from "../src/lib/db";
import { readShop } from "../src/lib/repositories";

/*
 * The first launch is the only one with no data at all: no settings, so the
 * sample shop gets stocked while the app is opening. A screen that read the
 * shelves at that moment showed an empty shop - no products on Sell or
 * Products, no sales in Reports - until the page was refreshed. These tests
 * pin the order down so it cannot come back.
 */

const emptyTheTill = () =>
  Promise.all([
    db.products.clear(), db.sales.clear(), db.saleItems.clear(),
    db.settings.clear(), db.expenses.clear(), db.stockMovements.clear(),
  ]);

describe("opening a till for the very first time", () => {
  it("opens onto a stocked shop, not an empty one", async () => {
    await emptyTheTill();

    const shop = await readShop();

    expect(shop.settings.shopName).toBe("Mwangi Mart");
    expect(shop.products.length).toBeGreaterThan(0);
    expect(shop.sales.length).toBeGreaterThan(0);
    expect(shop.expenses.length).toBeGreaterThan(0);
  });

  it("knows a product's shelf count on that first read", async () => {
    await emptyTheTill();

    const shop = await readShop();

    // The Sell screen refuses to add anything at zero stock, so an unstamped
    // shelf would look like a sold out shop rather than a new one.
    expect(shop.products.every((p) => typeof p.stock === "number")).toBe(true);
    expect(shop.products.some((p) => p.stock > 0)).toBe(true);
    expect(shop.products.every((p) => p.name.length > 0)).toBe(true);
  });

  it("keeps the shop it already has on every later open", async () => {
    await emptyTheTill();
    const first = await readShop();
    const second = await readShop();

    expect(second.products.length).toBe(first.products.length);
    expect(second.sales.length).toBe(first.sales.length);
    expect(second.settings.shopName).toBe(first.settings.shopName);
  });
});