/**
 * casey.event/1 payload construction. Pure: callers pass every value in;
 * only id and ts get defaults.
 */
import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { redact } from "./redact.ts";

export const SCHEMA = "casey.event/1";
export const PROMPT_TITLE_MAX = 200;

export type EventType =
  | "session.settled"
  | "session.waiting"
  | "session.resumed"
  | "session.error"
  | "session.started"
  | "casey.request"
  | "heartbeat";

export type SessionState = "working" | "idle" | "waiting" | "error";
export type Outcome = "completed" | "error" | "aborted";

export interface SessionInfo {
  piId: string;
  file: string | null;
  title: string;
  cwd: string;
}

export interface PromptInfo {
  kind: string;
  title: string;
}

export const REQUEST_TEXT_MAX = 2000;
export const CONTEXT_MESSAGES = 6;
export const CONTEXT_MESSAGE_MAX = 300;

export interface RequestContext {
  cwd: string;
  title: string;
  state: SessionState;
  messages: { role: "user" | "assistant"; text: string }[];
}

export interface CaseyRequest {
  id: string;
  text: string;
  context: RequestContext;
}

export interface CaseyEvent {
  schema: typeof SCHEMA;
  id: string;
  seq: number;
  ts: string;
  host: string;
  type: EventType;
  session: SessionInfo & { relayId: string | null };
  state: SessionState;
  outcome: Outcome | null;
  prompt: PromptInfo | null;
  request: CaseyRequest | null;
  excerpt: string | null;
  turns: number;
}

export interface BuildEventInput {
  id?: string;
  ts?: string;
  seq: number;
  host: string;
  type: EventType;
  session: SessionInfo;
  state: SessionState;
  outcome?: Outcome | null;
  prompt?: PromptInfo | null;
  excerpt?: string | null;
  turns?: number;
  request?: CaseyRequest | null;
}

export interface ExcerptOptions {
  enabled: boolean;
  maxChars: number;
  redact: boolean;
}

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

export function buildEvent(input: BuildEventInput): CaseyEvent {
  return {
    schema: SCHEMA,
    id: input.id ?? randomUUID(),
    seq: input.seq,
    ts: input.ts ?? new Date().toISOString(),
    host: input.host,
    type: input.type,
    session: {
      ...input.session,
      title: hidePathsOutside(redact(input.session.title), input.session.cwd),
      relayId: null,
    },
    state: input.state,
    outcome: input.outcome ?? null,
    prompt: input.prompt
      ? { kind: input.prompt.kind, title: cut(hidePathsOutside(redact(input.prompt.title), input.session.cwd), PROMPT_TITLE_MAX) }
      : null,
    request: input.request ?? null,
    excerpt: input.excerpt ?? null,
    turns: input.turns ?? 0,
  };
}

// One pass, first alternative wins at each position. Every branch starts behind a
// lookbehind so a token is scanned once (linear time):
//  1. URLs (scheme://...) are matched whole; only file:// URLs are treated as paths,
//  2. Windows drive paths, %USERPROFILE%-style and $HOME paths are hidden,
//  3. ~/... and ../... paths are hidden. The branch takes a whole ./ ../ run in one match (no
//     backtracking, so runs of "./" stay linear); hideRelative decides what to hide,
//  4. absolute paths are hidden unless they normalize to something inside cwd. A path with
//     >= 2 segments may continue after single spaces while the next word has a "." or "/"
//     ("/home/bob/my file.txt", "/Users/bob/Library/Application Support/x"); a one-segment
//     path is hidden only for the known system roots.
const CONT = String.raw`(?: (?=[\w@+][\w.@+-]*[.\/])[\w.@+\/-]+)*`;
const WCONT = String.raw`(?: (?=[\w@+][\w.@+-]*[.\\\/])[\w.@+\\\/-]+)*`;
const PATH_OR_URL = new RegExp(
  [
    String.raw`(?<![\w+.-])[A-Za-z][A-Za-z0-9+.-]*:\/\/\S*`,
    String.raw`(?<![\w.~-])[A-Za-z]:[\\\/][\w.@+\\\/-]*${WCONT}`,
    String.raw`(?<![\w%.~-])%(?:USERPROFILE|HOMEPATH|APPDATA|LOCALAPPDATA)%[\\\/][\w.@+\\\/-]*${WCONT}`,
    String.raw`(?<![\w$.~-])\$\{?HOME\}?\/[\w.@+\/-]*${CONT}`,
    String.raw`(?<![\w.~-])(?:~\/|(?:\.{1,2}\/)+)[\w.@+\/-]*`,
    String.raw`(?<![\w.~-])\/(?:[\w.@+-]+\/)+[\w.@+-]*${CONT}`,
    String.raw`(?<![\w.~-])\/(?:etc|opt|root|home|Users|var|srv|mnt|tmp)(?![\w.@+\/-])`,
  ].join("|"),
  "g",
);

