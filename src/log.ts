/**
 * Local rotating log (<agentDir>/casey/casey.log). JSON lines, redacted,
 * and it never throws: logging must not break the agent.
 */
import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { redact } from "./redact.ts";

export type LogFields = Record<string, unknown>;

export interface Logger {
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
}

export interface LoggerOptions {
  maxBytes?: number;
  files?: number;
  now?: () => Date;
}

export const LOG_FILE = "casey.log";

const MAX_DEPTH = 8;

/** Redact every string inside a field value; the result is serialized afterwards, never re-redacted. */
function redactValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return redact(value);
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return "[truncated]";
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1));
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = redactValue(v, depth + 1);
  return out;
}

export function createLogger(dir: string, opts: LoggerOptions = {}): Logger {
  const maxBytes = opts.maxBytes ?? 1024 * 1024;
  const files = opts.files ?? 3;
  const now = opts.now ?? (() => new Date());
  const file = join(dir, LOG_FILE);

  function rotate(): void {
    rmSync(`${file}.${files}`, { force: true });
    for (let i = files - 1; i >= 1; i--) {
      try {
        renameSync(`${file}.${i}`, `${file}.${i + 1}`);
      } catch {
        // missing backup: nothing to shift
      }
    }
    renameSync(file, `${file}.1`);
  }

  function write(level: string, msg: string, fields?: LogFields): void {
    try {
      const line = `${JSON.stringify({ ts: now().toISOString(), level, ...(redactValue({ msg, ...fields }) as LogFields) })}\n`;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      let size = 0;
      try {
        size = statSync(file).size;
      } catch {
        size = 0;
      }
      if (size > 0 && size + Buffer.byteLength(line) > maxBytes) rotate();
      appendFileSync(file, line, { mode: 0o600 });
    } catch {
      // Logging is best effort.
    }
  }

  return {
    info: (msg, fields) => write("info", msg, fields),
    warn: (msg, fields) => write("warn", msg, fields),
    error: (msg, fields) => write("error", msg, fields),
  };
}
