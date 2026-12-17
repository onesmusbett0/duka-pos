/*
 * POST /api/payments/mpesa   { "phone": "0712...", "amount": 250 }  -> start
 * GET  /api/payments/mpesa?reference=...                            -> check
 *
 * The till sends the phone number and the amount it already has, and Paystack
 * pushes the M-Pesa prompt straight to that phone. No Paystack window is ever
 * opened and the secret key never reaches the browser - it lives only in this
 * deployment's environment.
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
import { BadRequest, fail, readJson, send } from "../../server/http.js";
import { chargeMpesa, PaystackError, verifyMpesa } from "../../server/paystack.js";

interface Body {
  phone?: string;
  amount?: number;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method === "GET") {
      const url = new URL(req.url ?? "", "http://localhost");
      await requireDevice(req);
      const result = await verifyMpesa(url.searchParams.get("reference") ?? "");
      return send(res, 200, result);
    }

    if (req.method !== "POST") return send(res, 405, { error: "Send a POST to start a payment, or a GET to check one." });

    await requireDevice(req);
    const body = await readJson<Body>(req, 8 * 1024);
    if (!body.phone) throw new BadRequest("Whose phone should the request go to?");

    const charge = await chargeMpesa({ phone: String(body.phone), amount: Number(body.amount) });
    send(res, 200, charge);
  } catch (error) {
    if (error instanceof PaystackError) return send(res, error.status, { error: error.message });
    fail(res, error);
  }
}
