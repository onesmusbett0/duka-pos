import { describe, expect, it } from "vitest";
import { receiptPdf } from "../src/lib/receiptPdf";
import { receiptText } from "../src/lib/hardware";
import { defaultSettings } from "../src/lib/seed";
import type { SaleWithItems, Settings } from "../src/lib/db";

/*
 * A receipt PDF has to be exactly as wide as the roll, or it comes out of a
 * printer (or a PDF viewer) as a small slip in the middle of a big sheet. These
 * tests read the bytes back and check the page box, the text and the offsets.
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
  ],
};

const settingsWith = (paperWidth: 58 | 80, extra: Partial<Settings> = {}): Settings => ({
  ...defaultSettings(),
  shopName: "Mwangi Mart",
  paperWidth,
  ...extra,
});

/** The PDF is pure ASCII, so the bytes read back as text. */
const textOf = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");

const mediaBox = (pdf: string) => {
  const match = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(pdf);
  if (!match) throw new Error("no MediaBox in PDF");
  return { width: Number(match[1]), height: Number(match[2]) };
};

describe("receipt PDF", () => {
  it("cuts the page to an 80mm roll", () => {
    const box = mediaBox(textOf(receiptPdf(sale, settingsWith(80))));
    expect(box.width).toBeCloseTo((80 * 72) / 25.4, 1); // 226.77pt
    // New format: one line per item (qty x price). Fewer lines, shorter receipt.
    // ~19 lines at ~7.2pt with 1.45 leading, plus padding and slack.
    expect(box.height).toBeGreaterThan(200);
    expect(box.height).toBeLessThan(260);
  });

  it("cuts the page to a 58mm roll", () => {
    const box = mediaBox(textOf(receiptPdf(sale, settingsWith(58))));
    expect(box.width).toBeCloseTo((58 * 72) / 25.4, 1); // 164.41pt
  });

  it("is a single page", () => {
    const pdf = textOf(receiptPdf(sale, settingsWith(80)));
    expect(pdf).toContain("/Count 1");
    expect(pdf.match(/\/Type \/Page[^s]/g)).toHaveLength(1);
    expect(pdf.endsWith("%%EOF\n")).toBe(true);
  });

  it("prints every receipt line, in order", () => {
    const shop = settingsWith(80);
    const pdf = textOf(receiptPdf(sale, shop));
    const lines = receiptText(sale, shop).split("\n");
    // Brackets are escaped in the PDF, so match against the escaped form.
    const escaped = (line: string) => line.replace(/[\\()]/g, (c) => `\\${c}`);
    let cursor = -1;
    for (const line of lines) {
      const at = pdf.indexOf(`(${escaped(line)}) Tj`, cursor + 1);
      expect(at, line).toBeGreaterThan(cursor);
      cursor = at;
    }
    expect(pdf).toContain("(TOTAL");
  });

  it("keeps the text inside the printable width", () => {
    // Courier advances 0.6em per character, so 42 columns must fit 72mm.
    const pdf = textOf(receiptPdf(sale, settingsWith(80)));
    const size = Number(/\/F1 ([\d.]+) Tf/.exec(pdf)![1]);
    expect(42 * size * 0.6).toBeLessThanOrEqual((72 * 72) / 25.4);
    // And 32 columns must fit 48mm.
    const narrow = textOf(receiptPdf(sale, settingsWith(58)));
    const smallSize = Number(/\/F1 ([\d.]+) Tf/.exec(narrow)![1]);
    expect(32 * smallSize * 0.6).toBeLessThanOrEqual((48 * 72) / 25.4);
  });

  it("escapes brackets so the text stream stays valid", () => {
    const pdf = textOf(receiptPdf(sale, settingsWith(80, { shopName: "Mwangi (Mart) \\ Sons" })));
    expect(pdf).toContain("(MWANGI \\(MART\\) \\\\ SONS) Tj");
  });

  it("replaces characters the plain font cannot draw", () => {
    const pdf = textOf(receiptPdf(sale, settingsWith(80, { shopName: "Café Duka" })));
    expect(pdf).toContain("(CAF? DUKA) Tj");
  });

  it("points the cross-reference table at the real object offsets", () => {
    const pdf = textOf(receiptPdf(sale, settingsWith(80)));
    const xrefAt = pdf.lastIndexOf("\nxref\n") + 1; // not the "xref" inside "startxref"
    const rows = pdf.slice(xrefAt).split("\n").slice(3, 8); // skip "xref", the count and the free entry
    rows.forEach((row, i) => {
      const offset = Number(row.slice(0, 10));
      expect(pdf.slice(offset, offset + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`);
    });
    // startxref must land on the xref keyword.
    const startxref = Number(/startxref\n(\d+)/.exec(pdf)![1]);
    expect(pdf.slice(startxref, startxref + 4)).toBe("xref");
  });
});
