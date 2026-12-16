import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, type CaseyConfig } from "../src/config.ts";
import { buildEvent, type CaseyEvent } from "../src/payload.ts";
import { verify } from "../src/sign.ts";
import { backoffDelay, Debouncer, Outbox, RateLimiter, createSender } from "../src/sender.ts";
import type { Logger } from "../src/log.ts";

const SECRET = "test-secret";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function config(over: Partial<CaseyConfig> = {}): CaseyConfig {
  return {
    ...DEFAULTS,
    webhookUrl: "https://hooks.example.test/casey",
    retry: { maxAttempts: 5, baseMs: 5, maxMs: 20 },
    ...over,
  };
}

function event(seq: number, piId = "s1"): CaseyEvent {
  return buildEvent({
    seq,
    host: "h",
    type: "session.settled",
    session: { piId, file: null, title: "t", cwd: "/w" },
    state: "idle",
    outcome: "completed",
  });
}

interface Call {
  url: string;
  init: RequestInit;
}

function memoryLog(): Logger & { lines: { level: string; msg: string; fields?: object }[] } {
  const lines: { level: string; msg: string; fields?: object }[] = [];
  const at = (level: string) => (msg: string, fields?: object) => void lines.push({ level, msg, fields });
  return { lines, info: at("info"), warn: at("warn"), error: at("error") };
}

function fakeFetch(statuses: (number | "throw" | "hang")[]) {
  const calls: Call[] = [];
  const fn = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(url), init: init ?? {} });
    const s = statuses.length > 1 ? statuses.shift()! : statuses[0]!;
    if (s === "throw") throw new TypeError("fetch failed");
    if (s === "hang") {
      return new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    }
    return new Response(null, { status: s });
  };
  return { fn: fn as typeof fetch, calls };
}

async function until(cond: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timeout waiting for condition");
    await sleep(5);
  }
}

const made: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), "casey-sender-"));
  made.push(dir);
  return dir;
};
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

// --- pure helpers -----------------------------------------------------------

test("backoffDelay doubles from baseMs and caps at maxMs", () => {
  const retry = { maxAttempts: 5, baseMs: 1000, maxMs: 60000 };
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map((a) => backoffDelay(a, retry)), [
    1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000,
  ]);
});

test("RateLimiter enforces global and per-session limits over a sliding minute", () => {
  const rl = new RateLimiter({ perMinute: 3, perSessionPerMinute: 2 });
  assert.equal(rl.acquire("a", 0), 0);
  assert.equal(rl.acquire("a", 1000), 0);
  assert.equal(rl.acquire("a", 2000), 58000, "per-session limit waits until the oldest slot frees");
  assert.equal(rl.acquire("b", 2000), 0);
  assert.equal(rl.acquire("c", 3000), 57000, "global limit waits too");
  assert.equal(rl.acquire("c", 60_001), 0);
});

test("Debouncer keeps only the latest callback per key and supports cancel/flush", async () => {
  const d = new Debouncer();
  const fired: string[] = [];
  d.schedule("s1", 30, () => fired.push("first"));
  d.schedule("s1", 30, () => fired.push("second"));
  d.schedule("s2", 30, () => fired.push("other"));
  d.cancel("s2");
  await sleep(60);
  assert.deepEqual(fired, ["second"]);
  d.schedule("s3", 10_000, () => fired.push("flushed"));
  d.flushAll();
  assert.deepEqual(fired, ["second", "flushed"]);
  assert.equal(d.size, 0);
});

test("Outbox persists, dedupes by id, and drops the oldest past maxItems", () => {
  const d = tmp();
  const log = memoryLog();
  const box = new Outbox(join(d, "outbox.jsonl"), 2, log);
  const [a, b, c] = [event(1), event(2), event(3)];
  box.add(a);
  box.add(a);
  box.add(b);
  box.add(c);
  assert.deepEqual(box.items.map((i) => i.event.seq), [2, 3]);
  assert.ok(log.lines.some((l) => l.msg === "outbox full, dropped oldest event"));
  const reloaded = new Outbox(join(d, "outbox.jsonl"), 2, log);
  assert.deepEqual(reloaded.items.map((i) => i.event.id), [b.id, c.id]);
});

