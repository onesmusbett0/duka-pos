/*
 * POST /api/payments/daraja/callback
 *
 * Safaricom calls this public HTTPS address when an STK prompt finishes. There
 * is no till token on this request: Safaricom does not have one. The protection
 * is the checkout id this server received privately from Safaricom and stored
 * against the attempt; a callback can only change a row it matches, and a
 * success still has to report the amount and phone the till asked for.
 *
 * Anything unknown or malformed is acknowledged with 200 so Safaricom does not
 * keep retrying it, while a database failure gets a 500 so the callback can be
 * delivered again.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleDarajaCallback } from "../../../server/daraja.js";
import { BadRequest, readJson, send } from "../../../server/http.js";

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "POST") return send(res, 405, { error: "Safaricom calls this with POST." });

  try {
    const payload = await readJson<unknown>(req, 64 * 1024);
    await handleDarajaCallback(payload);
    send(res, 200, { ResultCode: 0, ResultDesc: "Accepted" });
  } catch (error) {
    if (error instanceof BadRequest) return send(res, 400, { ResultCode: 1, ResultDesc: error.message });
    console.error("[daraja callback]", error);
    send(res, 500, { ResultCode: 1, ResultDesc: "Could not record the payment" });
  }
}
