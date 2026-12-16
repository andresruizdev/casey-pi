/**
 * UI helpers guarded by `hasUI`: json/print modes have no UI and must never
 * receive UI calls. Only portable methods (setStatus, notify) are used, so the
 * same code works in the TUI and in RPC mode (Gentle Shell Desktop).
 */

export const STATUS_KEY = "casey";

export interface UiContext {
  hasUI: boolean;
  ui: {
    setStatus(key: string, text: string | undefined): void;
    notify?(message: string, type?: "info" | "warning" | "error"): void;
  };
}

export function setStatus(ctx: UiContext, text: string | undefined): void {
  if (!ctx.hasUI) return;
  ctx.ui.setStatus(STATUS_KEY, text);
}

export function notify(ctx: UiContext, message: string, type: "info" | "warning" | "error" = "info"): void {
  if (!ctx.hasUI) return;
  ctx.ui.notify?.(message, type);
}
