/*
 * The shop's Safaricom Daraja keys, from the browser's side.
 *
 * The keys are typed in once - at onboarding, or later in Settings - and sent
 * straight to the shop's server, which seals them. This module never saves them
 * in the browser, localStorage or IndexedDB, and the server never sends them
 * back. All it ever gets back is whether keys are stored, in which mode, and
 * the Till number to show as confirmation.
 *
 * A paired till proves itself with its own device token. A brand new till in
 * onboarding has not paired yet, so it hands over the shop's setup code
 * instead, which the server checks the same way enrolment does.
 */
import { apiErrorMessage } from "./apiError";
import { db } from "./db";

export interface DarajaStatus {
  configured: boolean;
  stored: boolean;
  environment: "sandbox" | "live" | null;
  businessShortcode: string | null;
  tillNumber: string | null;
  updatedAt: number | null;
  credentialsKey: boolean;
}

export interface DarajaInput {
  environment: "sandbox" | "live";
  businessShortcode: string;
  tillNumber: string;
  consumerKey: string;
  consumerSecret: string;
  passkey: string;
}

export const EMPTY_DARAJA_INPUT: DarajaInput = {
  environment: "sandbox", businessShortcode: "", tillNumber: "",
  consumerKey: "", consumerSecret: "", passkey: "",
};

const digits = (value: string) => /^\d{5,8}$/.test(value.trim());

/** True once the shop has typed anything, so a mostly blank step can be skipped. */
export function darajaInputFilled(input: DarajaInput): boolean {
  return Boolean(
    input.businessShortcode.trim() || input.tillNumber.trim() || input.consumerKey.trim()
    || input.consumerSecret.trim() || input.passkey.trim(),
  );
}

/**
 * Whether Save can go ahead. Sandbox asks only for the Consumer Key and Secret.
 * Live needs the Passkey, Store / Head Office shortcode and Till number.
 * When keys are already saved for that same environment, blank key fields keep
 * them, so the shortcodes can be updated without pasting every key again.
 */
export function darajaInputReady(input: DarajaInput, saved?: DarajaStatus | null): boolean {
  const live = input.environment === "live";
  if (live && !(digits(input.businessShortcode) && digits(input.tillNumber))) return false;
  const reuse = Boolean(saved?.stored && saved.environment === input.environment);
  if (reuse) return true;
  const key = Boolean(input.consumerKey.trim() && input.consumerSecret.trim());
  if (!live) return key;
  return key && Boolean(input.passkey.trim());
}

export class DarajaSetupError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "DarajaSetupError";
  }
}

async function authHeaders(setupCode?: string): Promise<Record<string, string>> {
  const token = (await db.syncState.get("sync"))?.token;
  if (token) return { authorization: `Bearer ${token}` };
  if (setupCode?.trim()) return { "x-shop-setup-code": setupCode.trim() };
  throw new DarajaSetupError("Pair this till first, or type the shop's setup code.");
}

async function call<T>(method: string, path: string, setupCode: string | undefined, body?: unknown): Promise<T> {
  const headers = await authHeaders(setupCode);
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: {
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new DarajaSetupError("The shop's server could not be reached. Check the internet connection and try again.");
  }

  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    throw new DarajaSetupError(`The server sent something unexpected (${response.status}).`);
  }
  if (!response.ok) {
    if (response.status === 404) {
      throw new DarajaSetupError(
        "This shop's server does not have the Safaricom key feature yet. Deploy this version of the app, then try again.",
        404,
      );
    }
    throw new DarajaSetupError(apiErrorMessage(parsed, response.status), response.status);
  }
  return parsed as T;
}

/** What the server knows about the saved keys (never the keys themselves). */
export async function darajaStatus(setupCode?: string): Promise<DarajaStatus> {
  return call<DarajaStatus>("GET", "/api/payments/daraja", setupCode);
}

/** Sends the keys once. After this they exist only sealed on the shop's server. */
export async function saveDarajaKeys(
  input: DarajaInput,
  setupCode?: string,
): Promise<{ status: DarajaStatus; message: string }> {
  return call("POST", "/api/payments/daraja", setupCode, { action: "save", ...input });
}

/**
 * Asks Safaricom whether a Consumer Key and Secret work. Passing the form
 * values tests keys before saving; passing nothing tests the saved ones.
 */
export async function testDarajaKeys(
  input?: DarajaInput,
  setupCode?: string,
): Promise<{ ok: true; message: string }> {
  const typedKeys = Boolean(input && (input.consumerKey.trim() || input.consumerSecret.trim()));
  return call("POST", "/api/payments/daraja", setupCode, {
    action: "test",
    ...(typedKeys ? {
      environment: input!.environment,
      consumerKey: input!.consumerKey.trim(),
      consumerSecret: input!.consumerSecret.trim(),
    } : {}),
  });
}

/** Removes the saved keys, so the shop falls back to Paystack if it has one. */
export async function removeDarajaKeys(setupCode?: string): Promise<{ status: DarajaStatus; message: string }> {
  return call("DELETE", "/api/payments/daraja", setupCode);
}
