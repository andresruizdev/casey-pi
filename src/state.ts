/**
 * Per-session sequence numbers, persisted so `seq` keeps growing across
 * restarts and resumes. One small file per session: concurrent session
 * processes never write the same file.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function safeName(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128) || "unknown";
}

export type RequestStatus = "sent" | "replied" | "failed";
export type LastStatus = "queued" | "delivered" | "failed";

export interface RequestRecord {
  id: string;
  text: string;
  at: string;
  status: RequestStatus;
}

export interface LastEvent {
  type: string;
  seq: number;
  at: string;
  status: LastStatus;
}

interface SessionState {
  seq: number;
  turns: number;
  pending: string[];
  requests: RequestRecord[];
  last: LastEvent | null;
}

export const PENDING_MAX = 20;
export const REQUESTS_MAX = 10;
export const REQUEST_TEXT_SHOWN = 80;

/** Accepted on disk; state files written by the Spanish version use the legacy names. */
const REQUEST_STATUSES: Record<string, RequestStatus> = {
  sent: "sent", replied: "replied", failed: "failed",
  enviado: "sent", respondido: "replied", fallido: "failed",
};
const LAST_STATUSES: Record<string, LastStatus> = {
  queued: "queued", delivered: "delivered", failed: "failed",
  "en cola": "queued", entregado: "delivered", fallido: "failed",
};

function str(value: unknown): value is string {
  return typeof value === "string";
}

function readRequests(value: unknown): RequestRecord[] {
  if (!Array.isArray(value)) return [];
  const out: RequestRecord[] = [];
  for (const r of value as Partial<RequestRecord>[]) {
    if (r && str(r.id) && str(r.text) && str(r.at) && str(r.status) && Object.hasOwn(REQUEST_STATUSES, r.status)) {
      out.push({ id: r.id, text: r.text.slice(0, REQUEST_TEXT_SHOWN), at: r.at, status: REQUEST_STATUSES[r.status]! });
    }
  }
  return out.slice(-REQUESTS_MAX);
}

