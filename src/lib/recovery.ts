import { apiErrorMessage } from "./apiError";

/**
 * Asks the shop's server whether this is the shop's setup code. The code is
 * sent once over HTTPS and is not stored anywhere on the till.
 */
export async function verifyShopSetupCode(code: string): Promise<void> {
  const trimmed = code.trim();
  if (!trimmed) throw new Error("Type the shop setup code first.");

  let response: Response;
  try {
    response = await fetch("/api/recovery/verify", {
      method: "POST",
      headers: { "x-shop-setup-code": trimmed },
    });
  } catch {
    throw new Error("No internet. Connect once so we can check the shop setup code.");
  }

  if (response.ok) return;

  let body: unknown = null;
  try { body = await response.json(); } catch { /* A proxy or platform error may not be JSON. */ }
  throw new Error(apiErrorMessage(body, response.status));
}
