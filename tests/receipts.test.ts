import { describe, expect, it } from "vitest";
import { formatReceiptNo, nextReceiptValue, receiptNumber } from "../src/lib/receipts";
import { receiptCodeFromSequence } from "../shared/receiptCode";

/*
 * Two counters must not both print the same receipt number.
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

  it("uses a unique till code while preserving the numeric sequence", () => {
    expect(receiptCodeFromSequence("1")).toBe("A");
    expect(receiptCodeFromSequence("26")).toBe("Z");
    expect(receiptCodeFromSequence("27")).toBe("AA");
    expect(receiptCodeFromSequence("52")).toBe("AZ");
    expect(receiptCodeFromSequence("53")).toBe("BA");
    expect(formatReceiptNo(1043, "B")).toBe("MM-B-1043");
    expect(receiptNumber("MM-B-1043")).toBe(1043);
  });

  it("rejects an invalid till code sequence", () => {
    expect(() => receiptCodeFromSequence("0")).toThrow(RangeError);
  });
});
