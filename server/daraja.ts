/*
 * Safaricom Daraja M-Pesa, paid straight into the shop's own Till.
 *
 * Paystack was the first way to take M-Pesa online, but its prompt shows
 * Paystack's name and the money settles into a Paystack payout account. Daraja
 * is Safaricom's own API: the STK prompt shows the business name registered to
 * the shop's Store shortcode and Till number, and the money lands in that Till directly. The request
 * goes from this server to Safaricom with the phone number and amount the till
 * already has, so no popup or redirect ever opens on the till.
 *
 * The shop's keys never reach the browser after they are typed in. They live in
 * payment_credentials sealed by server/secrets.ts, and this file is the only
 * place they are opened. A payment is recorded in mpesa_charges before the
 * prompt is sent, so Safaricom's callback and the till's status checks always
 * find the same attempt. A payment only counts as paid when Safaricom says so
 * and the amount matches what the till asked for.
 */
import { randomBytes } from "node:crypto";
import { normalizePhone } from "../shared/phone.js";
import { db } from "./db.js";
import { credentialsKeyReady, open, seal, SecretsError } from "./secrets.js";

export class DarajaError extends Error {
  constructor(message: string, readonly status = 502) {
    super(message);
    this.name = "DarajaError";
  }
}

export type DarajaEnvironment = "sandbox" | "live";
export type MpesaState = "paid" | "pending" | "failed";

export interface MpesaResult {
  state: MpesaState;
  /** The M-Pesa receipt number, once Safaricom has sent it in its callback. */
  code?: string;
  /** Something to show the shopkeeper, in Safaricom's words where it has them. */
  message: string;
  /** What was charged, in shillings, for the till to check against its total. */
  amount: number;
}

export interface DarajaCredentials {
  environment: DarajaEnvironment;
  /** The Store / Head Office shortcode: BusinessShortCode and the password's prefix. */
  businessShortcode: string;
  /** The Till number customers pay: PartyB. For sandbox both numbers are 174379. */
  tillNumber: string;
  consumerKey: string;
  consumerSecret: string;
  passkey: string;
}

export interface DarajaStatus {
  /** True when keys are saved and this deployment can open them. */
  configured: boolean;
  /** True when a complete set of keys has been saved. */
  stored: boolean;
  environment: DarajaEnvironment | null;
  businessShortcode: string | null;
  tillNumber: string | null;
  updatedAt: number | null;
  /** Whether DARAJA_CREDENTIALS_KEY is present and the right length. */
  credentialsKey: boolean;
}

export interface StartedDarajaCharge {
  reference: string;
  displayText: string;
}

const BASE: Record<DarajaEnvironment, string> = {
  sandbox: "https://sandbox.safaricom.co.ke",
  live: "https://api.safaricom.co.ke",
};

/** Safaricom's shared sandbox shortcode and the public sandbox passkey. */
export const SANDBOX_BUSINESS_SHORTCODE = "174379";
export const SANDBOX_TILL_NUMBER = "174379";
export const SANDBOX_PASSKEY = "bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919";

/** Buy Goods (Till), which is what a shop's Lipa na M-Pesa Till uses. */
export const DARAJA_TILL_TRANSACTION = "CustomerBuyGoodsOnline";

export const darajaBase = (environment: DarajaEnvironment) => BASE[environment];

/* ---------------------- Building the exact request ---------------------- */

const NAIROBI = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Nairobi",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** Safaricom wants YYYYMMDDHHmmss in Nairobi time, not the server's own zone. */
export function nairobiTimestamp(when: Date = new Date()): string {
  const parts = Object.fromEntries(NAIROBI.formatToParts(when).map((part) => [part.type, part.value]));
  return `${parts.year}${parts.month}${parts.day}${parts.hour}${parts.minute}${parts.second}`;
}

/** Base64(shortcode + passkey + timestamp), the way Daraja expects a password. */
export const stkPassword = (shortcode: string, passkey: string, timestamp: string): string =>
  Buffer.from(`${shortcode}${passkey}${timestamp}`, "utf8").toString("base64");

/** A fresh, unguessable reference that also fits AccountReference's 12 characters. */
export const newDarajaReference = (): string => `DK${randomBytes(5).toString("hex").toUpperCase()}`;

