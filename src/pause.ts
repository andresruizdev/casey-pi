/**
 * Machine-wide silence mode: the file `<agentDir>/casey/paused` exists while
 * Casey must not send automatic events. Every session process checks it with a
 * single `stat`; no function here ever throws.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const PAUSE_FILE = "paused";

export function pauseFile(baseDir: string): string {
  return join(baseDir, PAUSE_FILE);
}

export function isPaused(baseDir: string): boolean {
  try {
    return existsSync(pauseFile(baseDir));
  } catch {
    return false;
  }
}

export interface PauseInfo {
  since: string | null;
  sessionId: string | null;
}

/** Reads the file written by `setPaused`; null when not paused, nulls for unreadable content. */
export function pauseInfo(baseDir: string): PauseInfo | null {
  if (!isPaused(baseDir)) return null;
  try {
    const m = /^(\d{4}-\d\d-\d\dT[\d:.]+Z) (\S+)/.exec(readFileSync(pauseFile(baseDir), "utf8"));
    return m ? { since: m[1]!, sessionId: m[2]! } : { since: null, sessionId: null };
  } catch {
    return { since: null, sessionId: null };
  }
}

/** Writes the file atomically. Returns false when it already existed (content untouched). */
export function setPaused(baseDir: string, sessionId: string, at: Date = new Date()): boolean {
  if (isPaused(baseDir)) return false;
  try {
    mkdirSync(baseDir, { recursive: true, mode: 0o700 });
    const tmp = `${pauseFile(baseDir)}.${process.pid}.tmp`;
    writeFileSync(tmp, `${at.toISOString()} ${sessionId.replace(/\s+/g, "_")}\n`, { mode: 0o600 });
    renameSync(tmp, pauseFile(baseDir));
    return true;
  } catch {
    return false;
  }
}

/** Removes the file. Returns false when there was nothing to remove. */
export function resume(baseDir: string): boolean {
  if (!isPaused(baseDir)) return false;
  try {
    unlinkSync(pauseFile(baseDir));
    return true;
  } catch {
    return false;
  }
}
