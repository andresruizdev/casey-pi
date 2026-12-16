/**
 * `gs tail <id> [--json]`: live events of one session until Ctrl+C or the server closes the stream.
 *
 * Strictly passive: tail writes nothing to the server's stdin. `extension_ui_request` dialogs are only
 * reported (`[waiting] <kind>: <title>`), never answered. All printed strings go through `redact`.
 */
import type { GsContext } from "./cli.ts";
import { redact } from "../redact.ts";
import { EXIT, GsError } from "./transport.ts";

const DIALOGS = new Set(["select", "confirm", "input", "editor"]);
const SUMMARY_MAX = 120;

const clean = (text: string, max = SUMMARY_MAX): string => {
  const flat = redact(text).replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

function summarizeArgs(args: unknown): string {
  if (typeof args === "string") return clean(args);
  if (args === null || typeof args !== "object") return "";
  const a = args as Record<string, unknown>;
  for (const key of ["command", "path", "file_path", "pattern", "query", "url"]) {
    if (typeof a[key] === "string") return clean(a[key] as string);
  }
  return clean(JSON.stringify(a));
}

function resultText(result: unknown): string {
  if (typeof result === "string") return clean(result);
  const content = (result as { content?: unknown })?.content;
  if (Array.isArray(content)) {
    return clean(content.map((c) => (typeof c?.text === "string" ? c.text : "")).join(" "));
  }
  return "";
}

export async function runTail(ctx: GsContext, args: string[]): Promise<number> {
  const bad = args.find((a) => a.startsWith("-"));
  if (bad) throw new GsError(EXIT.USAGE, `gs tail: unknown option ${bad}`);
  if (args.length !== 1) throw new GsError(EXIT.USAGE, "usage: gs tail <id> [--json]");
  const session = await ctx.resolve(args[0]!);

  const emit = (record: Record<string, unknown>, line: string): void => {
    ctx.stdout(ctx.json ? `${JSON.stringify(record)}\n` : `${line}\n`);
  };

  // Assistant text is coalesced: complete lines are flushed as they arrive, the rest on any other event.
  let pending = "";
  const flushText = (all: boolean): void => {
    let at: number;
    while ((at = pending.indexOf("\n")) >= 0) {
      const text = redact(pending.slice(0, at));
      pending = pending.slice(at + 1);
      if (text.trim()) emit({ type: "assistant_text", text }, text);
    }
    if (all && pending.trim()) {
      const text = redact(pending);
      emit({ type: "assistant_text", text }, text);
    }
    if (all) pending = "";
  };

  const onEvent = (e: any): void => {
    if (e?.type === "message_update") {
      const u = e.assistantMessageEvent;
      if (u?.type === "text_delta" && typeof u.delta === "string") {
        pending += u.delta;
        flushText(false);
        return;
      }
      if (u?.type === "error") {
        flushText(true);
        const message = clean(String(u.error?.errorMessage ?? u.reason ?? "error"));
        emit({ type: "error", message }, `[error] ${message}`);
      }
      return;
    }
    switch (e?.type) {
      case "tool_execution_start": {
        flushText(true);
        const tool = clean(String(e.toolName ?? "?"), 60);
        const summary = summarizeArgs(e.args);
        emit({ type: "tool_start", tool, summary }, `[tool] ${tool}${summary ? `: ${summary}` : ""}`);
        return;
      }
      case "tool_execution_end": {
        flushText(true);
        const tool = clean(String(e.toolName ?? "?"), 60);
        const ok = !e.isError;
        const summary = resultText(e.result);
        const ms = typeof e.durationMs === "number" ? ` ${Math.round(e.durationMs)}ms` : "";
        emit({ type: "tool_end", tool, ok, summary }, `[tool] ${tool} ${ok ? "ok" : "ERROR"}${ms}${summary ? `: ${summary}` : ""}`);
        return;
      }
      case "agent_end":
      case "agent_settled":
        flushText(true);
        emit({ type: e.type }, `[${e.type}]`);
        return;
      case "extension_ui_request": {
        if (!DIALOGS.has(e.method)) return; // notify/setStatus/...: nothing is waiting
        flushText(true);
        const kind = clean(String(e.method), 20);
        const title = clean(String(e.title ?? ""));
        emit({ type: "waiting", kind, title }, `[waiting] ${kind}: ${title}`);
        return;
      }
      case "extension_error": {
        flushText(true);
        const message = clean(String(e.error ?? "extension error"));
        emit({ type: "error", message }, `[error] ${message}`);
        return;
      }
      default:
    }
  };

  const rpc = ctx.openRpc(session.id);
  const outcome = new Promise<"sigint" | "closed">((resolve) => {
    rpc.on("event", onEvent);
    rpc.on("close", () => resolve("closed"));
    process.once("SIGINT", () => resolve("sigint"));
  });
  const result = await outcome;
  flushText(true);
  if (result === "sigint") {
    await rpc.close(); // ends stdin: the server drops this client
    return EXIT.OK;
  }
  ctx.stderr("gs: server closed the connection\n");
  return EXIT.SERVER;
}