function readLast(value: unknown): LastEvent | null {
  const l = value as Partial<LastEvent> | null;
  if (l && str(l.type) && typeof l.seq === "number" && str(l.at) && str(l.status) && Object.hasOwn(LAST_STATUSES, l.status)) {
    return { type: l.type, seq: l.seq, at: l.at, status: LAST_STATUSES[l.status]! };
  }
  return null;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

/** Shortest id prefix that can name a request in a reply (the short id shown by `/casey list`). */
export const REPLY_PREFIX_MIN = 8;

export class SeqStore {
  private readonly dir: string;
  private cache = new Map<string, SessionState>();

  constructor(dir: string) {
    this.dir = dir;
  }

  private file(sessionId: string): string {
    return join(this.dir, `${safeName(sessionId)}.json`);
  }

  /** Reads `{seq, turns}`; files written before `turns` existed (`{seq}`) load with turns 0. */
  private state(sessionId: string): SessionState {
    let state = this.cache.get(sessionId);
    if (!state) {
      try {
        const raw = JSON.parse(readFileSync(this.file(sessionId), "utf8")) as {
          seq?: unknown;
          turns?: unknown;
          pending?: unknown;
          requests?: unknown;
          last?: unknown;
        };
        const pending = Array.isArray(raw?.pending)
          ? raw.pending.filter((x): x is string => typeof x === "string").slice(-PENDING_MAX)
          : [];
        state = { seq: count(raw?.seq), turns: count(raw?.turns), pending, requests: readRequests(raw?.requests), last: readLast(raw?.last) };
      } catch {
        state = { seq: 0, turns: 0, pending: [], requests: [], last: null };
      }
      this.cache.set(sessionId, state);
    }
    return state;
  }

  private save(sessionId: string, state: SessionState): void {
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const tmp = `${this.file(sessionId)}.tmp`;
      writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
      renameSync(tmp, this.file(sessionId));
    } catch {
      // Persistence is best effort; the in-memory counters still grow.
    }
  }

  next(sessionId: string): number {
    const state = this.state(sessionId);
    state.seq += 1;
    this.save(sessionId, state);
    return state.seq;
  }

  turns(sessionId: string): number {
    return this.state(sessionId).turns;
  }

  /** Counts one more agent run in the session and returns the new total. */
  addTurn(sessionId: string): number {
    const state = this.state(sessionId);
    state.turns += 1;
    this.save(sessionId, state);
    return state.turns;
  }

  /** Remembers an unanswered request (last PENDING_MAX kept) and returns how many are pending. */
  addPending(sessionId: string, requestId: string): number {
    const state = this.state(sessionId);
    state.pending = [...state.pending, requestId].slice(-PENDING_MAX);
    this.save(sessionId, state);
    return state.pending.length;
  }

  pendingCount(sessionId: string): number {
    return this.state(sessionId).pending.length;
  }

  clearPending(sessionId: string): void {
    const state = this.state(sessionId);
    if (state.pending.length === 0) return;
    state.pending = [];
    this.save(sessionId, state);
  }

  /** Recent requests (last REQUESTS_MAX), oldest first. */
  requests(sessionId: string): RequestRecord[] {
    return this.state(sessionId).requests.map((r) => ({ ...r }));
  }

  pendingIds(sessionId: string): string[] {
    return [...this.state(sessionId).pending];
  }

  addRequest(sessionId: string, record: RequestRecord): void {
    const state = this.state(sessionId);
    state.requests = [...state.requests, { ...record, text: record.text.slice(0, REQUEST_TEXT_SHOWN) }].slice(-REQUESTS_MAX);
    this.save(sessionId, state);
  }

  /** Returns false when the request is unknown (e.g. already rotated out). */
  setRequestStatus(sessionId: string, requestId: string, status: RequestStatus): boolean {
    const state = this.state(sessionId);
    const r = state.requests.find((x) => x.id === requestId);
    if (!r) return false;
    r.status = status;
    this.save(sessionId, state);
    return true;
  }

  /** A reply arrived: every pending request becomes `replied` and the pending list is emptied. */
  respondPending(sessionId: string): void {
    const state = this.state(sessionId);
    for (const r of state.requests) if (state.pending.includes(r.id)) r.status = "replied";
    state.pending = [];
    this.save(sessionId, state);
  }

  /**
   * A reply names one request (`(re: <id>)`): the pending request whose id equals `ref` or is the
   * only one starting with it (prefixes need at least REPLY_PREFIX_MIN characters) becomes `replied`.
   * Unknown, too short or ambiguous references change nothing.
   */
  respondRequest(sessionId: string, ref: string): "replied" | "not-found" | "ambiguous" {
    const state = this.state(sessionId);
    const exact = state.pending.find((id) => id === ref);
    const matches = exact ? [exact] : state.pending.filter((id) => ref.length >= REPLY_PREFIX_MIN && id.startsWith(ref));
    if (matches.length === 0) return "not-found";
    if (matches.length > 1) return "ambiguous";
    const id = matches[0]!;
    state.pending = state.pending.filter((p) => p !== id);
    const r = state.requests.find((x) => x.id === id);
    if (r) r.status = "replied";
    this.save(sessionId, state);
    return "replied";
  }

  lastEvent(sessionId: string): LastEvent | null {
    const l = this.state(sessionId).last;
    return l ? { ...l } : null;
  }

  setLastEvent(sessionId: string, last: LastEvent): void {
    const state = this.state(sessionId);
    state.last = last;
    this.save(sessionId, state);
  }

  /** Updates the delivery status of the last event only when `seq` still matches it. */
  setLastStatus(sessionId: string, seq: number, status: LastStatus): void {
    const state = this.state(sessionId);
    if (!state.last || state.last.seq !== seq) return;
    state.last.status = status;
    this.save(sessionId, state);
  }
}
