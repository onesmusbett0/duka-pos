import type { IncomingMessage, ServerResponse } from "node:http";
import { send, fail } from "../../server/http";
import { requireDevice } from "../../server/auth.js";

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method !== "GET") {
      return send(res, 405, { error: "Use GET" });
    }

    await requireDevice(req);
    const search = new URL(req.url ?? "http://localhost", "http://localhost").searchParams;
    const backupId = search.get("backupId");
    if (!backupId) {
      return send(res, 400, { error: "Missing backupId" });
    }

    // Backup files are stored in Vercel Blob with paths like: backups/{backupId}.json.enc
    // The frontend downloads directly from the Blob URL
    send(res, 200, { 
      url: `https://duka-pos-eight.vercel.app/api/backups/blob?backupId=${backupId}`,
      note: "Client should download directly from Blob URL" 
    });
  } catch (error) {
    fail(res, error);
  }
}