export function normalizeShortcode(value: unknown, label = "Till number"): string {
  const shortcode = String(value ?? "").trim().replace(/\s+/g, "");
  if (!/^\d{5,8}$/.test(shortcode)) {
    throw new DarajaError(`The ${label} should be the digits Safaricom gave you, usually 5 to 8 digits.`, 400);
  }
  return shortcode;
}

const trimmed = (value: unknown) => String(value ?? "").trim();

/** Checks the values needed for an OAuth test: environment, key and secret. */
export function validateDarajaKeys(
  input: Partial<Record<"environment" | "consumerKey" | "consumerSecret", unknown>>,
): Pick<DarajaCredentials, "environment" | "consumerKey" | "consumerSecret"> {
  const environment: DarajaEnvironment | null =
    input.environment === "live" ? "live" : input.environment === "sandbox" ? "sandbox" : null;
  if (!environment) throw new DarajaError("Choose Sandbox for testing or Live for real payments.", 400);

  const consumerKey = trimmed(input.consumerKey);
  const consumerSecret = trimmed(input.consumerSecret);
  if (!consumerKey) throw new DarajaError("Paste the Consumer Key from Safaricom's Daraja portal.", 400);
  if (!consumerSecret) throw new DarajaError("Paste the Consumer Secret from Safaricom's Daraja portal.", 400);
  if (consumerKey.length > 256 || consumerSecret.length > 256) {
    throw new DarajaError("One of the Safaricom values is longer than it should be. Check you pasted the right one.", 400);
  }
  return { environment, consumerKey, consumerSecret };
}

/**
 * Checks the values a shop types in, with plain messages for each gap.
 *
 * Sandbox uses Safaricom's shared test Till 174379 and public passkey, so a
 * shop testing only needs its Consumer Key and Secret. Live needs the shop's
 * own Passkey, Store / Head Office shortcode and the Till number customers pay.
 */
export function validateDarajaInput(input: Partial<Record<keyof DarajaCredentials, unknown>>): DarajaCredentials {
  const keys = validateDarajaKeys(input);
  if (keys.environment === "sandbox") {
    return {
      ...keys,
      businessShortcode: SANDBOX_BUSINESS_SHORTCODE,
      tillNumber: SANDBOX_TILL_NUMBER,
      passkey: trimmed(input.passkey) || SANDBOX_PASSKEY,
    };
  }

  const businessShortcode = normalizeShortcode(input.businessShortcode, "Store or Head Office shortcode");
  const tillNumber = normalizeShortcode(input.tillNumber, "Till number");
  const passkey = trimmed(input.passkey);
  if (!passkey) throw new DarajaError("Paste the Passkey from Safaricom's Daraja portal.", 400);
  if (passkey.length > 256) {
    throw new DarajaError("One of the Safaricom values is longer than it should be. Check you pasted the right one.", 400);
  }
  return { ...keys, businessShortcode, tillNumber, passkey };
}

export function wholeShillingAmount(value: unknown): number {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) throw new DarajaError("There is nothing to charge for.", 400);
  if (!Number.isInteger(amount)) {
    throw new DarajaError("M-Pesa can only charge whole shillings. Round this total to a whole shilling or take another payment.", 400);
  }
  return amount;
}

export function buildStkPushBody(input: {
  businessShortcode: string;
  tillNumber: string;
  passkey: string;
  timestamp: string;
  phone: string;
  amount: number;
  reference: string;
  callbackUrl: string;
}) {
  return {
    BusinessShortCode: input.businessShortcode,
    Password: stkPassword(input.businessShortcode, input.passkey, input.timestamp),
    Timestamp: input.timestamp,
    TransactionType: DARAJA_TILL_TRANSACTION,
    Amount: input.amount,
    PartyA: input.phone,
    PartyB: input.tillNumber,
    PhoneNumber: input.phone,
    CallBackURL: input.callbackUrl,
    AccountReference: input.reference.slice(0, 12),
    TransactionDesc: "Duka sale",
  };
}

export function buildStkQueryBody(input: {
  businessShortcode: string;
  passkey: string;
  timestamp: string;
  checkoutRequestId: string;
}) {
  return {
    BusinessShortCode: input.businessShortcode,
    Password: stkPassword(input.businessShortcode, input.passkey, input.timestamp),
    Timestamp: input.timestamp,
    CheckoutRequestID: input.checkoutRequestId,
  };
}

/* ------------------------- Reading Safaricom's words ------------------------- */

