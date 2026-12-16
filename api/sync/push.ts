/*
 * POST /api/sync/push  { "changes": { "products": [ ... ], ... } }
 *
 * Takes the rows a till changed while it was offline. The device identity comes
 * from the token, never from the body, so a till cannot write as another one.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { requireDevice } from "../../server/auth.js";
import { readJson, fail, send } from "../../server/http.js";
import { push, type Changes } from "../../server/sync.js";

interface Body {
  changes?: Changes;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method !== "POST") return send(res, 405, { error: "Use POST" });
    const device = await requireDevice(req);

    const body = await readJson<Body>(req);
    const changes = body.changes ?? {};
    if (typeof changes !== "object" || Array.isArray(changes)) {
      return send(res, 400, { error: "changes must be an object of table arrays" });
    }

    const result = await push(device.id, changes);
    send(res, 200, result);
  } catch (error) {
    fail(res, error);
  }
}
