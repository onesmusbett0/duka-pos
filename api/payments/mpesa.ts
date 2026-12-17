/*
 * POST /api/payments/mpesa   { "phone": "0712...", "amount": 250 }  -> start
 * GET  /api/payments/mpesa?reference=...                            -> check
 *
 * The till sends the phone number and the amount it already has, and the shop's
 * server asks Safaricom Daraja to push the M-Pesa prompt straight to that
 * phone. No provider window is ever opened and no secret key reaches the
 * browser - the shop's keys live sealed on this deployment's server.
 *
 * A mobile money payment finishes on the customer's phone, so the first answer
 * only means the prompt was sent. The till then asks again here every few
 * seconds until the customer approves, refuses, or the 180-second window closes.
 *
 * Only a paired till may charge, on the same reasoning as photo uploads: a till
 * that has not been let into the shop has no business spending its money.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { requireDevice } from "../../server/auth.js";
import {
  callbackUrlFor, chargeDaraja, checkDarajaCharge, DarajaError,
} from "../../server/daraja.js";
import { BadRequest, fail, readJson, send } from "../../server/http.js";
import { SecretsError } from "../../server/secrets.js";

interface Body {
  phone?: string;
  amount?: number;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method === "GET") {
      const url = new URL(req.url ?? "", "http://localhost");
      await requireDevice(req);
      const reference = url.searchParams.get("reference") ?? "";
      if (!reference) throw new BadRequest("Which payment should be checked?");
      return send(res, 200, await checkDarajaCharge(reference));
    }

    if (req.method !== "POST") return send(res, 405, { error: "Send a POST to start a payment, or a GET to check one." });

    const device = await requireDevice(req);
    const body = await readJson<Body>(req, 8 * 1024);
    if (!body.phone) throw new BadRequest("Whose phone should the request go to?");
    if (body.amount === undefined) throw new BadRequest("How much is the customer paying?");

    const charge = await chargeDaraja({
      phone: String(body.phone),
      amount: Number(body.amount),
      callbackUrl: callbackUrlFor(req.headers.host, req.headers["x-forwarded-proto"]),
      deviceId: device.id,
    });
    send(res, 200, charge);
  } catch (error) {
    if (error instanceof DarajaError || error instanceof SecretsError) {
      return send(res, error.status, { error: error.message });
    }
    fail(res, error);
  }
}
