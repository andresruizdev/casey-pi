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
    setWidget?(key: string, content: string[] | undefined, options?: { placement?: "aboveEditor" | "belowEditor" }): void;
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

export const WIDGET_KEY = "casey";

/** Fire-and-forget widget (a chip in Desktop, a block under the editor in the TUI). */
export function setWidget(ctx: UiContext, lines: string[] | undefined): void {
  if (!ctx.hasUI) return;
  ctx.ui.setWidget?.(WIDGET_KEY, lines, { placement: "belowEditor" });
}