test("Outbox makes reloaded events due immediately (stale backoff from a previous process)", () => {
  const d = tmp();
  const file = join(d, "outbox.jsonl");
  writeFileSync(file, JSON.stringify({ event: event(4), attempts: 3, nextAt: Date.now() + 3_600_000 }) + "\n");
  const box = new Outbox(file, 10, memoryLog());
  assert.equal(box.items[0]!.nextAt, 0);
  assert.equal(box.items[0]!.attempts, 3);
});

test("Outbox survives a corrupt file", () => {
  const d = tmp();
  const file = join(d, "outbox.jsonl");
  writeFileSync(file, "{bad\n" + JSON.stringify({ event: event(9), attempts: 0, nextAt: 0 }) + "\n");
  const box = new Outbox(file, 10, memoryLog());
  assert.deepEqual(box.items.map((i) => i.event.seq), [9]);
});

// --- delivery ---------------------------------------------------------------

test("delivers one signed POST the receiver can verify", async () => {
  const f = fakeFetch([200]);
  const sender = createSender({ config: config(), secret: SECRET, dir: tmp(), log: memoryLog(), fetch: f.fn });
  const e = event(1);
  sender.enqueue(e);
  await until(() => sender.pending === 0);
  assert.equal(f.calls.length, 1);
  const { url, init } = f.calls[0]!;
  assert.equal(url, "https://hooks.example.test/casey");
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "manual");
  const headers = init.headers as Record<string, string>;
  assert.equal(headers["X-Casey-Event-Id"], e.id);
  assert.deepEqual(verify(SECRET, headers, String(init.body)), { ok: true });
  assert.deepEqual(JSON.parse(String(init.body)), e);
  sender.stop();
});

test("enqueue returns immediately even when the webhook hangs", async () => {
  const f = fakeFetch(["hang"]);
  const sender = createSender({ config: config({ timeoutMs: 50 }), secret: SECRET, dir: tmp(), log: memoryLog(), fetch: f.fn });
  const start = performance.now();
  sender.enqueue(event(1));
  assert.ok(performance.now() - start < 20);
  sender.stop();
});

test("retries with backoff while the webhook is down and delivers exactly once", async () => {
  const f = fakeFetch(["throw", 500, 503, 200]);
  const log = memoryLog();
  const sender = createSender({ config: config(), secret: SECRET, dir: tmp(), log, fetch: f.fn });
  const e = event(1);
  sender.enqueue(e);
  await until(() => sender.pending === 0);
  assert.equal(f.calls.length, 4);
  const ids = f.calls.map((c) => (c.init.headers as Record<string, string>)["X-Casey-Event-Id"]);
  assert.deepEqual(new Set(ids), new Set([e.id]), "same event id on every attempt");
  await sleep(50);
  assert.equal(f.calls.length, 4, "no duplicate after success");
  assert.ok(log.lines.some((l) => l.msg === "event delivered"));
  sender.stop();
});

test("a timed out request counts as a failed attempt", async () => {
  const f = fakeFetch(["hang", 200]);
  const sender = createSender({ config: config({ timeoutMs: 30 }), secret: SECRET, dir: tmp(), log: memoryLog(), fetch: f.fn });
  sender.enqueue(event(1));
  await until(() => sender.pending === 0);
  assert.equal(f.calls.length, 2);
  sender.stop();
});

test("events are kept after maxAttempts instead of being lost", async () => {
  const f = fakeFetch([500]);
  const sender = createSender({
    config: config({ retry: { maxAttempts: 2, baseMs: 5, maxMs: 10 } }),
    secret: SECRET,
    dir: tmp(),
    log: memoryLog(),
    fetch: f.fn,
  });
  sender.enqueue(event(1));
  await until(() => f.calls.length >= 4);
  assert.equal(sender.pending, 1);
  sender.stop();
});

