/*
 * Paystack, for the money that arrives from a customer's phone.
 *
 * The deployment holds one secret key and the till never sees it. Two calls do
 * the work. `chargeMpesa` asks Paystack to push an STK prompt straight to the
 * customer's phone - the same prompt a Paybill sends, with no Paystack window
 * and no redirect, just the phone number and amount the till already has.
 * `verifyMpesa` then asks what happened, because a mobile money payment finishes
 * on the customer's phone rather than inside our request.
 *
 * Amounts travel in the currency's subunit, so shillings are sent as cents, and
 * phone numbers carry the country code - both of which Paystack's Kenya pages
 * ask for. Folding Paystack's many transaction statuses into the three a till
 * cares about lives here too, so the API, the browser and the tests agree.
 */
import { randomUUID } from "node:crypto";
import { normalizePhone } from "../shared/phone.js";

const BASE = "https://api.paystack.co";

/** Raised when this shop has no key, or Paystack refuses or cannot be reached. */
export class PaystackError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
    this.name = "PaystackError";
  }
}

export const paystackConfigured = (): boolean => Boolean(process.env.PAYSTACK_SECRET_KEY);

/** "test" or "live", read from the key's prefix. The key itself never leaves here. */
export function paystackMode(): "test" | "live" | null {
  const key = process.env.PAYSTACK_SECRET_KEY ?? "";
  if (key.startsWith("sk_live_")) return "live";
  if (key.startsWith("sk_test_")) return "test";
  return null;
}

/** Shillings to cents: Paystack counts money in the currency's smallest unit. */
export const toSubunit = (amount: number): number => Math.round(amount * 100);

/** Cents back to shillings, so the till can check what was taken against its total. */
export const fromSubunit = (cents: number): number => Math.round(cents) / 100;

/**
 * The email Paystack insists on for every charge.
 *
 * A counter rarely knows the customer's email, and making one up at a domain
 * that could actually receive mail would be worse than useless. Deriving it from
 * the phone keeps each customer a separate Paystack record and sends nothing
 * anywhere. example.com is the reserved example domain, so it can never deliver
 * to anyone - Paystack only checks that the address looks real, and it refused
 * duka.pos because that is not a real domain ending. A shop that would rather
 * use its own address sets PAYSTACK_EMAIL.
 */
export function emailFor(phone: string): string {
  return process.env.PAYSTACK_EMAIL || `${phone}@example.com`;
}

interface Envelope<T> {
  status?: boolean;
  message?: string;
  data?: T;
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const key = process.env.PAYSTACK_SECRET_KEY;
  if (!key) throw new PaystackError("Online payments are not set up on this shop's server.", 503);

  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...(init.headers ?? {}) },
    });
  } catch {
    throw new PaystackError("Paystack could not be reached. Check the internet connection.");
  }

  const body = (await response.json().catch(() => null)) as Envelope<T> | null;
  if (!response.ok || !body?.status || !body.data) {
    throw new PaystackError(body?.message || `Paystack refused that (${response.status}).`);
  }
  return body.data;
}

export interface MpesaCharge {
  /** The reference Paystack will answer questions about. */
  reference: string;
  /** Usually "pay_offline": the prompt has been sent and the phone must approve it. */
  status: string;
  /** Paystack's own wording for the customer's next step. */
  displayText: string;
}

/**
 * Sends the STK prompt. Returns as soon as Paystack has pushed it: the customer
 * still has to enter their PIN on their own phone.
 */
export async function chargeMpesa(input: { phone: string; amount: number; reference?: string }): Promise<MpesaCharge> {
  const phone = normalizePhone(input.phone);
  if (!phone) throw new PaystackError("That does not look like a Kenyan phone number.", 400);

  const amount = toSubunit(Number(input.amount));
  if (!Number.isFinite(amount) || amount <= 0) throw new PaystackError("There is nothing to charge for.", 400);

  const data = await call<{ reference: string; status: string; display_text?: string }>("/charge", {
    method: "POST",
    body: JSON.stringify({
      email: emailFor(phone),
      amount,
      currency: "KES",
      // Unique per attempt: a retry has to be a new charge, and a fresh
      // reference is what keeps Paystack from refusing it as a duplicate.
      reference: input.reference ?? `duka-${randomUUID()}`,
      mobile_money: { phone: `+${phone}`, provider: "mpesa" },
    }),
  });

  return {
    reference: data.reference,
    status: data.status,
    displayText: data.display_text || "Ask the customer to check their phone and enter their M-Pesa PIN.",
  };
}

export type MpesaState = "paid" | "pending" | "failed";

export interface MpesaResult {
  state: MpesaState;
  /** The M-Pesa receipt number, once it exists. */
  code?: string;
  /** Something to show the shopkeeper, in Paystack's words where it has them. */
  message: string;
  /** What Paystack recorded, in shillings, for the till to check against its total. */
  amount: number;
}

/**
 * Paystack's transaction statuses, folded into the three a till cares about.
 *
 * Anything that is not a clear success or a clear failure stays "pending" on
 * purpose: a payment that is still being approved must never be treated as
 * lost, and the 180-second window is the till's to wait out.
 */
export function mpesaState(status: string): MpesaState {
  if (status === "success") return "paid";
  if (status === "failed" || status === "reversed") return "failed";
  return "pending";
}

interface TransactionData {
  status?: string;
  amount?: number;
  message?: string | null;
  gateway_response?: string | null;
  receipt_number?: string | null;
  authorization?: { receipt_number?: string | null } | null;
  metadata?: unknown;
}

/** The M-Pesa receipt number hides in one of a few places, by channel. */
export function mpesaCodeFrom(data: TransactionData): string | undefined {
  if (data.receipt_number) return data.receipt_number;
  if (data.authorization?.receipt_number) return data.authorization.receipt_number;
  const meta = data.metadata;
  if (meta && typeof meta === "object" && typeof (meta as Record<string, unknown>).receipt_number === "string") {
    return (meta as Record<string, string>).receipt_number;
  }
  return undefined;
}

/** Asks Paystack how a charge ended up. Safe to call as often as the till likes. */
export async function verifyMpesa(reference: string): Promise<MpesaResult> {
  if (!reference) throw new PaystackError("Which payment?", 400);

  const data = await call<TransactionData>(`/transaction/verify/${encodeURIComponent(reference)}`);
  const state = mpesaState(String(data.status ?? ""));
  const amount = fromSubunit(Number(data.amount ?? 0));

  const message = state === "failed"
    ? String(data.message || data.gateway_response || "The customer did not complete the payment.")
    : state === "paid"
      ? "Payment received."
      : "Still waiting for the customer to approve it on their phone.";

  return { state, code: state === "paid" ? mpesaCodeFrom(data) : undefined, message, amount };
}