function upstreamMessage(body: Record<string, unknown> | null, fallback: string): string {
  const message = body?.error_message ?? body?.error_description ?? body?.errorMessage
    ?? body?.ResponseDescription ?? body?.CustomerMessage ?? body?.ResultDesc;
  return typeof message === "string" && message.trim() ? message.trim() : fallback;
}

/** A short, secret-free description of a failed network call for the server log. */
function describeError(error: unknown): string {
  const e = error as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  return [e?.name, e?.message, e?.cause?.code, e?.cause?.message].filter(Boolean).join(" | ");
}

/** Folds an STK status query into paid, pending or failed, never guessing at a loss. */
export function foldStkQuery(
  body: Record<string, unknown> | null,
  status = 200,
): { state: MpesaState; message: string; resultCode?: string } {
  if (!body || typeof body !== "object") {
    throw new DarajaError("Safaricom sent an unexpected answer while checking the payment.", 502);
  }

  const resultCode = body.ResultCode;
  if (resultCode !== undefined && resultCode !== null && String(resultCode) !== "") {
    const code = String(resultCode);
    if (code === "0") return { state: "paid", message: "Payment received.", resultCode: code };
    const desc = typeof body.ResultDesc === "string" ? body.ResultDesc.trim() : "";
    return { state: "failed", message: desc || "The customer did not complete the payment.", resultCode: code };
  }

  const errorCode = String(body.errorCode ?? "");
  const errorMessage = String(body.errorMessage ?? body.ResponseDescription ?? "");
  if (errorCode === "500.001.1001" || /processing|under process|in process|pending/i.test(errorMessage)) {
    return { state: "pending", message: "Still waiting for the customer to approve it on their phone." };
  }
  if (String(body.ResponseCode ?? "") === "0") {
    return { state: "pending", message: "Still waiting for the customer to approve it on their phone." };
  }
  throw new DarajaError(
    errorMessage || `Safaricom did not accept the check (${status}).`,
    status >= 400 && status < 500 ? 400 : 502,
  );
}

export interface ParsedCallback {
  checkoutRequestId: string;
  merchantRequestId: string;
  resultCode: number;
  resultDesc: string;
  amount?: number;
  receipt?: string;
  phone?: string;
}

/** Pulls the STK callback out of Safaricom's nested JSON. Null means ignore it. */
export function parseCallback(payload: unknown): ParsedCallback | null {
  const stk = (payload as { Body?: { stkCallback?: Record<string, unknown> } } | null)?.Body?.stkCallback;
  if (!stk || typeof stk !== "object") return null;

  const checkoutRequestId = typeof stk.CheckoutRequestID === "string" ? stk.CheckoutRequestID : "";
  const resultCode = Number(stk.ResultCode);
  if (!checkoutRequestId || !Number.isFinite(resultCode)) return null;

  const parsed: ParsedCallback = {
    checkoutRequestId,
    merchantRequestId: typeof stk.MerchantRequestID === "string" ? stk.MerchantRequestID : "",
    resultCode,
    resultDesc: typeof stk.ResultDesc === "string" ? stk.ResultDesc : "",
  };

  const metadata = stk.CallbackMetadata as { Item?: unknown } | undefined;
  if (Array.isArray(metadata?.Item)) {
    const items = new Map<string, unknown>();
    for (const item of metadata.Item) {
      if (item && typeof item === "object") {
        const entry = item as { Name?: unknown; Value?: unknown };
        if (typeof entry.Name === "string") items.set(entry.Name, entry.Value);
      }
    }
    const amount = Number(items.get("Amount"));
    if (Number.isFinite(amount)) parsed.amount = amount;
    const receipt = items.get("MpesaReceiptNumber");
    if (typeof receipt === "string" && receipt.trim()) parsed.receipt = receipt.trim();
    const phone = items.get("PhoneNumber");
    if (phone !== undefined && phone !== null) parsed.phone = String(phone).replace(/\D/g, "");
  }
  return parsed;
}

export interface CallbackCharge {
  reference: string;
  phone: string;
  amount: number;
  status: string;
}

export type CallbackVerdict =
  | { state: "paid"; amountPaid: number; code: string; resultCode: string; resultDesc: string }
  | { state: "failed"; resultCode: string; resultDesc: string };

/**
 * Decides what a callback means for a known charge. Success needs the receipt
 * number and the amount the till asked for; a different figure or a different
 * phone is recorded as failed rather than quietly counted as paid.
 */