test("non-retryable 4xx and redirects are dropped with a log line", async () => {
  for (const status of [400, 401, 302]) {
    const f = fakeFetch([status]);
    const log = memoryLog();
    const sender = createSender({ config: config(), secret: SECRET, dir: tmp(), log, fetch: f.fn });
    sender.enqueue(event(1));
    await until(() => sender.pending === 0);
    await sleep(30);
    assert.equal(f.calls.length, 1, `status ${status} is not retried`);
    assert.ok(log.lines.some((l) => l.level === "error" && l.msg === "event rejected"));
    sender.stop();
  }
});

test("429 and 408 are retried", async () => {
  const f = fakeFetch([429, 408, 200]);
  const sender = createSender({ config: config(), secret: SECRET, dir: tmp(), log: memoryLog(), fetch: f.fn });
  sender.enqueue(event(1));
  await until(() => sender.pending === 0);
  assert.equal(f.calls.length, 3);
  sender.stop();
});

test("pending events survive a restart through the outbox", async () => {
  const d = tmp();
  const down = fakeFetch([500]);
  const first = createSender({ config: config(), secret: SECRET, dir: d, log: memoryLog(), fetch: down.fn });
  const e = event(1);
  first.enqueue(e);
  await until(() => down.calls.length >= 1);
  first.stop();
  assert.ok(existsSync(join(d, "outbox.jsonl")));

  const up = fakeFetch([200]);
  const second = createSender({ config: config(), secret: SECRET, dir: d, log: memoryLog(), fetch: up.fn });
  second.start();
  await until(() => second.pending === 0);
  assert.equal(up.calls.length, 1);
  assert.equal((up.calls[0]!.init.headers as Record<string, string>)["X-Casey-Event-Id"], e.id);
  assert.equal(readFileSync(join(d, "outbox.jsonl"), "utf8").trim(), "");
  second.stop();
});

test("rate-limited events wait in the queue instead of being dropped", async () => {
  const f = fakeFetch([200]);
  let now = 0;
  const sender = createSender({
    config: config({ rateLimit: { perMinute: 1, perSessionPerMinute: 1 } }),
    secret: SECRET,
    dir: tmp(),
    log: memoryLog(),
    fetch: f.fn,
    now: () => now,
  });
  sender.enqueue(event(1));
  sender.enqueue(event(2));
  await until(() => f.calls.length === 1);
  await sleep(30);
  assert.equal(f.calls.length, 1);
  assert.equal(sender.pending, 1);
  sender.stop();
});

test("dryRun logs the payload and never calls fetch", async () => {
  const f = fakeFetch([200]);
  const log = memoryLog();
  const sender = createSender({ config: config({ dryRun: true }), secret: null, dir: tmp(), log, fetch: f.fn });
  const e = event(1);
  sender.enqueue(e);
  await until(() => sender.pending === 0);
  assert.equal(f.calls.length, 0);
  const line = log.lines.find((l) => l.msg === "dry-run");
  assert.deepEqual((line?.fields as { payload: CaseyEvent }).payload, e);
  sender.stop();
});

test("flush tries due events within the time budget and never rejects", async () => {
  const f = fakeFetch(["hang"]);
  const sender = createSender({ config: config({ timeoutMs: 5000 }), secret: SECRET, dir: tmp(), log: memoryLog(), fetch: f.fn });
  sender.stop();
  sender.enqueue(event(1));
  const start = performance.now();
  await sender.flush(100);
  assert.ok(performance.now() - start < 400);
  assert.equal(sender.pending, 1, "unsent event stays in the outbox");
});

// --- robustness batch (S16-S19) ----------------------------------------------

const idOf = (c: Call) => (c.init.headers as Record<string, string>)["X-Casey-Event-Id"];

test("S16: a later event of a session is never sent while an earlier one waits for a retry", async () => {
  const f = fakeFetch([500, 200]);
  const sender = createSender({
    config: config({ retry: { maxAttempts: 5, baseMs: 40, maxMs: 40 } }),
    secret: SECRET,
    dir: tmp(),
    log: memoryLog(),
    fetch: f.fn,
  });
  const [a, b] = [event(1), event(2)];
  sender.enqueue(a);
  await until(() => f.calls.length >= 1);
  sender.enqueue(b);
  await until(() => sender.pending === 0);
  assert.deepEqual(f.calls.map(idOf), [a.id, a.id, b.id]);
  sender.stop();
});

