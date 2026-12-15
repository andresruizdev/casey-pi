/**
 * Best-effort cleanup of per-session files (S11). Runs on session_start and
 * never throws: it removes only
 *  - empty outbox files of other sessions untouched for an hour (a live session
 *    persists often, so a recent mtime means it may write again), and
 *  - state files untouched for 30 days whose outbox is empty or missing.
 * A non-empty outbox is never deleted. At most `maxFiles` entries are
 * examined per directory so a huge directory cannot delay the session.
 */
import { closeSync, openSync, opendirSync, readSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { safeName } from "./state.ts";

export const STATE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_SCANNED_FILES = 1000;
export const OUTBOX_MIN_IDLE_MS = 60 * 60 * 1000;
const OUTBOX_SUFFIX = ".jsonl";
const STATE_SUFFIX = ".json";

export interface RetentionOptions {
  baseDir: string;
  currentSessionId: string;
  now?: () => number;
  maxFiles?: number;
}

/** Regular file names of a directory with the given suffix, at most `limit` entries examined. */
function list(dir: string, suffix: string, limit: number): string[] {
  const out: string[] = [];
  let handle;
  try {
    handle = opendirSync(dir);
    for (let i = 0; i < limit; i++) {
      const entry = handle.readSync();
      if (!entry) break;
      if (entry.isFile() && entry.name.endsWith(suffix)) out.push(entry.name);
    }
  } catch {
    // missing or unreadable directory: nothing to clean
  } finally {
    try {
      handle?.closeSync();
    } catch {
      // ignore
    }
  }
  return out;
}

/** true = only whitespace, false = has content, undefined = missing or unreadable. */
function outboxIsEmpty(file: string): boolean | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.alloc(4096);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) return true;
      if (buf.subarray(0, n).toString("utf8").trim() !== "") return false;
    }
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? undefined : false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function remove(file: string): boolean {
  try {
    unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

export function sweepRetention(opts: RetentionOptions): { removed: number } {
  let removed = 0;
  try {
    const now = (opts.now ?? Date.now)();
    const limit = opts.maxFiles ?? MAX_SCANNED_FILES;
    const keep = safeName(opts.currentSessionId);
    const outboxDir = join(opts.baseDir, "outbox");
    const stateDir = join(opts.baseDir, "state");

    for (const name of list(outboxDir, OUTBOX_SUFFIX, limit)) {
      if (name === `${keep}${OUTBOX_SUFFIX}`) continue;
      const file = join(outboxDir, name);
      try {
        if (now - statSync(file).mtimeMs < OUTBOX_MIN_IDLE_MS) continue;
      } catch {
        continue;
      }
      if (outboxIsEmpty(file) === true && remove(file)) removed += 1;
    }

    for (const name of list(stateDir, STATE_SUFFIX, limit)) {
      const id = name.slice(0, -STATE_SUFFIX.length);
      if (id === keep) continue;
      const file = join(stateDir, name);
      try {
        if (now - statSync(file).mtimeMs < STATE_MAX_AGE_MS) continue;
      } catch {
        continue;
      }
      const empty = outboxIsEmpty(join(outboxDir, `${id}${OUTBOX_SUFFIX}`));
      if (empty !== false && remove(file)) removed += 1;
    }
  } catch {
    // best effort
  }
  return { removed };
}
