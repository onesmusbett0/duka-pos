/*
 * Kenyan phone numbers, in one place.
 *
 * The till, our API and Safaricom all have to agree on what "0722 000 000" means.
 * Safaricom wants 254722000000: country code, no plus, no spaces. A shopkeeper
 * types whatever is written on the customer's phone, so this cleans the input
 * rather than rejecting it.
 *
 * It lives in shared/ because both sides need it - the browser to tell the
 * shopkeeper the number looks right, and the server to hand Safaricom something
 * it will accept.
 */

/** Kenyan mobile numbers are 10 digits locally (07xx or 01xx) or 12 with the code. */
export function normalizePhone(raw: string): string | null {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (!digits) return null;
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  if (/^0[17]\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^[17]\d{8}$/.test(digits)) return `254${digits}`;
  return null;
}

export const isKenyanPhone = (raw: string) => normalizePhone(raw) !== null;

/** 254722000000 -> "0722 000 000", the way a Kenyan reads it back. */
export function formatPhone(raw: string): string {
  const digits = normalizePhone(raw);
  if (!digits) return String(raw ?? "");
  const local = `0${digits.slice(3)}`;
  return `${local.slice(0, 4)} ${local.slice(4, 7)} ${local.slice(7)}`;
}
