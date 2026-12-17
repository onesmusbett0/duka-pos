import type { IncomingMessage, ServerResponse } from "node:http";
import { send } from "../../server/http";
import { requireDevice } from "../../server/auth.js";
import { getCloudBackupUrl } from "../../lib/backup";

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method !== "GET") {
      return send(res, 405, { error: "Use GET" });
    }

    await requireDevice(req);
    const url = new URL(req.url ?? "http://localhost", "http://localhost");
    const backupId = url.searchParams.get("backupId");
    if (!backupId) {
      return send(res, 400, { error: "Missing backupId" });
    }

    const url = await getCloudBackupUrl(backupId);
    if (!url) {
      return send(res, 404, { error: "Backup file not found" });
    }

    const response = await fetch(url);
    if (!await response.ok()) {
      return send(res, 404, { error: "Backup file not found" });
    }

    const blob = await response.blob();
    const filename = `duka-backup-${new Date().toISOString().slice(0, 10)}.json`;
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", "application/octet-stream");
    res.end(await response.arrayBuffer());
  } catch (error) {
    fail(res, error);
  }
}