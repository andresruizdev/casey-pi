/** `gs read`: formatted chat of a session, or just the last assistant text. */
import { redact } from "../redact.ts";
import type { GsContext } from "./cli.ts";
import { EXIT, GsError } from "./transport.ts";

const DEFAULT_LAST = 20;
const TEXT_LIMIT = 1000;
const SUMMARY_LIMIT = 120;

interface ToolCallView {
  name: string;
  summary: string;
}
interface Turn {
  role: "user" | "assistant" | "toolResult";
  text: string;
  toolCalls?: ToolCallView[];
  toolName?: string;
  isError?: boolean;
}

interface ReadOptions {
  id: string;
  last: number;
  full: boolean;
  lastText: boolean;
}

function parseReadArgs(args: string[]): ReadOptions {
  let id: string | undefined;
  let last = DEFAULT_LAST;
  let full = false;
  let lastText = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--full") full = true;
    else if (arg === "--last-text") lastText = true;
    else if (arg === "--last" || arg.startsWith("--last=")) {
      const raw = arg === "--last" ? args[++i] : arg.slice("--last=".length);
      if (raw === undefined || !/^[1-9][0-9]*$/.test(raw)) throw new GsError(EXIT.USAGE, "--last needs a positive integer");
      last = Number(raw);
    } else if (arg.startsWith("-")) throw new GsError(EXIT.USAGE, `unknown option for read: ${arg}`);
    else if (id === undefined) id = arg;
    else throw new GsError(EXIT.USAGE, `read takes one <id>, got extra: ${arg}`);
  }
  if (id === undefined) throw new GsError(EXIT.USAGE, "read needs <id> (gs read <id> [--last N] [--full] [--last-text])");
  return { id, last, full, lastText };
}

const oneLine = (text: string): string => text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/ {2,}/g, " ").trim();
const clip = (text: string, limit: number): string => (text.length > limit ? `${text.slice(0, limit)}…` : text);

/** Text parts of a message content (string or part array); thinking, images and tool calls are skipped. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((p) => p && typeof p === "object" && p.type === "text" && typeof p.text === "string")
    .map((p) => p.text as string)
    .join("\n");
}

function argsSummary(args: unknown): string {
  if (args === undefined || args === null) return "";
  if (typeof args !== "object") return String(args);
  return Object.entries(args as Record<string, unknown>)
    .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(" ");
}

/**
 * Turns carry already-redacted text: every clip happens later, and clipping
 * raw text could cut a secret into a fragment no redaction rule recognizes.
 */
function toTurns(messages: unknown[], full: boolean): Turn[] {
  const turns: Turn[] = [];
  for (const m of messages as any[]) {
    if (!m || typeof m !== "object") continue;
    if (m.role === "user") turns.push({ role: "user", text: redact(textOf(m.content)) });
    else if (m.role === "assistant") {
      const parts: any[] = Array.isArray(m.content) ? m.content : [];
      const toolCalls = parts
        .filter((p) => p && p.type === "toolCall")
        .map((p) => {
          const summary = redact(argsSummary(p.arguments));
          return { name: String(p.name ?? "?"), summary: full ? summary : clip(oneLine(summary), SUMMARY_LIMIT) };
        });
      turns.push({ role: "assistant", text: redact(textOf(parts)), ...(toolCalls.length ? { toolCalls } : {}) });
    } else if (m.role === "toolResult") {
      turns.push({ role: "toolResult", toolName: String(m.toolName ?? "?"), isError: m.isError === true, text: redact(textOf(m.content)) });
    }
  }
  return turns;
}

function render(turns: Turn[], full: boolean): string {
  const lines: string[] = [];
  for (const t of turns) {
    if (t.role === "toolResult") {
      const body = full ? t.text : clip(oneLine(t.text), SUMMARY_LIMIT);
      lines.push(`  ← ${t.toolName} ${t.isError ? "error" : "ok"}: ${body}`);
      continue;
    }
    const body = full ? t.text : clip(t.text.trim(), TEXT_LIMIT);
    if (t.role === "user" || body) lines.push(`${t.role}: ${body}`);
    for (const c of t.toolCalls ?? []) lines.push(`  → ${c.name} ${c.summary}`.trimEnd());
  }
  return lines.length ? `${lines.join("\n")}\n` : "";
}

/** Redacts every string of a JSON-able value. */
function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redact(value) as T;
  if (Array.isArray(value)) return value.map(redactDeep) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v)])) as T;
  return value;
}

export async function runRead(ctx: GsContext, args: string[]): Promise<number> {
  const opts = parseReadArgs(args);
  const session = await ctx.resolve(opts.id);
  const rpc = ctx.openRpc(session.id);
  try {
    if (opts.lastText) {
      const data = (await rpc.request("get_last_assistant_text")) as { text?: unknown } | null;
      const text = typeof data?.text === "string" ? redact(data.text) : "";
      ctx.stdout(ctx.json ? `${JSON.stringify({ id: session.id, text }, null, 2)}\n` : text ? `${text}\n` : "");
      return EXIT.OK;
    }
    const data = (await rpc.request("get_messages")) as { messages?: unknown } | null;
    const messages = Array.isArray(data?.messages) ? data.messages : [];
    const all = toTurns(messages, opts.full);
    const turns = opts.full ? all : all.slice(-opts.last);
    if (ctx.json) {
      ctx.stdout(`${JSON.stringify(redactDeep({ id: session.id, messages: turns }), null, 2)}\n`);
    } else {
      ctx.stdout(redact(render(turns, opts.full)));
    }
    return EXIT.OK;
  } finally {
    await rpc.close();
  }
}
