/*
 * Paying by M-Pesa, from the till's side.
 *
 * The till asks this shop's own server to start the payment, the server asks
 * Paystack, and Paystack pushes the prompt straight to the customer's phone.
 * Nothing here ever sees a secret key, and no Paystack window or redirect is
 * opened - the cashier is at a counter with a customer in front of them.
 *
 * The money moves on the customer's phone, not in the request that starts it, so
 * after the prompt has been sent this waits and asks the server what happened,
 * a few seconds at a time, for as long as Paystack gives a customer to approve
 * (about three minutes). It never blocks the till: the whole thing can be
 * abandoned and the sale taken another way.
 */
import { normalizePhone } from "../../shared/phone";
import { db } from "./db";
import type { MpesaProvider, MpesaSignal } from "./hardware";

/** How long Paystack gives a customer to approve, plus a little slack. */
const WAIT_MS = 185_000;
/** Often enough to feel immediate, rarely enough to be kind to Paystack. */
const POLL_MS = 4_000;

export class PaymentsError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "PaymentsError";
  }
}

export interface ShopPayments {
  /** Does the shop's server hold a Paystack key? */
  configured: boolean;
  /** Test or live, so the shop can see which one it is charging with. */
  mode: "test" | "live" | null;
  /** False when the server could not be asked at all, which is not the same as "no". */
  reachable: boolean;
}

let cached: ShopPayments | null = null;

/**
 * Whether this deployment can take online payments at all.
 *
 * Asked of the server rather than guessed. A connected shop stays connected for
 * the session, but a "no" is never remembered: the answer may simply have been
 * an offline moment, and the next look should ask again. The answer is only a
 * boolean and a mode, never the key.
 */
export async function shopPayments(): Promise<ShopPayments> {
  if (cached?.configured) return cached;
  try {
    const response = await fetch("/api/health", { headers: { accept: "application/json" } });
    const body = (await response.json()) as { env?: { paystack?: boolean; paystackMode?: string | null } };
    const mode = body?.env?.paystackMode;
    cached = { configured: Boolean(body?.env?.paystack), mode: mode === "live" || mode === "test" ? mode : null, reachable: true };
  } catch {
    // Offline, or the server is having a bad day. The till still sells.
    return { configured: false, mode: null, reachable: false };
  }
  return cached;
}

/** Forgets the cached answer, so the next look asks the server again. */
export function refreshPaymentCheck(): void {
  cached = null;
}

/** The demo passcode's presence is the app's own marker of a shop being looked at, not run. */
export function isDemoTill(): boolean {
  try {
    return Boolean(localStorage.getItem("duka-demo-passcode"));
  } catch {
    return false;
  }
}

async function deviceToken(): Promise<string> {
  const state = await db.syncState.get("sync");
  if (!state?.token) throw new PaymentsError("This till is not paired with the shop yet. Pair it in Settings, under Two tills.");
  return state.token;
}

async function call<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers: { accept: "application/json", authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });
  } catch {
    throw new PaymentsError("No internet, so the payment request could not be sent.");
  }

  const text = await response.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    throw new PaymentsError(`The server sent something unexpected (${response.status}).`);
  }
  if (!response.ok) throw new PaymentsError((body as { error?: string } | undefined)?.error ?? `The server refused that (${response.status}).`, response.status);
  return body as T;
}

export interface StartedPayment {
  reference: string;
  displayText: string;
}

/** Asks the server to push an M-Pesa prompt to the customer's phone. */
export async function startMpesaPayment(phone: string, amount: number): Promise<StartedPayment> {
  const token = await deviceToken();
  return call<StartedPayment>("/api/payments/mpesa", token, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phone: normalizePhone(phone) ?? phone, amount }),
  });
}

export interface MpesaCheck {
  state: "paid" | "pending" | "failed";
  code?: string;
  message: string;
  amount: number;
}

/** Asks the server how a payment ended up. Safe to call as often as you like. */
export async function checkMpesaPayment(reference: string): Promise<MpesaCheck> {
  const token = await deviceToken();
  return call<MpesaCheck>(`/api/payments/mpesa?reference=${encodeURIComponent(reference)}`, token);
}

const until = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface WaitOptions {
  /** The question to ask each time. */
  check: (reference: string) => Promise<MpesaCheck>;
  /** How long the customer gets, in milliseconds. */
  timeout?: number;
  /** How long to leave between questions. */
  interval?: number;
  /** Sleeps between questions; replaced in tests so a wait takes no time. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Asks about a payment until it is settled, the shopkeeper stops waiting, or
 * the window closes. Returns null when nothing has been decided yet.
 *
 * A dropped connection or a busy server mid-payment is swallowed and retried:
 * a blip is not a lost payment, and declaring failure would be a lie. A request
 * the server actively refused (for example, this till's token is gone) will not
 * fix itself, so that one is passed on.
 */
export async function waitForMpesa(reference: string, signal: MpesaSignal, options: WaitOptions): Promise<MpesaCheck | null> {
  const { check, timeout = WAIT_MS, interval = POLL_MS, sleep = until } = options;
  const deadline = Date.now() + timeout;
  // A belt and braces cap, so a clock that does not move can never spin here.
  const attempts = Math.ceil(timeout / Math.max(interval, 1)) + 2;

  for (let i = 0; i < attempts; i += 1) {
    if (signal.cancel || Date.now() >= deadline) return null;
    await sleep(interval);
    if (signal.cancel) return null;
    try {
      const result = await check(reference);
      if (result.state === "paid" || result.state === "failed") return result;
    } catch (error) {
      const status = error instanceof PaymentsError ? error.status : undefined;
      if (status !== undefined && status >= 400 && status < 500) throw error;
    }
  }
  return null;
}

/** The real thing: an STK push, then watch for the customer's answer. */
export const paystackMpesa: MpesaProvider = {
  live: true,
  async requestPayment(phone, amount, signal: MpesaSignal) {
    const started = await startMpesaPayment(phone, amount);
    const settled = await waitForMpesa(started.reference, signal, { check: checkMpesaPayment });

    // Either the shopkeeper stopped waiting, or Paystack's window closed. The
    // reference is handed back so the answer can still be fetched by hand.
    if (!settled) return { outcome: signal.cancel ? "cancelled" : "timeout", reference: started.reference };
    if (settled.state === "paid") {
      return { outcome: "paid", code: settled.code, message: settled.message, amount: settled.amount, reference: started.reference };
    }
    return { outcome: "failed", message: settled.message, reference: started.reference };
  },
};
