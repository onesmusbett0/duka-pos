// Money lives as whole shillings wherever possible. Shelf prices in Kenya
// already include VAT, so the total never grows at the till - we only work
// out how much of it is VAT.
export const VAT_RATE = 0.16;

export function kes(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  const hasDecimals = Math.abs(rounded % 1) > 0.001;
  return `KES ${rounded.toLocaleString("en-KE", {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: hasDecimals ? 2 : 0,
  })}`;
}

export interface PricedLine {
  price: number;
  qty: number;
  vat: boolean;
}

export interface Totals {
  subtotal: number;
  discount: number;
  vatIncluded: number;
  total: number;
  itemCount: number;
}

export function cartTotals(lines: PricedLine[], discountAmount = 0, vatEnabled = true): Totals {
  const subtotal = lines.reduce((sum, l) => sum + l.price * l.qty, 0);
  const discount = Math.max(0, Math.min(discountAmount, subtotal));
  const total = subtotal - discount;
  const vatable = vatEnabled
    ? lines.filter((l) => l.vat).reduce((sum, l) => sum + l.price * l.qty, 0)
    : 0;
  // Spread the discount across the basket before taking the VAT portion out.
  const vatableAfterDiscount = subtotal > 0 ? vatable * (total / subtotal) : 0;
  const vatIncluded = Math.round(((vatableAfterDiscount * VAT_RATE) / (1 + VAT_RATE)) * 100) / 100;
  return {
    subtotal,
    discount,
    vatIncluded,
    total,
    itemCount: lines.reduce((sum, l) => sum + l.qty, 0),
  };
}

export function marginPercent(price: number, cost: number): number | null {
  if (!price || !cost || cost <= 0) return null;
  return Math.round(((price - cost) / price) * 100);
}

export function changeDue(total: number, received: number): number {
  return Math.max(0, received - total);
}
