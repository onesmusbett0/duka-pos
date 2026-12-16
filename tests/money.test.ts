import { describe, expect, it } from "vitest";
import { cartTotals, changeDue, kes, marginPercent } from "../src/lib/money";
import { guessFormat } from "../src/hooks/useBarcodeScanner";
import { escPosBytes } from "../src/lib/hardware";
import { demoProducts } from "../src/lib/seed";

describe("money formatting", () => {
  it("writes whole shillings without decimals", () => {
    expect(kes(1250)).toBe("KES 1,250");
    expect(kes(65)).toBe("KES 65");
  });
  it("keeps decimals only when they exist", () => {
    expect(kes(41.38)).toBe("KES 41.38");
  });
});

describe("cart totals and VAT", () => {
  it("never grows the total - VAT comes out of the shelf price", () => {
    const totals = cartTotals([{ price: 116, qty: 1, vat: true }]);
    expect(totals.total).toBe(116);
    expect(totals.vatIncluded).toBe(16);
  });
  it("leaves zero-rated basics alone", () => {
    const totals = cartTotals([
      { price: 65, qty: 2, vat: false }, // milk
      { price: 340, qty: 1, vat: true }, // cooking oil
    ]);
    expect(totals.subtotal).toBe(470);
    expect(totals.vatIncluded).toBeCloseTo(46.9, 1);
  });
  it("spreads a discount before working out VAT, and clamps it", () => {
    expect(cartTotals([{ price: 116, qty: 1, vat: true }], 16).total).toBe(100);
    expect(cartTotals([{ price: 65, qty: 1, vat: true }], 500).total).toBe(0);
  });
  it("skips VAT entirely when the shop doesn't charge it", () => {
    expect(cartTotals([{ price: 340, qty: 1, vat: true }], 0, false).vatIncluded).toBe(0);
  });
  it("works out change and margin in plain numbers", () => {
    expect(changeDue(760, 1000)).toBe(240);
    expect(marginPercent(65, 54)).toBe(17);
  });
});

describe("scanning and printing", () => {
  it("recognises the common barcode shapes", () => {
    expect(guessFormat("6161100120000")).toBe("EAN-13");
    expect(guessFormat("036000291452")).toBe("UPC-A");
    expect(guessFormat("ABC-123-XYZ")).toBe("Code 128");
  });
  it("builds ESC/POS with initialise, cut and drawer pulse", () => {
    const bytes = escPosBytes("MWANGI MART\nTOTAL   KES 250");
    expect([...bytes.slice(0, 2)]).toEqual([0x1b, 0x40]);
    expect([...bytes]).toContain(0x1d); // paper cut prefix
  });
});

describe("demo shop", () => {
  it("seeds a realistic Kenyan shop with unique barcodes", () => {
    const products = demoProducts();
    expect(products.length).toBeGreaterThanOrEqual(40);
    expect(new Set(products.map((p) => p.barcode)).size).toBe(products.length);
    expect(products[0].name).toContain("Brookside");
    expect(products.every((p) => p.price > p.cost)).toBe(true);
  });
});
