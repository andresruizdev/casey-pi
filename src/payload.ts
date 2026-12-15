/**
 * casey.event/1 payload construction. Pure: callers pass every value in;
 * only id and ts get defaults.
 */
import { randomUUID } from "node:crypto";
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
    session: { ...input.session, relayId: null },
    state: input.state,
    outcome: input.outcome ?? null,
    prompt: input.prompt
      ? { kind: input.prompt.kind, title: cut(redact(input.prompt.title), PROMPT_TITLE_MAX) }
      : null,
    request: null,
    excerpt: input.excerpt ?? null,
    turns: input.turns ?? 0,
  };
}

const ABSOLUTE_PATH = /(?<![\w.~-])\/(?:[\w.@+-]+\/)+[\w.@+-]*/g;

function hidePathsOutside(text: string, cwd: string): string {
  const root = cwd.endsWith("/") ? cwd : `${cwd}/`;
  return text.replace(ABSOLUTE_PATH, (p) => (p === cwd || p.startsWith(root) ? p : "[path]"));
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
