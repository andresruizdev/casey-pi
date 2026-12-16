/**
 * Background delivery: persistent outbox, rate limiting, retries with
 * exponential backoff and a network timeout. `enqueue` never blocks or throws;
 * one sequential worker drains the outbox so events go out in order and once.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CaseyConfig } from "./config.ts";
import type { Logger } from "./log.ts";
import type { CaseyEvent } from "./payload.ts";
import { signedHeaders } from "./sign.ts";

export const OUTBOX_FILE = "outbox.jsonl";
const MINUTE_MS = 60_000;

export function backoffDelay(attempt: number, retry: CaseyConfig["retry"]): number {
  return Math.min(retry.maxMs, retry.baseMs * 2 ** Math.max(0, attempt - 1));
}

/**
 * Sliding one-minute window, per process and per session. Under Gentle Shell every
 * session is its own process, so the process-wide limit is effectively per session.
 */
export class RateLimiter {
  private global: number[] = [];
  private perSession = new Map<string, number[]>();
  private readonly limits: CaseyConfig["rateLimit"];

  constructor(limits: CaseyConfig["rateLimit"]) {
    this.limits = limits;
  }

  /** Returns 0 and records a slot when allowed, otherwise the ms to wait. */
  acquire(session: string, now: number): number {
    const fresh = (list: number[]) => list.filter((t) => now - t < MINUTE_MS);
    this.global = fresh(this.global);
    const mine = fresh(this.perSession.get(session) ?? []);
    this.perSession.set(session, mine);

    let wait = 0;
    if (this.global.length >= this.limits.perMinute) wait = Math.max(wait, this.global[0]! + MINUTE_MS - now);
    if (mine.length >= this.limits.perSessionPerMinute) wait = Math.max(wait, mine[0]! + MINUTE_MS - now);
    if (wait > 0) return wait;

    this.global.push(now);
    mine.push(now);
    return 0;
  }
}

/** Keyed debounce: a new schedule for the same key replaces the pending one. */
export class Debouncer {
  private timers = new Map<string, { timer: NodeJS.Timeout; fn: () => void }>();

  schedule(key: string, ms: number, fn: () => void): void {
    this.cancel(key);
    const timer = setTimeout(() => {
      this.timers.delete(key);
      fn();
    }, ms);
    timer.unref?.();
    this.timers.set(key, { timer, fn });
  }

  cancel(key: string): void {
    const pending = this.timers.get(key);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.timers.delete(key);
  }

  /** Runs every pending callback now (used on shutdown so nothing is lost). */
  flushAll(): void {
    const pending = [...this.timers.values()];
    for (const { timer } of pending) clearTimeout(timer);
    this.timers.clear();
    for (const { fn } of pending) fn();
  }

  get size(): number {
    return this.timers.size;
  }
}

export interface OutboxItem {
  event: CaseyEvent;
  attempts: number;
  nextAt: number;
}

function validItem(value: unknown): value is OutboxItem {
  const item = value as { event?: { id?: unknown; session?: { piId?: unknown } }; attempts?: unknown } | null;
  return (
    typeof item === "object" &&
    item !== null &&
    typeof item.event?.id === "string" &&
    typeof item.event.session?.piId === "string" &&
    typeof item.attempts === "number" &&
    Number.isFinite(item.attempts)
  );
}

/** Small persistent queue (JSON lines, rewritten atomically on every change). */
export class Outbox {
  items: OutboxItem[] = [];
  private readonly file: string;
  private readonly maxItems: number;
  private readonly log: Logger;

  constructor(file: string, maxItems: number, log: Logger) {
    this.file = file;
    this.maxItems = maxItems;
    this.log = log;
    this.load();
  }

