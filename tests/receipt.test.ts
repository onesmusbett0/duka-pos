import { describe, expect, it } from "vitest";
import { receiptText } from "../src/lib/hardware";
import { defaultSettings } from "../src/lib/seed";
import type { SaleWithItems, Settings } from "../src/lib/db";

/*
 * The printed receipt is plain text laid out in fixed columns: 42 on an 80mm
 * roll, 32 on a 58mm one. The print stylesheet sizes the paper from those
 * columns, so a line that runs wider than the paper is a real printing bug.
 */

const item = (name: string, price: number, qty: number) => ({
  id: name, saleId: "s1", productId: name, name, price, cost: Math.round(price / 1.2), qty, vat: true,
});

const sale: SaleWithItems = {
  id: "s1",
  receiptNo: "MM-0007",
  createdAt: Date.UTC(2026, 11, 16, 13, 12),
  subtotal: 15580,
  discount: 0,
  vatIncluded: 2149,
  total: 15580,
  payment: "Cash",
  received: 20000,
  change: 4420,
  items: [
    item("Unga wa Sembe 2kg", 145, 12),
    item("Nuteez Peanut Butter 400g", 290, 3),
    item("Sunlight Dish Liquid 750ml", 220, 2),
  ],
};

const settingsWith = (paperWidth: 58 | 80): Settings => ({ ...defaultSettings(), paperWidth });

describe("receipt columns", () => {
  it("keeps every line inside 42 columns on an 80mm roll", () => {
    const lines = receiptText(sale, settingsWith(80)).split("\n");
    expect(lines.every((l) => l.length <= 42)).toBe(true);
    expect(lines.some((l) => l.startsWith("TOTAL"))).toBe(true);
    expect(lines[0]).toBe(settingsWith(80).shopName.toUpperCase());
  });

  it("keeps every line inside 32 columns on a 58mm roll", () => {
    const lines = receiptText(sale, settingsWith(58)).split("\n");
    expect(lines.every((l) => l.length <= 32)).toBe(true);
  });

  it("puts the amount of money at the right edge of the paper", () => {
    const lines = receiptText(sale, settingsWith(80)).split("\n");
    const total = lines.find((l) => l.startsWith("TOTAL"))!;
    expect(total.length).toBe(42);
    expect(total.endsWith("KES 15,580")).toBe(true);
  });

  it("leaves the M-Pesa code off a cash sale", () => {
    expect(receiptText(sale, settingsWith(80))).not.toContain("M-Pesa code");
  });
});

describe("a split sale on paper", () => {
  const split: SaleWithItems = {
    ...sale,
    payment: "Split",
    received: undefined,
    change: undefined,
    cashPart: 6000,
    mpesaPart: 9580,
    mpesaCode: "QK12345678",
  };

  it("shows both halves, adding up to the total", () => {
    const text = receiptText(split, settingsWith(80));
    expect(text).toContain("Paid by Split");
    expect(text).toContain("KES 6,000");
    expect(text).toContain("KES 9,580");
    expect(text).toContain("M-Pesa code QK12345678");
    expect(text.split("\n").every((l) => l.length <= 42)).toBe(true);
  });

  it("keeps the same lines inside a 58mm roll", () => {
    const lines = receiptText(split, settingsWith(58)).split("\n");
    expect(lines.every((l) => l.length <= 32)).toBe(true);
  });
});
