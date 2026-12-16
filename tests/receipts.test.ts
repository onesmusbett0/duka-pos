import { describe, expect, it } from "vitest";
import { formatReceiptNo, nextReceiptValue, receiptNumber } from "../src/lib/receipts";

/*
 * Two counters must not both print MM-1043.
 *
 * A till that has just been paired sees the other counter's sales, so the
 * numbering has to read from those rather than from its own little counter.
 */

const sale = (receiptNo: string) => ({ receiptNo });

describe("receipt numbering across two tills", () => {
  it("carries on from the highest number already sold", () => {
    const sales = [sale("MM-1042"), sale("MM-1043"), sale("MM-1041")];
    expect(nextReceiptValue(sales, 1042)).toBe(1044);
  });

  it("lets the other counter push the sequence along", () => {
    // This till's own counter says 1043, but the other counter has already
    // reached 1100, so the next receipt must be 1101.
    expect(nextReceiptValue([sale("MM-1100"), sale("MM-1099")], 1043)).toBe(1101);
    expect(formatReceiptNo(1101)).toBe("MM-1101");
  });

  it("falls back to the counter when there are no sales to read", () => {
    expect(nextReceiptValue([], 1042)).toBe(1042);
    expect(formatReceiptNo(7)).toBe("MM-0007");
  });

  it("ignores a receipt that was not made by this app", () => {
    expect(receiptNumber("hand-written")).toBeNull();
    expect(nextReceiptValue([sale("from-the-book")], 50)).toBe(50);
  });

  it("reads back a number it printed", () => {
    expect(receiptNumber("MM-1043")).toBe(1043);
    expect(receiptNumber("MM-0001")).toBe(1);
  });
});
