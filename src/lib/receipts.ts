import type { Sale } from "./db";

/**
 * The next receipt number, derived from the highest one the shop already knows
 * about.
 *
 * A till keeping its own running counter is fine for one counter and wrong for
 * two: both start from the same place and both hand out MM-1043. Deriving the
 * number from the sales actually present - including the ones that arrived from
 * the other till through a sync - means the two counters continue each other's
 * sequence instead of racing it.
 *
 * Two sales made while both counters are offline can still share a number.
 * Nothing can prevent that without a connection, which is the whole point of the
 * till working offline, and the sale's own id stays unique either way.
 */
export const RECEIPT_PREFIX = "MM-";

/** The number inside "MM-1043", or null if it was not made by this app. */
export function receiptNumber(receiptNo: string): number | null {
  const match = /(\d+)\s*$/.exec(receiptNo);
  return match ? Number(match[1]) : null;
}

/** What the next receipt should be called, as a number. */
export function nextReceiptValue(sales: Pick<Sale, "receiptNo">[], counter: number): number {
  let highest = Math.max(0, Math.floor(counter) || 0);
  for (const sale of sales) {
    const value = receiptNumber(sale.receiptNo);
    if (value !== null) highest = Math.max(highest, value + 1);
  }
  return highest;
}

export function formatReceiptNo(value: number): string {
  return `${RECEIPT_PREFIX}${String(value).padStart(4, "0")}`;
}
