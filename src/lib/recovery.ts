const RECOVERY_WINDOW_SECONDS = 15 * 60;

/**
 * True when the session was opened through an e-mailed link in the last 15 minutes. GoTrue lists
 * how a session was authenticated in the `amr` claim. Without this check, anyone with access to
 * an open session could set a new password without knowing the old one.
 */
export function openedByEmailLink(amr: unknown, nowSeconds = Date.now() / 1000): boolean {
  if (!Array.isArray(amr)) return false;
  return amr.some((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return false;
    const { method, timestamp } = entry as { method?: unknown; timestamp?: unknown };
    if (method !== "otp" && method !== "recovery") return false;
    return typeof timestamp === "number" && nowSeconds - timestamp < RECOVERY_WINDOW_SECONDS;
  });
}
