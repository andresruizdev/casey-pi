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
      const line = `${redact(JSON.stringify({ ts: now().toISOString(), level, msg, ...fields }))}\n`;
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
