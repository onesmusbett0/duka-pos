/*
 * Locking up the payment keys the shop types in.
 *
 * Daraja gives a shop three secrets: a consumer secret and a passkey that can
 * move real money, plus a consumer key that identifies them. The browser sends
 * them once, the server keeps them in Postgres sealed, and nobody - not the
 * till, not the sync, not an exported database dump - ever sees them in the
 * clear again.
 *
 * AES-256-GCM is used because it both hides the value and detects tampering:
 * a changed byte makes decryption fail rather than quietly produce a wrong key.
 * The master key lives in the deployment's environment (DARAJA_CREDENTIALS_KEY,
 * 32 random bytes, base64), so a database leak alone is not enough.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export class SecretsError extends Error {
  constructor(message: string, readonly status = 500) {
    super(message);
    this.name = "SecretsError";
  }
}

const KEY_NAME = "DARAJA_CREDENTIALS_KEY";

function key(): Buffer {
  const raw = process.env[KEY_NAME]?.trim();
  if (!raw) {
    throw new SecretsError("This deployment has no credential key yet, so payment keys cannot be stored.", 503);
  }
  const buffer = Buffer.from(raw, "base64");
  if (buffer.length !== 32) {
    throw new SecretsError("DARAJA_CREDENTIALS_KEY on this deployment is not 32 bytes, base64 encoded.", 503);
  }
  return buffer;
}

/** True when the deployment can seal and open payment keys. */
export function credentialsKeyReady(): boolean {
  try {
    key();
    return true;
  } catch {
    return false;
  }
}

/** A fresh, random starting point for every value, so equal keys look different. */
export function seal(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const sealed = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), sealed.toString("base64url")].join(".");
}

/** Reverses seal(). Any edit to the stored text fails here. */
export function open(sealed: string): string {
  const [version, iv, tag, body] = String(sealed ?? "").split(".");
  if (version !== "v1" || !iv || !tag || body === undefined) {
    throw new SecretsError("A stored payment key is unreadable. Enter the Safaricom keys again.", 500);
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
  } catch (error) {
    if (error instanceof SecretsError) throw error;
    throw new SecretsError("A stored payment key could not be opened. Enter the Safaricom keys again.", 500);
  }
}
