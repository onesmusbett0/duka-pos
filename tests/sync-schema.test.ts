import { describe, expect, it } from "vitest";
import {
  TABLES, PUSH_ORDER, camelToSnake, columnName, fromDb, rowFromDb, rowToDb, toDb,
} from "../server/sync-schema";

/*
 * The translation between the app's camelCase objects and the database's
 * snake_case columns. Postgres hands numeric columns back as strings, and
 * timestamps have to become epoch milliseconds, so both directions are pinned
 * down here rather than discovered in production.
 */

describe("sync column mapping", () => {
  it("turns camelCase into snake_case", () => {
    expect(camelToSnake("photoUrl")).toBe("photo_url");
    expect(camelToSnake("vatIncluded")).toBe("vat_included");
    expect(camelToSnake("id")).toBe("id");
  });

  it("uses the renamed columns where the app word would read badly in SQL", () => {
    expect(columnName("change", TABLES.sales)).toBe("change_given");
    expect(columnName("change", TABLES.stockMovements)).toBe("change_qty");
    expect(columnName("saleId", TABLES.saleItems)).toBe("sale_id");
  });

  it("converts values on the way to the database", () => {
    expect(toDb(1734567890123, "time")).toBeInstanceOf(Date);
    expect(toDb(1734567890123, "time").getTime()).toBe(1734567890123);
    expect(toDb("145.5", "number")).toBe(145.5);
    expect(toDb(3.7, "int")).toBe(4);
    expect(toDb(1, "bool")).toBe(true);
    expect(toDb(undefined, "text")).toBeNull();
  });

  it("converts values on the way back, including numeric strings", () => {
    expect(fromDb("145.50", "number")).toBe(145.5);
    expect(fromDb("2026-12-16T10:00:00.000Z", "time")).toBe(Date.parse("2026-12-16T10:00:00.000Z"));
    expect(fromDb("t", "bool")).toBe(true);
    expect(fromDb(null, "text")).toBeUndefined();
  });

  it("writes a product row with the sync bookkeeping attached", () => {
    const { columns, values } = rowToDb(TABLES.products, {
      id: "p1", name: "Unga 2kg", price: 145, stock: 12, vat: true,
      photoUrl: "https://blob/abc.webp", clientAt: 1734567890123, deleted: false,
    }, "device-1");

    expect(columns).toContain("photo_url");
    expect(columns.slice(-3)).toEqual(["client_at", "device_id", "deleted"]);
    expect(values[0]).toBe("p1");
    expect(values.at(-3)).toEqual(new Date(1734567890123));
    expect(values.at(-2)).toBe("device-1");
    expect(values.at(-1)).toBe(false);
    expect(columns.length).toBe(values.length);
  });

  it("reads a product row back into what the app expects", () => {
    const row = rowFromDb(TABLES.products, {
      id: "p1", name: "Unga 2kg", price: "145.00", cost: "120.00", stock: "12.000",
      low_at: "2.000", barcode: "6161100120006", category: "Staples", vat: true,
      expiry: null, image_sheet: null, image_index: null, photo_url: null,
      photo_hash: null, sort: 3, client_at: "2026-12-16T10:00:00.000Z",
      device_id: "device-1", deleted: false,
    });

    expect(row.price).toBe(145);
    expect(row.stock).toBe(12);
    expect(row.barcode).toBe("6161100120006");
    expect(row.clientAt).toBe(Date.parse("2026-12-16T10:00:00.000Z"));
    expect(row.deviceId).toBe("device-1");
    expect(row.deleted).toBe(false);
    expect(row.expiry).toBeUndefined();
  });

  it("renames the app's change field to the column the database actually has", () => {
    const { columns } = rowToDb(TABLES.sales, { id: "s1", total: 580, change: 420 }, "device-1");
    expect(columns).toContain("change_given");
    expect(columns).not.toContain("change");
  });

  it("carries the Paystack reference with the sale it paid for", () => {
    const { columns, values } = rowToDb(TABLES.sales, { id: "s1", mpesaRef: "duka-9" }, "device-1");
    expect(columns).toContain("mpesa_ref");
    expect(values[columns.indexOf("mpesa_ref")]).toBe("duka-9");
  });

  it("leaves out fields the till did not mention, so defaults and stored values stand", () => {
    const { columns } = rowToDb(TABLES.products, { id: "p2", name: "Salt 1kg" }, "device-1");
    expect(columns).toContain("name");
    expect(columns).not.toContain("price");
    expect(columns).not.toContain("stock");
    expect(columns).not.toContain("photo_url");
    // The bookkeeping still travels, because the guard needs it.
    expect(columns.slice(-3)).toEqual(["client_at", "device_id", "deleted"]);
  });

  it("refuses a row with no id", () => {
    expect(() => rowToDb(TABLES.products, { name: "No id" }, "device-1")).toThrow(/no id/);
  });

  it("carries the settings document as an object, not as its text form", () => {
    const sent = rowToDb(TABLES.settings, {
      id: "shop", data: { shopName: "Mwangi Mart", vatEnabled: true }, clientAt: 1_800_000_000_000,
    }, "device-1");
    expect(sent.columns).toContain("data");
    expect(sent.values[sent.columns.indexOf("data")]).toEqual({ shopName: "Mwangi Mart", vatEnabled: true });

    // Postgres hands jsonb back already parsed; it must survive the trip.
    const read = rowFromDb(TABLES.settings, {
      id: "shop", data: { shopName: "Mwangi Mart", vatEnabled: true },
      client_at: "2026-12-16T10:00:00.000Z", device_id: "device-1", deleted: false,
    });
    expect(read.data).toEqual({ shopName: "Mwangi Mart", vatEnabled: true });
  });

  it("pushes parents before children", () => {
    expect(PUSH_ORDER.indexOf("sales")).toBeLessThan(PUSH_ORDER.indexOf("saleItems"));
    expect(PUSH_ORDER.indexOf("products")).toBeLessThan(PUSH_ORDER.indexOf("stockMovements"));
  });
});
