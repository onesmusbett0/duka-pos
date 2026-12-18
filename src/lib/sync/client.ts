/*
 * Talking to the shop's server.
 *
 * Same origin in production, so the paths are plain. In development the Vite
 * server proxies /api to the deployed functions, which keeps the browser code
 * identical in both places.
 */

export interface SyncChanges {
  [table: string]: Record<string, unknown>[];
}

export interface PullResult {
  cursor: number;
  more: boolean;
  changes: SyncChanges;
  receiptCode: string;
}

export interface PushResult {
  applied: Record<string, number>;
  cursor: number;
}

export class SyncError extends Error {}

async function call<T>(path: string, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    // A dropped connection is not a bug: the till simply tries again later.
    throw new SyncError("No internet");
  }

  const text = await response.text();
  let body: unknown = undefined;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    throw new SyncError(`The server sent something unexpected (${response.status})`);
  }

  if (!response.ok) {
    const message = (body as { error?: string } | undefined)?.error;
    throw new SyncError(message ?? `The server refused that (${response.status})`);
  }
  return body as T;
}

export function enroll(code: string, name: string) {
  return call<{ deviceId: string; token: string; receiptCode: string }>("/api/devices/enroll", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name }),
  });
}

export function pull(token: string, cursor: number) {
  return call<PullResult>(`/api/sync/pull?since=${Math.max(0, Math.floor(cursor))}`, {
    method: "GET",
    headers: { authorization: `Bearer ${token}` },
  });
}

export function push(token: string, changes: SyncChanges) {
  return call<PushResult>("/api/sync/push", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ changes }),
  });
}
