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

export class SeqStore {
  private readonly dir: string;
  private cache = new Map<string, number>();

  constructor(dir: string) {
    this.dir = dir;
  }

  private file(sessionId: string): string {
    return join(this.dir, `${safeName(sessionId)}.json`);
  }

  private read(sessionId: string): number {
    try {
      const seq = (JSON.parse(readFileSync(this.file(sessionId), "utf8")) as { seq?: unknown }).seq;
      return typeof seq === "number" && Number.isInteger(seq) && seq >= 0 ? seq : 0;
    } catch {
      return 0;
    }
  }

  next(sessionId: string): number {
    const seq = (this.cache.get(sessionId) ?? this.read(sessionId)) + 1;
    this.cache.set(sessionId, seq);
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const tmp = `${this.file(sessionId)}.tmp`;
      writeFileSync(tmp, JSON.stringify({ seq }), { mode: 0o600 });
      renameSync(tmp, this.file(sessionId));
    } catch {
      // Persistence is best effort; the in-memory counter still grows.
    }
    return seq;
  }
}