test("S17: Outbox.load skips and logs lines that are not valid items", () => {
  const d = tmp();
  const file = join(d, "outbox.jsonl");
  const ok = { event: event(1), attempts: 2 };
  const noId = { event: { ...event(2), id: undefined }, attempts: 0, nextAt: 0 };
  const noPi = { event: { ...event(3), session: {} }, attempts: 0, nextAt: 0 };
  const badAttempts = { event: event(4), attempts: "x", nextAt: 0 };
  const nanAttempts = { event: event(5), attempts: null, nextAt: 0 };
  writeFileSync(file, [ok, noId, noPi, badAttempts, nanAttempts, null, 7].map((x) => JSON.stringify(x)).join("\n") + "\n");
  const log = memoryLog();
  const box = new Outbox(file, 10, log);
  assert.deepEqual(box.items.map((i) => i.event.seq), [1]);
  assert.equal(box.items[0]!.nextAt, 0);
  assert.equal(log.lines.filter((l) => l.msg.startsWith("outbox line skipped")).length, 6);
});

test("S17: an unexpected error in the worker loop backs off instead of spinning", async () => {
  const f = fakeFetch([500]);
  const log = memoryLog();
  const warn = log.warn;
  log.warn = (msg, fields) => {
    if (msg === "delivery failed") throw new Error("log exploded");
    warn(msg, fields);
  };
  const sender = createSender({
    config: config({
      retry: { maxAttempts: 5, baseMs: 100, maxMs: 100 },
      rateLimit: { perMinute: 100000, perSessionPerMinute: 100000 },
    }),
    secret: SECRET,
    dir: tmp(),
    log,
    fetch: f.fn,
  });
  sender.enqueue(event(1));
  await sleep(250);
  assert.ok(f.calls.length >= 1 && f.calls.length <= 4, `calls: ${f.calls.length}`);
  assert.ok(log.lines.some((l) => l.msg === "sender loop failed"));
  sender.stop();
});

test("S18: retries do not consume rate-limit slots", async () => {
  const f = fakeFetch([500, 500, 200]);
  const sender = createSender({
    config: config({ rateLimit: { perMinute: 1, perSessionPerMinute: 1 } }),
    secret: SECRET,
    dir: tmp(),
    log: memoryLog(),
    fetch: f.fn,
  });
  sender.enqueue(event(1));
  await until(() => sender.pending === 0);
  assert.equal(f.calls.length, 3);
  sender.stop();
});

test("S18: a newer event supersedes unsent session.waiting events of the same session", () => {
  const log = memoryLog();
  const sender = createSender({ config: config(), secret: SECRET, dir: tmp(), log, fetch: fakeFetch([200]).fn });
  sender.stop();
  const waiting = (seq: number, piId: string) =>
    buildEvent({
      seq,
      host: "h",
      type: "session.waiting",
      session: { piId, file: null, title: "t", cwd: "/w" },
      state: "waiting",
      prompt: { kind: "confirm", title: "ok?" },
    });
  sender.enqueue(waiting(1, "s1"));
  sender.enqueue(waiting(2, "other"));
  assert.equal(sender.pending, 2);
  sender.enqueue(event(3, "s1"));
  assert.equal(sender.pending, 2, "s1 waiting removed, other kept");
  assert.ok(log.lines.some((l) => l.msg === "waiting event superseded"));
});

test("S19: stop() aborts a request started before a flush() replaced the controller", async () => {
  let signal: AbortSignal | undefined;
  const hang = (async (_u: string | URL | Request, init?: RequestInit) => {
    signal = init?.signal ?? undefined;
    return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
  }) as typeof fetch;
  const sender = createSender({ config: config({ timeoutMs: 5000 }), secret: SECRET, dir: tmp(), log: memoryLog(), fetch: hang });
  sender.enqueue(event(1));
  await until(() => signal !== undefined);
  await sender.flush(10);
  assert.equal(signal!.aborted, false);
  sender.stop();
  assert.equal(signal!.aborted, true);
});