// Hide a ./ ../ run from its first "../" segment (and the ./ ../ segments right before it),
// and anything after a doubled slash, which starts an absolute path ("./build//home/x").
// Linear: two searches plus a backwards walk over segments already matched.
function hideRelative(m: string): string {
  const doubled = m.indexOf("//");
  const head = doubled < 0 ? m : m.slice(0, doubled + 1);
  const tail = doubled < 0 ? "" : "[path]";
  let i = head.search(/(?<![^/])\.\.\//);
  if (i < 0) return head + tail;
  m = head;
  for (;;) {
    if (i >= 3 && m.startsWith("../", i - 3) && (i === 3 || m[i - 4] === "/")) i -= 3;
    else if (i >= 2 && m.startsWith("./", i - 2) && (i === 2 || m[i - 3] === "/")) i -= 2;
    else break;
  }
  return m.slice(0, i) + "[path]";
}

const FILE_URL_TRAIL = ")]}>.,;:!?'\"";

// file:// URLs are paths: hidden unless they resolve inside cwd (percent-escapes decoded first).
function hideFileUrl(m: string, base: string, root: string): string {
  let end = m.length;
  while (end > 7 && FILE_URL_TRAIL.includes(m[end - 1] ?? "")) end--;
  const tail = m.slice(end);
  let p = m.slice(7, end);
  if (/^localhost\//i.test(p)) p = p.slice(9);
  if (!p.startsWith("/")) return `[path]${tail}`;
  let n: string;
  try {
    n = posix.normalize(decodeURIComponent(p));
  } catch {
    return `[path]${tail}`;
  }
  return n === base || n.startsWith(root) ? m : `[path]${tail}`;
}

function hidePathsOutside(text: string, cwd: string): string {
  const base = posix.normalize(cwd);
  const root = base.endsWith("/") ? base : `${base}/`;
  const winCwd = cwd.replace(/\\/g, "/");
  const winBase = /^[A-Za-z]:\//.test(winCwd) ? posix.normalize(winCwd).toLowerCase() : null;
  const winRoot = winBase && (winBase.endsWith("/") ? winBase : `${winBase}/`);
  return text.replace(PATH_OR_URL, (m) => {
    if (m.includes("://")) return /^file:/i.test(m) ? hideFileUrl(m, base, root) : m;
    if (m.startsWith("~") || m.startsWith("$") || m.startsWith("%")) return "[path]";
    if (m.startsWith(".")) return hideRelative(m);
    if (m[1] === ":") {
      const n = posix.normalize(m.replace(/\\/g, "/")).toLowerCase();
      return winBase && (n === winBase || n.startsWith(winRoot ?? "")) ? m : "[path]";
    }
    const n = posix.normalize(m);
    return n === base || n.startsWith(root) ? m : "[path]";
  });
}

const EXCERPT_SCAN_BASE = 8192;
const WHITESPACE = /\s/;

/**
 * Short, single-line excerpt. Redaction runs before truncation so a secret
 * cut in half can never slip through.
 */
export function makeExcerpt(text: string | undefined | null, opts: ExcerptOptions, cwd: string): string | null {
  if (!opts.enabled || !text) return null;
  // Redact the raw text first: line-anchored rules (.env) need the original newlines.
  // Bound the work: only the head can reach the excerpt, and agent output is uncapped.
  const trimmed = text.trimStart();
  const limit = EXCERPT_SCAN_BASE + Math.max(0, opts.maxChars) * 20;
  let head = trimmed.slice(0, limit);
  // A cut may split a secret token; drop the trailing partial word so no fragment reaches redaction.
  if (trimmed.length > limit) {
    let i = head.length;
    while (i > 0 && !WHITESPACE.test(head[i - 1] ?? "")) i--;
    head = head.slice(0, i);
  }
  if (!head) return null;
  let out = (opts.redact ? redact(head) : head).replace(/\s+/g, " ").trim();
  if (!out) return null;
  if (opts.redact) out = hidePathsOutside(out, cwd);
  return cut(out, opts.maxChars);
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((p: { type?: unknown; text?: unknown }) => p?.type === "text" && typeof p.text === "string")
    .map((p: { text: string }) => p.text)
    .join(" ");
}

/**
 * Last user/assistant text messages of a session branch, redacted (before cutting) and
 * limited to cwd paths. Thinking, tool calls and tool results are never read.
 */
export function buildContextMessages(entries: unknown, cwd: string): RequestContext["messages"] {
  const out: RequestContext["messages"] = [];
  if (!Array.isArray(entries)) return out;
  const opts: ExcerptOptions = { enabled: true, maxChars: CONTEXT_MESSAGE_MAX, redact: true };
  for (let i = entries.length - 1; i >= 0 && out.length < CONTEXT_MESSAGES; i--) {
    const entry = entries[i] as { type?: unknown; message?: { role?: unknown; content?: unknown } } | null;
    const m = entry?.type === "message" ? entry.message : undefined;
    if (!m || (m.role !== "user" && m.role !== "assistant")) continue;
    const t = makeExcerpt(textOf(m.content), opts, cwd);
    if (t) out.push({ role: m.role, text: t });
  }
  return out.reverse();
}

/** Redacted, single-line request text cut to REQUEST_TEXT_MAX. */
export function requestText(text: string, cwd: string): string {
  return makeExcerpt(text, { enabled: true, maxChars: REQUEST_TEXT_MAX, redact: true }, cwd) ?? "";
}