export function evaluateCallback(charge: CallbackCharge, callback: ParsedCallback): CallbackVerdict {
  if (callback.resultCode !== 0) {
    return {
      state: "failed",
      resultCode: String(callback.resultCode),
      resultDesc: callback.resultDesc || "The customer did not complete the payment.",
    };
  }
  if (!callback.receipt) {
    return { state: "failed", resultCode: "0", resultDesc: "Safaricom's reply had no M-Pesa receipt number." };
  }
  if (callback.amount === undefined) {
    return { state: "failed", resultCode: "0", resultDesc: "Safaricom's reply had no amount to check." };
  }
  if (Math.abs(callback.amount - Number(charge.amount)) > 0.01) {
    return {
      state: "failed",
      resultCode: "amount_mismatch",
      resultDesc: `Safaricom reported ${callback.amount}, but ${Number(charge.amount)} was requested.`,
    };
  }
  if (callback.phone) {
    const paidFrom = normalizePhone(callback.phone);
    if (paidFrom && paidFrom !== charge.phone) {
      return {
        state: "failed",
        resultCode: "phone_mismatch",
        resultDesc: "The payment came from a different phone number than the one requested.",
      };
    }
  }
  return {
    state: "paid",
    amountPaid: callback.amount,
    code: callback.receipt,
    resultCode: "0",
    resultDesc: callback.resultDesc || "The service request is processed successfully.",
  };
}

/* ---------------------------- Talking to Safaricom ---------------------------- */

interface TokenEntry {
  token: string;
  expiresAt: number;
}

const tokens = new Map<string, TokenEntry>();
const cacheKey = (creds: Pick<DarajaCredentials, "environment" | "consumerKey">) =>
  `${creds.environment}:${creds.consumerKey}`;

/** Used by tests so one test's cached token cannot answer another's request. */
export function resetDarajaCache(): void {
  tokens.clear();
}