  private load(): void {
    let text = "";
    try {
      text = readFileSync(this.file, "utf8");
    } catch {
      return;
    }
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        this.log.warn("outbox line skipped (corrupt)");
        continue;
      }
      if (!validItem(parsed)) {
        this.log.warn("outbox line skipped (invalid item)");
        continue;
      }
      // A new process retries at once: backoff timestamps from a previous run are stale.
      this.items.push({ ...parsed, nextAt: 0 });
    }
    this.items = this.items.slice(-this.maxItems);
  }

  persist(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, this.items.map((i) => `${JSON.stringify(i)}\n`).join(""), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch (err) {
      this.log.error("outbox write failed", { error: (err as Error).message });
    }
  }

  add(event: CaseyEvent, now = Date.now()): void {
    if (this.items.some((i) => i.event.id === event.id)) return;
    this.items.push({ event, attempts: 0, nextAt: now });
    while (this.items.length > this.maxItems) {
      const dropped = this.items.shift();
      this.log.warn("outbox full, dropped oldest event", { id: dropped?.event.id, type: dropped?.event.type });
    }
    this.persist();
  }

  /** Removes unsent `session.waiting` events of a session; returns how many were removed. */
  supersedeWaiting(sessionId: string, keepId: string): number {
    const stale = this.items.filter(
      (i) => i.event.id !== keepId && i.event.type === "session.waiting" && i.event.session.piId === sessionId && i.attempts === 0,
    );
    if (stale.length === 0) return 0;
    this.items = this.items.filter((i) => !stale.includes(i));
    this.persist();
    for (const i of stale) this.log.info("waiting event superseded", { id: i.event.id, seq: i.event.seq });
    return stale.length;
  }

  remove(id: string): void {
    this.items = this.items.filter((i) => i.event.id !== id);
    this.persist();
  }
}

export interface SenderOptions {
  config: CaseyConfig;
  secret: string | null;
  /** Directory for the outbox file (<agentDir>/casey/outbox). */
  dir: string;
  /** Outbox file name; one per session so concurrent session processes never share a file. */
  outboxName?: string;
  log: Logger;
  fetch?: typeof fetch;
  now?: () => number;
  /** Observer of delivery results; called synchronously, errors are swallowed. */
  onOutcome?: (event: CaseyEvent, outcome: DeliveryOutcome) => void;
}

export type DeliveryOutcome = "delivered" | "rejected" | "max-attempts";

export interface Sender {
  enqueue(event: CaseyEvent): void;
  start(): void;
  stop(): void;
  /** Best-effort delivery of due events within `budgetMs`; never rejects. */
  flush(budgetMs: number): Promise<void>;
  readonly pending: number;
}

type AttemptResult = "delivered" | "retry" | "rejected";

