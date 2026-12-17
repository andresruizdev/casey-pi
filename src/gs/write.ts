/**
 * Write client of `gs`: separate from the read-only allowlist (rpc.ts `READ_ONLY_COMMANDS` is unchanged).
 * It can only build `prompt` records; `extension_ui_response` / `answer` are structurally impossible.
 */
import type { RpcClient } from "./rpc.ts";

export type StreamingBehavior = "steer" | "followUp";

export const CASEY_PREFIX = "[Casey] ";

/** `[Casey] <text>` or `[Casey] (re: <id>) <text>`; an existing prefix is never doubled. */
export function buildMessage(text: string, re?: string): string {
  let body = text.trim();
  // Only a whole-word prefix is removed: "[Casey]Code" is text, not the prefix.
  if (/^\[Casey\](?:\s|$)/.test(body)) body = body.slice(CASEY_PREFIX.length - 1).trimStart();
  return `${CASEY_PREFIX}${re ? `(re: ${re}) ` : ""}${body}`;
}

export interface PromptResult {
  /** `started | queued | handled` as answered by the server. */
  disposition: string;
}

/** Sends ONE `prompt` record. Rejects with GsError (exit 3) when the server answers `success:false`. */
export async function sendPrompt(rpc: RpcClient, message: string, streamingBehavior?: StreamingBehavior): Promise<PromptResult> {
  const data = (await rpc.submitPrompt(message, streamingBehavior)) as { disposition?: unknown } | null;
  return { disposition: typeof data?.disposition === "string" ? data.disposition : "started" };
}
