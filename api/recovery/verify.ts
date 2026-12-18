/*
 * POST /api/recovery/verify
 *
 * Checks the shop's setup code so a locked-out owner can reset this till's
 * local passcode. The server is only the referee: the new passcode is hashed
 * and saved on the till afterwards and never leaves the device.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { requireSetupCode } from "../../server/auth.js";
import { fail, send } from "../../server/http.js";

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method !== "POST") return send(res, 405, { error: "Use POST" });
    await requireSetupCode(req);
    send(res, 200, { ok: true });
  } catch (error) {
    fail(res, error);
  }
}