function retryable(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

export function createSender(opts: SenderOptions): Sender {
  const { config, secret, log } = opts;
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const outbox = new Outbox(join(opts.dir, opts.outboxName ?? OUTBOX_FILE), config.outbox.maxItems, log);
  const limiter = new RateLimiter(config.rateLimit);

  function report(event: CaseyEvent, outcome: DeliveryOutcome): void {
    try {
      opts.onOutcome?.(event, outcome);
    } catch (err) {
      try {
        log.warn("onOutcome failed", { error: (err as Error).message });
      } catch {
        // logging must never break the loop
      }
    }
  }

  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  /** Controllers of in-flight requests; stop() aborts all of them. */
  const live = new Set<AbortController>();
  let backoffUntil = 0;
  /** Counts stop() calls so a stop during flush() is not undone when flush restores its state. */
  let stopCalls = 0;

  function abortAll(): void {
    for (const c of live) c.abort();
  }

  async function attempt(item: OutboxItem): Promise<AttemptResult> {
    const body = JSON.stringify(item.event);
    if (config.dryRun) {
      log.info("dry-run", { payload: item.event });
      return "delivered";
    }
    if (!config.webhookUrl || !secret) return "retry";
    const controller = new AbortController();
    live.add(controller);
    try {
      const res = await doFetch(config.webhookUrl, {
        method: "POST",
        headers: signedHeaders(secret, item.event.id, body, now()),
        body,
        redirect: "manual",
        signal: AbortSignal.any([AbortSignal.timeout(config.timeoutMs), controller.signal]),
      });
      if (res.status >= 200 && res.status < 300) return "delivered";
      if (retryable(res.status)) {
        log.warn("delivery failed", { id: item.event.id, status: res.status, attempt: item.attempts + 1 });
        return "retry";
      }
      log.error("event rejected", { id: item.event.id, type: item.event.type, status: res.status });
      return "rejected";
    } catch (err) {
      log.warn("delivery failed", { id: item.event.id, error: (err as Error).name, attempt: item.attempts + 1 });
      return "retry";
    } finally {
      live.delete(controller);
    }
  }

  /** Items eligible for sending: the oldest item of each session (per-session FIFO). */
  function heads(): OutboxItem[] {
    const seen = new Set<string>();
    const out: OutboxItem[] = [];
    for (const i of outbox.items) {
      const id = i.event.session.piId;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(i);
    }
    return out;
  }

  function schedule(): void {
    if (stopped || outbox.items.length === 0) return;
    const next = Math.max(backoffUntil, Math.min(...heads().map((i) => i.nextAt)));
    clearTimeout(timer);
    timer = setTimeout(() => void drain(), Math.max(0, next - now()));
    timer.unref?.();
  }

  async function work(): Promise<void> {
    while (!stopped) {
      // One pass: pick the first sendable head, deferring rate-limited first attempts together.
      let item: OutboxItem | undefined;
      let deferred = false;
      for (const head of heads()) {
        if (head.nextAt > now()) continue;
        if (head.attempts === 0) {
          const wait = limiter.acquire(head.event.session.piId, now());
          if (wait > 0) {
            head.nextAt = now() + wait;
            deferred = true;
            continue;
          }
        }
        item = head;
        break;
      }
      if (deferred) outbox.persist();
      if (!item) break;

      const result = await attempt(item);
      if (result === "retry") {
        item.attempts += 1;
        item.nextAt = now() + backoffDelay(item.attempts, config.retry);
        if (item.attempts === config.retry.maxAttempts) {
          log.warn("max attempts reached; event stays in the outbox", { id: item.event.id });
          report(item.event, "max-attempts");
        }
        outbox.persist();
        continue;
      }
      if (result === "delivered" && !config.dryRun) {
        log.info("event delivered", { id: item.event.id, type: item.event.type, seq: item.event.seq });
      }
      outbox.remove(item.event.id);
      report(item.event, result);
    }
  }

  function drain(): Promise<void> {
    if (running) return running;
    running = work()
      .catch((err: unknown) => {
        backoffUntil = now() + Math.max(1, config.retry.baseMs);
        try {
          log.error("sender loop failed", { error: (err as Error).message });
        } catch {
          // logging must never break the loop
        }
      })
      .finally(() => {
        running = undefined;
        schedule();
      });
    return running;
  }

  return {
    enqueue(event) {
      try {
        outbox.add(event, now());
        outbox.supersedeWaiting(event.session.piId, event.id);
        if (!stopped) void drain();
      } catch (err) {
        log.error("enqueue failed", { error: (err as Error).message });
      }
    },
    start() {
      stopped = false;
      void drain();
    },
    stop() {
      stopCalls += 1;
      stopped = true;
      clearTimeout(timer);
      abortAll();
    },
    async flush(budgetMs) {
      const wasStopped = stopped;
      const stopsBefore = stopCalls;
      stopped = false;
      backoffUntil = 0;
      let budget: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          drain(),
          new Promise<void>((resolve) => {
            budget = setTimeout(resolve, budgetMs);
          }),
        ]);
      } catch {
        // never reject
      } finally {
        clearTimeout(budget);
        stopped = wasStopped || stopCalls !== stopsBefore;
        if (stopped) {
          clearTimeout(timer);
          abortAll();
        }
      }
    },
    get pending() {
      return outbox.items.length;
    },
  };
}
