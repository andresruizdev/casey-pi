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
  request: null;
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
    request: null,
    excerpt: input.excerpt ?? null,
    turns: input.turns ?? 0,
  };
}

// One pass, first alternative wins at each position. Every branch starts behind a
// lookbehind so a token is scanned once (linear time):
//  1. URLs (scheme://...) are matched whole and left untouched,
//  2. ~/... and ../... paths are hidden. The branch takes a whole ./ ../ run in one match (no
//     backtracking, so runs of "./" stay linear); hideRelative decides what to hide,
//  3. absolute paths are hidden unless they normalize to something inside cwd.
const PATH_OR_URL =
  /(?<![\w+.-])[A-Za-z][A-Za-z0-9+.-]*:\/\/\S*|(?<![\w.~-])(?:~\/|(?:\.{1,2}\/)+)[\w.@+\/-]*|(?<![\w.~-])\/(?:[\w.@+-]+\/)+[\w.@+-]*/g;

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

function hidePathsOutside(text: string, cwd: string): string {
  const base = posix.normalize(cwd);
  const root = base.endsWith("/") ? base : `${base}/`;
  return text.replace(PATH_OR_URL, (m) => {
    if (m.includes("://")) return m;
    if (m.startsWith("~")) return "[path]";
    if (m.startsWith(".")) return hideRelative(m);
    const n = posix.normalize(m);
    return n === base || n.startsWith(root) ? m : "[path]";
  });
}

const EXCERPT_SCAN_BASE = 8192;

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
  if (trimmed.length > limit) head = head.replace(/\S+$/, "");
  if (!head) return null;
  let out = (opts.redact ? redact(head) : head).replace(/\s+/g, " ").trim();
  if (!out) return null;
  if (opts.redact) out = hidePathsOutside(out, cwd);
  return cut(out, opts.maxChars);
}