test("S19: a stopped sender sends nothing more, even after the current attempt succeeds", async () => {
  const calls: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const slow = (async (_u: string | URL | Request, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)).id);
    await gate;
    return new Response(null, { status: 200 });
  }) as typeof fetch;
  const sender = createSender({ config: config(), secret: SECRET, dir: tmp(), log: memoryLog(), fetch: slow });
  sender.enqueue(event(1));
  sender.enqueue(event(2));
  await until(() => calls.length === 1);
  sender.stop();
  release();
  await sleep(50);
  assert.equal(calls.length, 1);
  assert.equal(sender.pending, 1);
});

test("S19: rate-limited items are deferred in one pass with a single outbox write", async () => {
  const proto = Outbox.prototype;
  const original = proto.persist;
  let writes = 0;
  proto.persist = function (this: Outbox) {
    writes += 1;
    original.call(this);
  };
  try {
    const f = fakeFetch([200]);
    const sender = createSender({
      config: config({ rateLimit: { perMinute: 1, perSessionPerMinute: 1 } }),
      secret: SECRET,
      dir: tmp(),
      log: memoryLog(),
      fetch: f.fn,
    });
    for (const [i, s] of ["a", "b", "c", "d"].entries()) sender.enqueue(event(i + 1, s));
    await until(() => f.calls.length === 1 && sender.pending === 3);
    await sleep(30);
    // 4 adds + 1 removal after delivery + 1 deferral pass
    assert.equal(writes, 6);
    sender.stop();
  } finally {
    proto.persist = original;
  }
});

test("S9: stop() during an awaiting flush wins: nothing is sent or rescheduled afterwards", async () => {
  const calls: string[] = [];
  const hang = (async (_u: string | URL | Request, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body)).id);
    return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
  }) as typeof fetch;
  const sender = createSender({ config: config({ timeoutMs: 5000 }), secret: SECRET, dir: tmp(), log: memoryLog(), fetch: hang });
  sender.enqueue(event(1));
  await until(() => calls.length === 1);
  const flushing = sender.flush(2000);
  await sleep(10);
  sender.stop();
  await flushing;
  await sleep(100);
  assert.equal(calls.length, 1);
  sender.enqueue(event(2));
  await sleep(50);
  assert.equal(calls.length, 1);
  assert.equal(sender.pending, 2);
});

test("S5: onOutcome reports delivered, rejected and max-attempts once each, without changing retries", async () => {
  const got: [number, string][] = [];
  const onOutcome = (e: CaseyEvent, o: string) => void got.push([e.seq, o]);

  const ok = fakeFetch([200]);
  const s1 = createSender({ config: config(), secret: SECRET, dir: tmp(), log: memoryLog(), fetch: ok.fn, onOutcome });
  s1.enqueue(event(1));
  await until(() => s1.pending === 0);
  s1.stop();

  const bad = fakeFetch([401]);
  const s2 = createSender({ config: config(), secret: SECRET, dir: tmp(), log: memoryLog(), fetch: bad.fn, onOutcome });
  s2.enqueue(event(2));
  await until(() => s2.pending === 0);
  s2.stop();

  const down = fakeFetch([500]);
  const s3 = createSender({
    config: config({ retry: { maxAttempts: 2, baseMs: 5, maxMs: 10 } }),
    secret: SECRET,
    dir: tmp(),
    log: memoryLog(),
    fetch: down.fn,
    onOutcome,
  });
  s3.enqueue(event(3));
  await until(() => down.calls.length >= 4);
  s3.stop();
  assert.equal(s3.pending, 1, "still kept in the outbox");
  assert.deepEqual(got, [
    [1, "delivered"],
    [2, "rejected"],
    [3, "max-attempts"],
  ]);
});

test("S5: a throwing onOutcome never breaks delivery", async () => {
  const f = fakeFetch([200]);
  const sender = createSender({
    config: config(),
    secret: SECRET,
    dir: tmp(),
    log: memoryLog(),
    fetch: f.fn,
    onOutcome: () => {
      throw new Error("boom");
    },
  });
  sender.enqueue(event(1));
  sender.enqueue(event(2));
  await until(() => sender.pending === 0);
  assert.equal(f.calls.length, 2);
  sender.stop();
});
