/*
 * GET /api/sync/pull?since=<cursor>
 *
 * Hands the till everything that changed since the cursor it last stored, from
 * every table at once, so one request keeps the whole shop in step.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { requireDevice } from "../../server/auth.js";
import { fail, send } from "../../server/http.js";
import { BATCH_LIMIT, pull } from "../../server/sync.js";

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method !== "GET") return send(res, 405, { error: "Use GET" });
    const device = await requireDevice(req);

    const url = new URL(req.url ?? "/", "http://localhost");
    const raw = Number(url.searchParams.get("since") ?? 0);
    const since = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
    const limit = Math.min(BATCH_LIMIT, Math.max(1, Number(url.searchParams.get("limit")) || BATCH_LIMIT));

    const result = await pull(since, limit);
    send(res, 200, { ...result, receiptCode: device.receiptCode });
  } catch (error) {
    fail(res, error);
  }
}
