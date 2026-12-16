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

interface SessionState {
  seq: number;
  turns: number;
  pending: string[];
}

export const PENDING_MAX = 20;

function count(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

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
        const raw = JSON.parse(readFileSync(this.file(sessionId), "utf8")) as { seq?: unknown; turns?: unknown; pending?: unknown };
        const pending = Array.isArray(raw?.pending)
          ? raw.pending.filter((x): x is string => typeof x === "string").slice(-PENDING_MAX)
          : [];
        state = { seq: count(raw?.seq), turns: count(raw?.turns), pending };
      } catch {
        state = { seq: 0, turns: 0, pending: [] };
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
}
