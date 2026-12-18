/*
 * POST /api/devices/enroll  { "code": "<shop setup code>", "name": "Counter" }
 *
 * Pairs one till with the shop. The setup code lives in the deployment's
 * environment rather than the database, so it can be rotated without touching
 * the tills that already work. The token is returned exactly once and stored on
 * the device; the database keeps only its hash.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { enroll } from "../../server/auth.js";
import { readJson, fail, send } from "../../server/http.js";

interface Body {
  code?: string;
  name?: string;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method !== "POST") return send(res, 405, { error: "Use POST" });
    const body = await readJson<Body>(req, 8 * 1024);

    const device = await enroll(String(body.name ?? "Till"), String(body.code ?? ""));
    send(res, 200, { deviceId: device.id, token: device.token, receiptCode: device.receiptCode });
  } catch (error) {
    fail(res, error);
  }
}
