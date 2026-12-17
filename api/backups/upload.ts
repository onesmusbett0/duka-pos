import type { IncomingMessage, ServerResponse } from "node:http";
import { handleUpload } from "@vercel/blob/client";
import { readJson } from "../../server/http";
import { requireDevice } from "../../server/auth.js";
import { send, fail } from "../../server/http";

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method !== "POST") {
      return send(res, 405, { error: "Use POST" });
    }

    const body = await readJson<any>(req);
    // Only handing out a token spends the shop's storage, so only that step is gated on the till being paired.
    const result = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async () => {
        await requireDevice(req);
        return { allowedContentTypes: ["application/octet-stream"], maximumSizeInBytes: 5 * 1024 * 1024 };
      },
    });

    send(res, 200, result);
  } catch (error) {
    fail(res, error);
  }
}
