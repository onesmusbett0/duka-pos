import type { Sale } from "./db";

/**
 * The next receipt number, derived from the highest one the shop already knows
 * about. A server-assigned till code makes the full receipt number distinct
 * even when two tills sell offline from the same starting number.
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

export function formatReceiptNo(value: number, receiptCode?: string): string {
  const till = receiptCode ? `${receiptCode}-` : "";
  return `${RECEIPT_PREFIX}${till}${String(value).padStart(4, "0")}`;
}
