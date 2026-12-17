/*
 * /api/payments/daraja  - the shop's Safaricom Daraja keys, kept on the server
 *
 *   GET     -> whether keys are saved, and in which mode (never the keys)
 *   POST    -> { action: "save" | "test", environment, businessShortcode,
 *                tillNumber, consumerKey, consumerSecret, passkey }
 *   DELETE  -> remove the saved keys, falling back to Paystack if configured
 *
 * A paired till is the normal caller. Onboarding has not enrolled this till
 * yet, so the shop's setup code is accepted as the other way to prove it is
 * the owner. Keys arrive in memory, are sealed by server/secrets.ts straight
 * away, and are never sent back to any browser.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { requireAdmin } from "../../../server/auth.js";
import {
  clearDarajaCredentials, DarajaError, darajaStatus, saveDarajaCredentials, testDarajaCredentials,
} from "../../../server/daraja.js";
import { BadRequest, fail, readJson, send } from "../../../server/http.js";
import { SecretsError } from "../../../server/secrets.js";

interface Body {
  action?: string;
  environment?: string;
  businessShortcode?: string;
  tillNumber?: string;
  consumerKey?: string;
  consumerSecret?: string;
  passkey?: string;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method === "GET") {
      await requireAdmin(req);
      return send(res, 200, await darajaStatus());
    }

    if (req.method === "DELETE") {
      await requireAdmin(req);
      const status = await clearDarajaCredentials();
      return send(res, 200, { status, message: "Safaricom keys removed from the shop's server." });
    }

    if (req.method !== "POST") {
      return send(res, 405, { error: "Use GET to look, POST to save or test, and DELETE to remove." });
    }

    const admin = await requireAdmin(req);
    const body = await readJson<Body>(req, 16 * 1024);

    if (body.action === "test") {
      const typedSomething = Boolean(body.consumerKey || body.consumerSecret);
      const result = await testDarajaCredentials(typedSomething ? body : undefined);
      return send(res, 200, result);
    }

    if (body.action !== undefined && body.action !== "save") throw new BadRequest("Unknown action");

    const status = await saveDarajaCredentials(
      {
        environment: body.environment,
        businessShortcode: body.businessShortcode,
        tillNumber: body.tillNumber,
        consumerKey: body.consumerKey,
        consumerSecret: body.consumerSecret,
        passkey: body.passkey,
      },
      admin.label,
    );
    send(res, 200, { status, message: "Safaricom keys saved on the shop's server." });
  } catch (error) {
    if (error instanceof DarajaError || error instanceof SecretsError) {
      return send(res, error.status, { error: error.message });
    }
    if (error instanceof BadRequest) return send(res, 400, { error: error.message });
    fail(res, error);
  }
}
