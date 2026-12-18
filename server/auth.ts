/*
 * Till identity.
 *
 * Each till gets its own token instead of one shared shop secret, so a lost
 * phone can be revoked on its own. Only the SHA-256 of the token is stored, and
 * the token itself exists in exactly two places: the device that enrolled and
 * the response that handed it over.
 *
 * Enrolment is a one-time exchange of the shop's setup code (SHOP_SETUP_CODE in
 * the deployment's environment) for a device token. The code is never stored in
 * the database, so changing it closes the door to new devices without touching
 * the ones already working.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { db } from "./db.js";
import { receiptCodeFromSequence } from "../shared/receiptCode.js";

export const hashToken = (token: string) =>
  createHash("sha256").update(token).digest("hex");

export interface Device {
  id: string;
  name: string;
  receiptCode: string;
}

export class Unauthorized extends Error {}

/** The device behind the Authorization header, or an Unauthorized error. */
export async function requireDevice(req: IncomingMessage): Promise<Device> {
  const header = req.headers.authorization ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) throw new Unauthorized("No device token");

  const sql = db();
  const rows = (await sql`
    select id, name, receipt_code::text as receipt_code
    from devices where token_hash = ${hashToken(token)}
  `) as { id: string; name: string; receipt_code: string }[];
  const row = rows[0];
  if (!row) throw new Unauthorized("Unknown device token");

  // Cheap liveness signal: the shop can see which tills still check in.
  await sql`update devices set last_seen_at = now() where id = ${row.id}`;
  return { id: row.id, name: row.name, receiptCode: receiptCodeFromSequence(row.receipt_code) };
}

/** Compares two secrets without leaking how far the match got. */
function sameSecret(a: string, b: string) {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

/** Turns the shop's setup code into a device row, once. */
export async function enroll(name: string, code: string): Promise<{ id: string; token: string; receiptCode: string }> {
  const expected = process.env.SHOP_SETUP_CODE;
  if (!expected) throw new Unauthorized("This deployment has no setup code, so enrolment is closed");
  if (!code || !sameSecret(code, expected)) throw new Unauthorized("Wrong setup code");

  const token = randomBytes(32).toString("hex");
  const id = crypto.randomUUID();
  const sql = db();
  const rows = (await sql`
    insert into devices (id, name, token_hash) values (${id}, ${name || "Till"}, ${hashToken(token)})
    returning receipt_code::text as receipt_code
  `) as { receipt_code: string }[];
  const receiptCode = rows[0]?.receipt_code;
  if (!receiptCode) throw new Error("Could not assign a receipt code to this till.");
  return { id, token, receiptCode: receiptCodeFromSequence(receiptCode) };
}

/**
 * Checks the shop's setup code from the request header. Used by passcode
 * recovery: the till has no passcode reset secret of its own, so the owner
 * proves they know the shop's setup code online before the local passcode is
 * replaced. The code is never stored on the till or in the database.
 */
export async function requireSetupCode(req: IncomingMessage): Promise<void> {
  const header = req.headers["x-shop-setup-code"];
  const supplied = String(Array.isArray(header) ? header[0] : header ?? "");
  const expected = process.env.SHOP_SETUP_CODE;
  if (!expected) throw new Unauthorized("This deployment has no shop setup code, so passcode reset is closed.");
  if (!supplied || !sameSecret(supplied, expected)) throw new Unauthorized("That shop setup code isn't right.");
}

/**
 * Lets either a paired till or someone holding the shop's setup code change
 * the server-side payment keys. Pairing is preferred for everyday use; the
 * setup code is what lets the onboarding screen save keys before this till has
 * enrolled. A wrong setup code gets the same refusal as no code at all.
 */
export async function requireAdmin(req: IncomingMessage): Promise<{ kind: "device" | "setup"; label: string }> {
  if (req.headers.authorization) {
    const device = await requireDevice(req);
    return { kind: "device", label: device.id };
  }
  const header = req.headers["x-shop-setup-code"];
  const supplied = String(Array.isArray(header) ? header[0] : header ?? "");
  const expected = process.env.SHOP_SETUP_CODE;
  if (!expected || !supplied || !sameSecret(supplied, expected)) {
    throw new Unauthorized("Only a paired till or the shop's setup code can change payment keys");
  }
  return { kind: "setup", label: "setup-code" };
}

export const newDeviceId = () => crypto.randomUUID();
