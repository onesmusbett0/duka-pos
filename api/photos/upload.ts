/*
 * POST /api/photos/upload
 *
 * Vercel Blob's client upload handshake. The browser asks here first, this
 * checks the caller is a paired till, and only then hands back a short-lived
 * token that lets the browser PUT the picture straight to Blob storage. The
 * write token itself never reaches the browser, and the photo never passes
 * through a serverless function.
 *
 * The product row carries the resulting URL (photo_url), which travels to the
 * other tills through the normal sync.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { requireDevice } from "../../server/auth.js";
import { readJson, fail, send } from "../../server/http.js";

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method !== "POST") return send(res, 405, { error: "Use POST" });

    const body = await readJson<HandleUploadBody>(req);
    // Only handing out a token spends the shop's storage, so only that step is
    // gated on the till being paired. The upload-completed notice arrives from
    // Vercel's side of the upload, without the till's header, and needs nothing.
    if (body.type === "blob.generate-client-token") await requireDevice(req);

    const result = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async () => ({
        // Photos arrive already compressed to a 600px WebP by the till.
        allowedContentTypes: ["image/webp", "image/jpeg", "image/png"],
        maximumSizeInBytes: 2 * 1024 * 1024,
        // The name is the hash of the bytes, so the same photo is stored once
        // and its URL never changes meaning. Overwriting is therefore safe.
        addRandomSuffix: false,
        allowOverwrite: true,
      }),
      onUploadCompleted: async () => {
        // Nothing to record: the URL was chosen by the till and lives on the
        // product row it is about to push.
      },
    });

    send(res, 200, result);
  } catch (error) {
    fail(res, error);
  }
}
