/**
 * RPC client over one `gentle-shell-server rpc <id>` child (pi RPC, JSONL).
 *
 * Read-only by construction: the only way to write to the child is `request()`, which accepts
 * just the allowlisted commands. `extension_ui_response` / `answer` can never be sent.
 */
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { EXIT, GsError } from "./transport.ts";

export const READ_ONLY_COMMANDS: readonly string[] = Object.freeze([
  "get_state",
  "get_messages",
  "get_last_assistant_text",
  "get_entries",
  "get_session_stats",
]);

export const DEFAULT_TIMEOUT_MS = 10_000;

export interface RpcOptions {
  timeoutMs?: number;
}

interface Pending {
  resolve(data: unknown): void;
  reject(error: GsError): void;
  timer: NodeJS.Timeout;
}

/** Emits `event` (non-response records) and `close` (exit code). */
export class RpcClient extends EventEmitter {
  readonly #child: ChildProcess;
  readonly #timeoutMs: number;
  readonly #pending = new Map<string, Pending>();
  readonly #exited: Promise<void>;
  #nextId = 1;
  #stderr = "";
  #dead: GsError | undefined;
  #buffer = "";

  constructor(child: ChildProcess, options: RpcOptions = {}) {
    super();
    this.#child = child;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    child.stdin?.on("error", () => {});
    child.stderr?.setEncoding("utf8").on("data", (d: string) => (this.#stderr += d));
    child.stdout?.setEncoding("utf8").on("data", (d: string) => this.#onData(d));
    this.#exited = new Promise((resolve) => {
      child.on("error", (e) => {
        this.#die(new GsError(EXIT.SERVER, `cannot run server: ${e.message}`));
        resolve();
      });
      child.on("close", (code, signal) => {
        this.#flush();
        const detail = this.#stderr.trim();
        this.#die(new GsError(EXIT.SERVER, `server closed the connection (${signal ?? `exit ${code}`})${detail ? `: ${detail}` : ""}`));
        this.emit("close", code);
        resolve();
      });
    });
  }

  /** Sends one allowlisted command and resolves with the response `data`. */
  request(command: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (!READ_ONLY_COMMANDS.includes(command)) {
      return Promise.reject(new GsError(EXIT.USAGE, `command not allowed (gs is read-only): ${JSON.stringify(command)}`));
    }
    return this.#call(command, params);
  }

  /**
   * The only write path besides `request()`: builds exactly one `prompt` record. Use `sendPrompt`
   * (write.ts). It cannot build any other record type, so `extension_ui_response`/`answer` stay impossible.
   */
  submitPrompt(message: string, streamingBehavior?: "steer" | "followUp"): Promise<unknown> {
    return this.#call("prompt", { message, ...(streamingBehavior ? { streamingBehavior } : {}) });
  }

  #call(command: string, params: Record<string, unknown>): Promise<unknown> {
    if (this.#dead) return Promise.reject(this.#dead);
    const id = `gs-${this.#nextId++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new GsError(EXIT.TIMEOUT, `timeout after ${this.#timeoutMs} ms waiting for ${command}`));
      }, this.#timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#child.stdin?.write(`${JSON.stringify({ ...params, id, type: command })}\n`);
    });
  }

  /** Detaches: ends stdin so the server drops this client, then waits for exit (kills after 1 s). */
  async close(): Promise<void> {
    this.#child.stdin?.end();
    const kill = setTimeout(() => this.#child.kill("SIGTERM"), 1000);
    try {
      await this.#exited;
    } finally {
      clearTimeout(kill);
    }
  }

  #onData(chunk: string): void {
    this.#buffer += chunk;
    let at: number;
    while ((at = this.#buffer.indexOf("\n")) >= 0) {
      const line = this.#buffer.slice(0, at);
      this.#buffer = this.#buffer.slice(at + 1);
      this.#onLine(line);
    }
  }

  #flush(): void {
    if (this.#buffer.trim()) this.#onLine(this.#buffer);
    this.#buffer = "";
  }

  #onLine(line: string): void {
    if (!line.trim()) return;
    let record: any;
    try {
      record = JSON.parse(line);
    } catch {
      return;
    }
    if (record === null || typeof record !== "object") return;
    if (record.type === "response") {
      const pending = typeof record.id === "string" ? this.#pending.get(record.id) : undefined;
      if (!pending) return;
      this.#pending.delete(record.id);
      clearTimeout(pending.timer);
      if (record.success === false) pending.reject(new GsError(EXIT.SERVER, `server rejected ${record.command ?? "request"}: ${record.error ?? "unknown error"}`));
      else pending.resolve(record.data);
      return;
    }
    this.emit("event", record);
  }

  #die(error: GsError): void {
    this.#dead ??= error;
    for (const [id, p] of this.#pending) {
      clearTimeout(p.timer);
      p.reject(error);
      this.#pending.delete(id);
    }
  }
}
