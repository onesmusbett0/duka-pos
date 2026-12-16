/*
 * Small request and response helpers for the API functions.
 *
 * Vercel's Node runtime hands a function plain `IncomingMessage` and
 * `ServerResponse` (no framework), so JSON parsing and status codes are done
 * here, once, instead of in every endpoint.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { Unauthorized } from "./auth.js";

export class BadRequest extends Error {}

/** Reads a JSON body, refusing anything unreasonably large. */
export async function readJson<T>(req: IncomingMessage, maxBytes = 4 * 1024 * 1024): Promise<T> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > maxBytes) throw new BadRequest("Body is too large");
    chunks.push(buffer);
  }
  if (!chunks.length) return {} as T;
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T;
  } catch {
    throw new BadRequest("Body is not valid JSON");
  }
}

export function send(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  // Sync answers are only ever useful fresh: a cached pull would hide changes.
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(payload));
}

export function fail(res: ServerResponse, error: unknown) {
  if (error instanceof Unauthorized) return send(res, 401, { error: error.message });
  if (error instanceof BadRequest) return send(res, 400, { error: error.message });
  console.error("[api]", error);
  return send(res, 500, { error: "Something went wrong on the server" });
}