export async function requestAccessToken(
  creds: Pick<DarajaCredentials, "environment" | "consumerKey" | "consumerSecret">,
  options: { force?: boolean } = {},
): Promise<string> {
  const key = cacheKey(creds);
  if (!options.force) {
    const cached = tokens.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.token;
  }

  const auth = Buffer.from(`${creds.consumerKey}:${creds.consumerSecret}`, "utf8").toString("base64");
  let response: Response;
  try {
    response = await fetch(`${darajaBase(creds.environment)}/oauth/v1/generate?grant_type=client_credentials`, {
      method: "GET",
      headers: { authorization: `Basic ${auth}`, accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    console.error("[daraja] OAuth request to Safaricom failed:", describeError(error));
    throw new DarajaError("Safaricom's servers could not be reached from the shop's server. Try again in a moment.");
  }

  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const token = body?.access_token;
  if (!response.ok || typeof token !== "string" || !token) {
    const reason = upstreamMessage(body, `HTTP ${response.status}`);
    console.error("[daraja] OAuth refused:", response.status, reason);
    throw new DarajaError(
      `Safaricom did not accept these keys: ${reason}. Check they match the ${creds.environment === "live" ? "Live" : "Sandbox"} app on the Daraja portal.`,
      response.status >= 400 && response.status < 500 ? 400 : 502,
    );
  }

  const seconds = Number(body?.expires_in ?? 3599);
  const ttl = Number.isFinite(seconds) && seconds > 120 ? seconds - 60 : Math.max(10, Math.min(Number.isFinite(seconds) ? seconds : 3599, 3599) / 2);
  tokens.set(key, { token, expiresAt: Date.now() + ttl * 1000 });
  return token;
}

async function darajaPost(
  creds: DarajaCredentials,
  path: string,
  payload: unknown,
): Promise<{ status: number; ok: boolean; body: Record<string, unknown> | null }> {
  async function once(force: boolean) {
    const token = await requestAccessToken(creds, { force });
    let response: Response;
    try {
      response = await fetch(`${darajaBase(creds.environment)}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      console.error(`[daraja] ${path} request to Safaricom failed:`, describeError(error));
      throw new DarajaError("Safaricom's servers could not be reached from the shop's server. Try again in a moment.");
    }
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: response.status, ok: response.ok, body };
  }

  let result = await once(false);
  if (result.status === 401) {
    tokens.delete(cacheKey(creds));
    result = await once(true);
  }
  return result;
}

export interface DarajaCharge {
  reference: string;
  checkoutRequestId: string;
  merchantRequestId: string;
  displayText: string;
  timestamp: string;
}

/** Sends the STK prompt itself. The customer still approves it on their phone. */
export async function stkPush(
  creds: DarajaCredentials,
  input: {
    phone: string;
    amount: number;
    callbackUrl: string;
    reference: string;
    timestamp?: string;
    now?: Date;
  },
): Promise<DarajaCharge> {
  const timestamp = input.timestamp ?? nairobiTimestamp(input.now ?? new Date());
  const body = buildStkPushBody({
    businessShortcode: creds.businessShortcode,
    tillNumber: creds.tillNumber,
    passkey: creds.passkey,
    timestamp,
    phone: input.phone,
    amount: input.amount,
    reference: input.reference,
    callbackUrl: input.callbackUrl,
  });

  const result = await darajaPost(creds, "/mpesa/stkpush/v1/processrequest", body);
  const checkoutRequestId = result.body?.CheckoutRequestID;
  if (!result.ok || String(result.body?.ResponseCode ?? "") !== "0" || typeof checkoutRequestId !== "string" || !checkoutRequestId) {
    throw new DarajaError(upstreamMessage(result.body, `Safaricom refused that (${result.status}).`), 502);
  }

  return {
    reference: input.reference,
    checkoutRequestId,
    merchantRequestId: String(result.body?.MerchantRequestID ?? ""),
    displayText: "Ask the customer to check their phone and enter their M-Pesa PIN.",
    timestamp,
  };
}

/* ---------------------------- The shop's saved keys ---------------------------- */

interface CredentialRow {
  environment?: string | null;
  shortcode?: string | null;
  till_number?: string | null;
  consumer_key?: string | null;
  consumer_secret?: string | null;
  passkey?: string | null;
  updated_at?: string | Date | null;
}

interface ChargeRow {
  reference?: string;
  provider?: string | null;
  environment?: string | null;
  shortcode?: string | null;
  phone?: string | null;
  amount?: number | string | null;
  amount_paid?: number | string | null;
  status?: string | null;
  checkout_request_id?: string | null;
  request_timestamp?: string | null;
  result_code?: string | null;
  result_desc?: string | null;
  mpesa_code?: string | null;
}

const asEnvironment = (value: unknown): DarajaEnvironment | null =>
  value === "live" || value === "sandbox" ? value : null;

const isCompleteRow = (row: CredentialRow | null | undefined): row is CredentialRow =>
  Boolean(row && asEnvironment(row.environment) && row.shortcode && row.consumer_key && row.consumer_secret && row.passkey);

function isMissingTable(error: unknown): boolean {
  const candidate = error as { code?: string; message?: string } | null;
  return candidate?.code === "42P01" || /relation .* does not exist/i.test(candidate?.message ?? "");
}

async function readCredentialRow(): Promise<CredentialRow | null> {
  try {
    const sql = db();
    const rows = (await sql`
      select environment, shortcode, till_number, consumer_key, consumer_secret, passkey, updated_at
      from payment_credentials where id = 'shop' and provider = 'daraja' limit 1
    `) as CredentialRow[];
    return rows[0] ?? null;
  } catch (error) {
    if (isMissingTable(error)) return null;
    throw error;
  }
}

export async function darajaStatus(): Promise<DarajaStatus> {
  const credentialsKey = credentialsKeyReady();
  const row = await readCredentialRow();
  if (!isCompleteRow(row)) {
    return {
      configured: false, stored: false, environment: null,
      businessShortcode: null, tillNumber: null, updatedAt: null, credentialsKey,
    };
  }
  const updated = row.updated_at ? new Date(row.updated_at).getTime() : NaN;
  return {
    configured: credentialsKey,
    stored: true,
    environment: asEnvironment(row.environment),
    businessShortcode: row.shortcode ?? null,
    tillNumber: trimmed(row.till_number) || null,
    updatedAt: Number.isFinite(updated) ? updated : null,
    credentialsKey,
  };
}

/** The opened keys for this request, or null when the shop has never saved any. */
export async function loadDarajaCredentials(): Promise<DarajaCredentials | null> {
  const row = await readCredentialRow();
  if (!isCompleteRow(row)) return null;
  const environment = asEnvironment(row.environment);
  if (!environment) return null;
  // Older rows have no separate till_number yet; keep the Till number they
  // already had until the shop enters the Store shortcode and Till separately.
  const businessShortcode = row.shortcode ?? "";
  const tillNumber = trimmed(row.till_number) || businessShortcode;
  // If keys exist but the deployment's master key is missing, this throws
  // rather than quietly falling back to another provider.
  return {
    environment,
    businessShortcode,
    tillNumber,
    consumerKey: open(row.consumer_key ?? ""),
    consumerSecret: open(row.consumer_secret ?? ""),
    passkey: open(row.passkey ?? ""),
  };
}

export async function saveDarajaCredentials(
  input: Partial<Record<keyof DarajaCredentials, unknown>>,
  updatedBy?: string | null,
): Promise<DarajaStatus> {
  const environment = asEnvironment(input.environment);
  if (!environment) throw new DarajaError("Choose Sandbox for testing or Live for real payments.", 400);
  if (!credentialsKeyReady()) {
    throw new SecretsError(
      "This deployment has no credential key yet, so payment keys cannot be stored. Add DARAJA_CREDENTIALS_KEY on Vercel, redeploy, and try again.",
      503,
    );
  }

  // Blank key fields keep what is already saved for the same environment, so
  // a shop can change only its Store shortcode and Till number without typing
  // its keys again. Switching environment always needs fresh keys.
  const existing = await readCredentialRow();
  const sameEnv = isCompleteRow(existing) && asEnvironment(existing?.environment) === environment ? existing : null;
  const keep = (value: unknown, stored: string | null | undefined) =>
    trimmed(value) || (sameEnv ? open(stored ?? "") : "");

  const creds = validateDarajaInput({
    environment,
    consumerKey: keep(input.consumerKey, sameEnv?.consumer_key),
    consumerSecret: keep(input.consumerSecret, sameEnv?.consumer_secret),
    passkey: keep(input.passkey, sameEnv?.passkey),
    businessShortcode: keep(input.businessShortcode, sameEnv?.shortcode),
    tillNumber: keep(input.tillNumber, sameEnv?.till_number),
  });

  const sql = db();
  try {
    await sql`
      insert into payment_credentials
        (id, provider, environment, shortcode, till_number, consumer_key, consumer_secret, passkey, updated_at, updated_by)
      values
        ('shop', 'daraja', ${creds.environment}, ${creds.businessShortcode}, ${creds.tillNumber}, ${seal(creds.consumerKey)}, ${seal(creds.consumerSecret)}, ${seal(creds.passkey)}, now(), ${updatedBy ?? null})
      on conflict (id) do update set
        provider = 'daraja',
        environment = excluded.environment,
        shortcode = excluded.shortcode,
        till_number = excluded.till_number,
        consumer_key = excluded.consumer_key,
        consumer_secret = excluded.consumer_secret,
        passkey = excluded.passkey,
        updated_at = now(),
        updated_by = excluded.updated_by
    `;
  } catch (error) {
    if (isMissingTable(error)) {
      throw new SecretsError(
        "The payments tables are not on the shop's database yet. Run the database migration, then try again.",
        503,
      );
    }
    throw error;
  }
  return darajaStatus();
}

export async function clearDarajaCredentials(): Promise<DarajaStatus> {
  try {
    const sql = db();
    await sql`delete from payment_credentials where id = 'shop' and provider = 'daraja'`;
  } catch (error) {
    if (!isMissingTable(error)) throw error;
  }
  return darajaStatus();
}

/**
 * Checks the Consumer Key and Secret against Safaricom's OAuth endpoint.
 * The Passkey and Till number can only be proven by a real prompt, which this
 * never sends on its own.
 */
export async function testDarajaCredentials(
  input?: Partial<Record<keyof DarajaCredentials, unknown>>,
): Promise<{ ok: true; message: string }> {
  const provided = Boolean(trimmed(input?.consumerKey) || trimmed(input?.consumerSecret));
  const keys = provided
    ? validateDarajaKeys(input ?? {})
    : await loadDarajaCredentials();
  if (!keys) throw new DarajaError("No Safaricom keys are saved yet.", 400);
  await requestAccessToken(keys, { force: true });
  return {
    ok: true,
    message: "Safaricom accepted the Consumer Key and Secret. The Passkey, Store shortcode and Till number are checked when the first real request is sent.",
  };
}

/* ---------------------------- Starting a payment ---------------------------- */

/** Works out the public HTTPS callback from the request Vercel received. */
export function callbackUrlFor(host: string | undefined, forwardedProto?: string | string[]): string {
  const override = process.env.DARAJA_CALLBACK_URL?.trim();
  if (override) return override;
  if (!host) {
    throw new DarajaError(
      "This server does not know its public web address, so Safaricom has nowhere to send the result.",
      500,
    );
  }
  const protoHeader = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
  const proto = (protoHeader ?? "").split(",")[0].trim() || "https";
  return `${proto}://${host}/api/payments/daraja/callback`;
}

function assertCallbackUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new DarajaError("The callback address for Safaricom is not a valid link.", 500);
  }
  if (parsed.protocol !== "https:") {
    throw new DarajaError("Safaricom needs an HTTPS callback address, so this server's address cannot be used.", 500);
  }
}

export async function chargeDaraja(input: {
  phone: string;
  amount: number;
  callbackUrl: string;
  deviceId?: string;
  now?: Date;
}): Promise<StartedDarajaCharge> {
  const creds = await loadDarajaCredentials();
  if (!creds) throw new DarajaError("Safaricom M-Pesa is not set up on this shop's server.", 503);

  const phone = normalizePhone(input.phone);
  if (!phone) throw new DarajaError("That does not look like a Kenyan phone number.", 400);
  const amount = wholeShillingAmount(input.amount);
  assertCallbackUrl(input.callbackUrl);

  const reference = newDarajaReference();
  const timestamp = nairobiTimestamp(input.now ?? new Date());
  const sql = db();

  // Record the attempt first. If Safaricom accepts the prompt, the callback
  // always has a row to match even if this request is cut off afterwards.
  await sql`
    insert into mpesa_charges
      (reference, provider, environment, shortcode, till_number, phone, amount, status, request_timestamp, device_id)
    values
      (${reference}, 'daraja', ${creds.environment}, ${creds.businessShortcode}, ${creds.tillNumber}, ${phone}, ${amount}, 'pending', ${timestamp}, ${input.deviceId ?? null})
  `;

  let pushed: DarajaCharge;
  try {
    pushed = await stkPush(creds, {
      phone,
      amount,
      callbackUrl: input.callbackUrl,
      reference,
      timestamp,
    });
  } catch (error) {
    try {
      await sql`
        update mpesa_charges set status = 'failed', result_desc = ${(error as Error).message}, updated_at = now()
        where reference = ${reference} and status = 'pending'
      `;
    } catch { /* the original Safaricom refusal matters more */ }
    throw error;
  }

  await sql`
    update mpesa_charges
    set merchant_request_id = ${pushed.merchantRequestId}, checkout_request_id = ${pushed.checkoutRequestId}, updated_at = now()
    where reference = ${reference}
  `;
  return { reference, displayText: pushed.displayText };
}

/* ---------------------------- Checking a payment ---------------------------- */

async function readCharge(reference: string): Promise<ChargeRow | null> {
  try {
    const sql = db();
    const rows = (await sql`
      select reference, provider, environment, shortcode, phone, amount, amount_paid, status,
             checkout_request_id, request_timestamp, result_code, result_desc, mpesa_code
      from mpesa_charges where reference = ${reference} limit 1
    `) as ChargeRow[];
    return rows[0] ?? null;
  } catch (error) {
    if (isMissingTable(error)) return null;
    throw error;
  }
}

/** Which provider started a reference, or null when it is not in this table. */
export async function chargeProvider(reference: string): Promise<string | null> {
  if (!reference) return null;
  const row = await readCharge(reference);
  return row?.provider ?? null;
}

export async function checkDarajaCharge(reference: string): Promise<MpesaResult> {
  const ref = String(reference ?? "").trim();
  if (!ref) throw new DarajaError("Which payment?", 400);
  const row = await readCharge(ref);
  if (!row) throw new DarajaError("That payment is not on this shop's server.", 404);

  const amount = Number(row.amount ?? 0);
  if (row.status === "paid") {
    const paid = row.amount_paid !== null && row.amount_paid !== undefined ? Number(row.amount_paid) : amount;
    return { state: "paid", code: row.mpesa_code ?? undefined, message: "Payment received.", amount: paid };
  }
  if (row.status === "failed") {
    return { state: "failed", message: row.result_desc || "The customer did not complete the payment.", amount };
  }
  if (!row.checkout_request_id) {
    return { state: "pending", message: "Still waiting for the prompt to be sent.", amount };
  }

  const creds = await loadDarajaCredentials();
  if (!creds) {
    throw new DarajaError(
      "Safaricom keys were removed, so this payment cannot be checked with Safaricom. Check the Till statement or confirm by hand.",
      503,
    );
  }

  const body = buildStkQueryBody({
    businessShortcode: row.shortcode || creds.businessShortcode,
    passkey: creds.passkey,
    timestamp: row.request_timestamp || nairobiTimestamp(),
    checkoutRequestId: row.checkout_request_id,
  });
  const result = await darajaPost(creds, "/mpesa/stkpushquery/v1/query", body);
  const folded = foldStkQuery(result.body, result.status);

  if (folded.state === "pending") return { state: "pending", message: folded.message, amount };

  const sql = db();
  if (folded.state === "paid") {
    await sql`
      update mpesa_charges
      set status = 'paid', result_code = ${folded.resultCode ?? "0"}, result_desc = ${folded.message}, updated_at = now()
      where reference = ${ref} and status = 'pending'
    `;
  } else {
    // Never downgrade a payment the callback already confirmed as paid.
    await sql`
      update mpesa_charges
      set status = 'failed', result_code = ${folded.resultCode ?? null}, result_desc = ${folded.message}, updated_at = now()
      where reference = ${ref} and status = 'pending'
    `;
  }

  // Read once more: Safaricom's callback may have arrived while the query ran,
  // bringing the M-Pesa code with it - or proving the payment paid just before
  // the query said otherwise.
  const fresh = await readCharge(ref);
  if (fresh?.status === "paid") {
    return { state: "paid", code: fresh.mpesa_code ?? undefined, message: "Payment received.", amount };
  }
  return { state: "failed", message: folded.message, amount };
}

/* ---------------------------- Safaricom's callback ---------------------------- */

export interface CallbackOutcome {
  handled: boolean;
  reference?: string;
  status?: "paid" | "failed";
}

/**
 * Records Safaricom's callback. Only a checkout id this server issued can
 * match, and only the right amount and phone can mark it paid. Unknown or
 * malformed callbacks are ignored without an error so Safaricom does not keep
 * retrying them.
 */
export async function handleDarajaCallback(payload: unknown): Promise<CallbackOutcome> {
  // Some sandbox setups hand the body over as a JSON string rather than an object.
  if (typeof payload === "string") {
    try { payload = JSON.parse(payload); } catch { return { handled: false }; }
  }
  const callback = parseCallback(payload);
  if (!callback) return { handled: false };

  const sql = db();
  let rows: ChargeRow[];
  try {
    rows = (await sql`
      select reference, phone, amount, status, mpesa_code
      from mpesa_charges where checkout_request_id = ${callback.checkoutRequestId} limit 1
    `) as ChargeRow[];
  } catch (error) {
    if (isMissingTable(error)) return { handled: false };
    throw error;
  }

  const charge = rows[0];
  if (!charge?.reference) return { handled: false };
  if (charge.status === "paid" && charge.mpesa_code) {
    return { handled: true, reference: charge.reference, status: "paid" };
  }
  if (charge.status === "failed") {
    return { handled: true, reference: charge.reference, status: "failed" };
  }

  const verdict = evaluateCallback(
    {
      reference: charge.reference,
      phone: String(charge.phone ?? ""),
      amount: Number(charge.amount ?? 0),
      status: String(charge.status ?? "pending"),
    },
    callback,
  );
  const raw = JSON.stringify(payload ?? {});

  if (verdict.state === "paid") {
    await sql`
      update mpesa_charges
      set status = 'paid', amount_paid = ${verdict.amountPaid}, mpesa_code = ${verdict.code},
          result_code = ${verdict.resultCode}, result_desc = ${verdict.resultDesc},
          callback_payload = ${raw}::jsonb, callback_at = now(), updated_at = now()
      where checkout_request_id = ${callback.checkoutRequestId}
        and (status = 'pending' or (status = 'paid' and mpesa_code is null))
    `;
    return { handled: true, reference: charge.reference, status: "paid" };
  }

  // A status query may already have confirmed the payment; never downgrade it.
  if (charge.status === "paid") {
    return { handled: true, reference: charge.reference, status: "paid" };
  }

  await sql`
    update mpesa_charges
    set status = 'failed', result_code = ${verdict.resultCode}, result_desc = ${verdict.resultDesc},
        callback_payload = ${raw}::jsonb, callback_at = now(), updated_at = now()
    where checkout_request_id = ${callback.checkoutRequestId} and status = 'pending'
  `;
  return { handled: true, reference: charge.reference, status: "failed" };
}
