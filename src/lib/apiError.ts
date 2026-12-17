/*
 * Reads a plain error message out of whatever the server (or the platform
 * sitting in front of it) sent back.
 *
 * Our own endpoints answer { error: "plain words" }, but Vercel answers a
 * missing route with { error: { code: "404", message: "..." } }. Passing that
 * object straight to new Error() would show "[object Object]" on the till.
 */
export function apiErrorMessage(body: unknown, status = 0): string {
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const raw = record?.error;

  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (raw && typeof raw === "object") {
    const nested = raw as { code?: unknown; message?: unknown };
    if (typeof nested.message === "string" && nested.message.trim()) return nested.message.trim();
    if (typeof nested.code === "string" && nested.code.trim()) return `The server refused that (${nested.code.trim()}).`;
  }

  const message = record?.message;
  if (typeof message === "string" && message.trim()) return message.trim();
  return `The server refused that (${status}).`;
}
