/*
 * POST /api/payments/mpesa   { "phone": "0712...", "amount": 250 }  -> start
 * GET  /api/payments/mpesa?reference=...                            -> check
 *
 * The till sends the phone number and the amount it already has, and the shop's
 * server asks the active provider to push the M-Pesa prompt straight to that
 * phone. No provider window is ever opened and no secret key reaches the
 * browser - keys live only on this deployment's server.
 *
 * Whichever way is set up is used: Safaricom Daraja when the shop has saved its
 * own Till keys (the prompt shows the shop's name and money lands in its Till),
 * otherwise Paystack when its secret key is present. A payment is recorded by
 * the provider that started it, so switching later cannot misroute an old one.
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
  callbackUrlFor, chargeDaraja, chargeProvider, checkDarajaCharge, DarajaError, loadDarajaCredentials,
} from "../../server/daraja.js";
import { BadRequest, fail, readJson, send } from "../../server/http.js";
import { chargeMpesa, PaystackError, paystackConfigured, verifyMpesa } from "../../server/paystack.js";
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

      // Ask the provider that actually started this payment. Old Paystack
      // charges have no row in the new table and still verify as before.
      const provider = await chargeProvider(reference);
      if (provider === "daraja") return send(res, 200, await checkDarajaCharge(reference));
      if (paystackConfigured()) return send(res, 200, await verifyMpesa(reference));
      throw new PaystackError("Online payments are not set up on this shop's server.", 503);
    }

    if (req.method !== "POST") return send(res, 405, { error: "Send a POST to start a payment, or a GET to check one." });

    const device = await requireDevice(req);
    const body = await readJson<Body>(req, 8 * 1024);
    if (!body.phone) throw new BadRequest("Whose phone should the request go to?");

    // If keys are saved, they win. A failure to open them is reported rather
    // than silently sending the charge through Paystack instead.
    const daraja = await loadDarajaCredentials();
    if (daraja) {
      const charge = await chargeDaraja({
        phone: String(body.phone),
        amount: Number(body.amount),
        callbackUrl: callbackUrlFor(req.headers.host, req.headers["x-forwarded-proto"]),
        deviceId: device.id,
      });
      return send(res, 200, charge);
    }

    const charge = await chargeMpesa({ phone: String(body.phone), amount: Number(body.amount) });
    send(res, 200, charge);
  } catch (error) {
    if (error instanceof DarajaError || error instanceof PaystackError || error instanceof SecretsError) {
      return send(res, error.status, { error: error.message });
    }
    fail(res, error);
  }
}
