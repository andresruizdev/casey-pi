import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, type CaseyConfig, type LoadedConfig } from "../src/config.ts";
import type { CaseyEvent } from "../src/payload.ts";
import type { Sender } from "../src/sender.ts";
import { createCasey, type CaseyContext } from "../src/plugin.ts";
import type { Logger } from "../src/log.ts";

const made: string[] = [];
const tmpBase = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "casey-plugin-"));
  made.push(dir);
  return dir;
};
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const quietLog: Logger = { info() {}, warn() {}, error() {} };

interface FakeSender extends Sender {
  sent: CaseyEvent[];
  flushes: number[];
  sessionIds: string[];
}

function setup(over: Partial<CaseyConfig> = {}, opts: { sendable?: boolean; baseDir?: string; now?: () => number } = {}) {
  const config: CaseyConfig = { ...DEFAULTS, host: "test-host", debounceSeconds: 0.03, dryRun: true, ...over };
  const loaded: LoadedConfig = { config, secret: null, sendable: opts.sendable ?? true, issues: [] };
  const sent: CaseyEvent[] = [];
  const flushes: number[] = [];
  const sessionIds: string[] = [];
  const sender: FakeSender = {
    sent,
    flushes,
    sessionIds,
    enqueue: (e) => void sent.push(e),
    start() {},
    stop() {},
    flush: async (ms) => void flushes.push(ms),
    get pending() {
      return 0;
    },
  };
  const casey = createCasey({
    loaded,
    baseDir: opts.baseDir ?? tmpBase(),
    log: quietLog,
    now: opts.now,
    makeSender: (sessionId) => {
      sessionIds.push(sessionId);
      return sender;
    },
  });
  return { casey, sender };
}

function ctx(over: Partial<CaseyContext> = {}): CaseyContext & { statuses: [string, string | undefined][] } {
  const statuses: [string, string | undefined][] = [];
  return {
    statuses,
    hasUI: true,
    cwd: "/work/project",
    ui: { setStatus: (k: string, v: string | undefined) => void statuses.push([k, v]) },
    sessionManager: {
      getSessionId: () => "sess-1",
      getSessionFile: () => "/agent/sessions/sess-1.jsonl",
      getSessionName: () => "Payments migration",
    },
    ...over,
  };
}

const assistant = (text: string, extra: object = {}) => ({
  role: "assistant",
  content: [{ type: "text", text }],
  stopReason: "stop",
  ...extra,
});

async function settle(
  casey: ReturnType<typeof createCasey>,
  c: CaseyContext,
  outcome: "completed" | "error" | "aborted",
  message?: object,
) {
  if (message) casey.agentEnd({ messages: [message] }, c);
  if (outcome !== "aborted") assert.equal(casey.agentBeforeSettle({ outcome }, c), undefined);
  casey.agentSettled({ aborted: outcome === "aborted" }, c);
}

test("a completed run produces one debounced session.settled with a redacted excerpt", async () => {
  const { casey, sender } = setup();
  const c = ctx();
  casey.sessionStart({ reason: "startup" }, c);
  await settle(casey, c, "completed", assistant("Done: migrated. key AKIAIOSFODNN7EXAMPLE"));
  assert.equal(sender.sent.length, 0, "debounced");
  await sleep(80);
  assert.equal(sender.sent.length, 1);
  const e = sender.sent[0]!;
  assert.equal(e.type, "session.settled");
  assert.equal(e.outcome, "completed");
  assert.equal(e.state, "idle");
  assert.equal(e.host, "test-host");
  assert.equal(e.seq, 1);
  assert.equal(e.turns, 1);
  assert.deepEqual(e.session, {
    piId: "sess-1",
    relayId: null,
    file: "/agent/sessions/sess-1.jsonl",
    title: "Payments migration",
    cwd: "/work/project",
  });
  assert.equal(e.excerpt, "Done: migrated. key [REDACTED]");
});

test("settles inside the debounce window coalesce into one event with the latest excerpt", async () => {
  const { casey, sender } = setup();
  const c = ctx();
  await settle(casey, c, "completed", assistant("first"));
  await settle(casey, c, "completed", assistant("second"));
  await sleep(80);
  assert.equal(sender.sent.length, 1);
  assert.equal(sender.sent[0]!.excerpt, "second");
  assert.equal(sender.sent[0]!.turns, 2);
});

test("an aborted run reports outcome aborted", async () => {
  const { casey, sender } = setup();
  await settle(casey, ctx(), "aborted");
  await sleep(80);
  assert.equal(sender.sent[0]!.outcome, "aborted");
});

test("an error run is sent immediately as session.error using the provider errorMessage", async () => {
  const { casey, sender } = setup();
  const c = ctx();
  await settle(casey, c, "completed", assistant("earlier"));
  await settle(casey, c, "error", assistant("", { stopReason: "error", errorMessage: "429 rate limited Bearer abcdef123456" }));
  assert.equal(sender.sent.length, 1, "not debounced");
  const e = sender.sent[0]!;
  assert.equal(e.type, "session.error");
  assert.equal(e.outcome, "error");
  assert.equal(e.state, "error");
  assert.equal(e.excerpt, "429 rate limited Bearer [REDACTED]");
  await sleep(80);
  assert.equal(sender.sent.length, 1, "pending settled was replaced by the error");
});

test("ui_prompt_start sends session.waiting at once with kind and title only", () => {
  const { casey, sender } = setup();
  casey.uiPromptStart({ kind: "confirm", title: "Allow running rm -rf build?" }, ctx());
  assert.equal(sender.sent.length, 1);
  const e = sender.sent[0]!;
  assert.equal(e.type, "session.waiting");
  assert.equal(e.state, "waiting");
  assert.deepEqual(e.prompt, { kind: "confirm", title: "Allow running rm -rf build?" });
  assert.equal(e.excerpt, null);
  assert.equal(e.outcome, null);
});

test("ui_prompt_start without a title uses the prompt kind", () => {
  const { casey, sender } = setup();
  casey.uiPromptStart({ kind: "select" }, ctx());
  assert.deepEqual(sender.sent[0]!.prompt, { kind: "select", title: "select" });
});

test("optional events follow their switches", async () => {
  const off = setup();
  off.casey.sessionStart({ reason: "startup" }, ctx());
  off.casey.uiPromptEnd({ kind: "confirm" }, ctx());
  assert.equal(off.sender.sent.length, 0, "started and resumed are off by default");

  const on = setup({ events: { ...DEFAULTS.events, started: true, resumed: true, waiting: false } });
  on.casey.sessionStart({ reason: "startup" }, ctx());
  on.casey.uiPromptStart({ kind: "confirm", title: "x" }, ctx());
  on.casey.uiPromptEnd({ kind: "confirm", title: "x" }, ctx());
  assert.deepEqual(on.sender.sent.map((e) => [e.type, e.state]), [
    ["session.started", "idle"],
    ["session.resumed", "working"],
  ]);
});

test("nothing is sent when Casey is disabled or not sendable", async () => {
  for (const s of [setup({ enabled: false }), setup({}, { sendable: false })]) {
    const c = ctx();
    s.casey.sessionStart({ reason: "startup" }, c);
    s.casey.uiPromptStart({ kind: "confirm" }, c);
    await settle(s.casey, c, "error", assistant("x", { errorMessage: "boom" }));
    assert.equal(s.sender.sent.length, 0);
  }
});

test("session_start clears the status chip only when UI is available", () => {
  const { casey } = setup();
  const withUi = ctx();
  casey.sessionStart({ reason: "startup" }, withUi);
  assert.deepEqual(withUi.statuses, [["casey", undefined]]);
  const headless = ctx({ hasUI: false });
  casey.sessionStart({ reason: "startup" }, headless);
  assert.deepEqual(headless.statuses, []);
});

test("handlers never throw, even when the context is broken", async () => {
  const { casey } = setup();
  const broken = ctx({
    sessionManager: {
      getSessionId: () => {
        throw new Error("boom");
      },
      getSessionFile: () => undefined,
      getSessionName: () => undefined,
    },
  });
  assert.doesNotThrow(() => casey.sessionStart({ reason: "startup" }, broken));
  assert.doesNotThrow(() => casey.uiPromptStart({ kind: "confirm" }, broken));
  assert.doesNotThrow(() => casey.agentEnd({ messages: null as unknown as unknown[] }, broken));
  assert.equal(casey.agentBeforeSettle({ outcome: "completed" }, broken), undefined);
  assert.doesNotThrow(() => casey.agentSettled({ aborted: false }, broken));
  await assert.doesNotReject(casey.sessionShutdown({ reason: "quit" }, broken));
});

test("session_shutdown sends pending settled events and flushes for at most 1 s", async () => {
  const { casey, sender } = setup({ debounceSeconds: 20 });
  const c = ctx();
  await settle(casey, c, "completed", assistant("bye"));
  await casey.sessionShutdown({ reason: "quit" }, c);
  assert.equal(sender.sent.length, 1);
  assert.equal(sender.sent[0]!.excerpt, "bye");
  assert.deepEqual(sender.flushes, [1000]);
});

test("seq grows per session and survives a restart", () => {
  const baseDir = tmpBase();
  const first = setup({}, { baseDir });
  first.casey.uiPromptStart({ kind: "confirm" }, ctx());
  first.casey.uiPromptStart({ kind: "confirm" }, ctx());
  const second = setup({}, { baseDir });
  second.casey.uiPromptStart({ kind: "confirm" }, ctx());
  assert.deepEqual([...first.sender.sent, ...second.sender.sent].map((e) => e.seq), [1, 2, 3]);
  const other = ctx({
    sessionManager: { getSessionId: () => "sess-2", getSessionFile: () => undefined, getSessionName: () => undefined },
  });
  second.casey.uiPromptStart({ kind: "confirm" }, other);
  assert.equal(second.sender.sent.at(-1)!.seq, 1);
  assert.equal(second.sender.sent.at(-1)!.session.title, "project", "falls back to the cwd basename");
});

test("each session gets its own sender (separate outbox)", () => {
  const { casey, sender } = setup();
  casey.uiPromptStart({ kind: "confirm" }, ctx());
  casey.uiPromptStart(
    { kind: "confirm" },
    ctx({ sessionManager: { getSessionId: () => "sess-2", getSessionFile: () => undefined, getSessionName: () => undefined } }),
  );
  assert.deepEqual(sender.sessionIds, ["sess-1", "sess-2"]);
});

// --- robustness batch (S15, S20) ----------------------------------------------

test("S15: agent_start cancels the pending debounced settled", async () => {
  const { casey, sender } = setup();
  const c = ctx();
  casey.sessionStart({ reason: "startup" }, c);
  await settle(casey, c, "completed", assistant("first run"));
  assert.equal(casey.agentStart({}, c), undefined);
  await sleep(100);
  assert.equal(sender.sent.length, 0, "no stale settled while the agent works");
  await settle(casey, c, "completed", assistant("second run"));
  await sleep(100);
  assert.equal(sender.sent.length, 1);
  assert.equal(sender.sent[0]!.excerpt, "second run");
});

test("S15: agent_start never throws, even when the plugin is inactive", () => {
  const { casey } = setup({}, { sendable: false });
  assert.doesNotThrow(() => casey.agentStart({}, ctx()));
  assert.doesNotThrow(() => casey.agentStart({}, {} as CaseyContext));
});

test("S15: turns are snapshotted when the settle is scheduled, not when it fires", async () => {
  const { casey, sender } = setup();
  const c = ctx();
  await settle(casey, c, "completed", assistant("one"));
  casey.agentBeforeSettle({ outcome: "completed" }, c);
  await sleep(100);
  assert.equal(sender.sent.length, 1);
  assert.equal(sender.sent[0]!.turns, 1);
});

test("S20: turns persist per session next to seq and keep growing across restarts", async () => {
  const baseDir = tmpBase();
  const first = setup({}, { baseDir });
  const c = ctx();
  await settle(first.casey, c, "completed", assistant("a"));
  await settle(first.casey, c, "completed", assistant("b"));
  await sleep(100);
  assert.equal(first.sender.sent[0]!.turns, 2);

  const second = setup({}, { baseDir });
  await settle(second.casey, c, "completed", assistant("c"));
  await sleep(100);
  assert.equal(second.sender.sent[0]!.turns, 3);
  assert.equal(second.sender.sent[0]!.seq, 2);
});

test("S20: an existing {seq} state file still loads (turns start at 0)", async () => {
  const baseDir = tmpBase();
  mkdirSync(join(baseDir, "state"), { recursive: true });
  writeFileSync(join(baseDir, "state", "sess-1.json"), JSON.stringify({ seq: 7 }));
  const { casey, sender } = setup({}, { baseDir });
  await settle(casey, ctx(), "completed", assistant("x"));
  await sleep(100);
  assert.equal(sender.sent[0]!.seq, 8);
  assert.equal(sender.sent[0]!.turns, 1);
});

test("S11: session_start removes empty outboxes of other sessions and stale state, keeping non-empty outboxes", () => {
  const baseDir = tmpBase();
  mkdirSync(join(baseDir, "outbox"), { recursive: true });
  mkdirSync(join(baseDir, "state"), { recursive: true });
  writeFileSync(join(baseDir, "outbox", "gone.jsonl"), "");
  writeFileSync(join(baseDir, "outbox", "full.jsonl"), '{"x":1}\n');
  writeFileSync(join(baseDir, "state", "gone.json"), "{}");
  writeFileSync(join(baseDir, "state", "full.json"), "{}");
  const { casey } = setup({}, { baseDir, now: () => Date.now() + 31 * 24 * 60 * 60 * 1000 });
  casey.sessionStart({ reason: "startup" }, ctx());
  assert.equal(existsSync(join(baseDir, "outbox", "gone.jsonl")), false);
  assert.equal(existsSync(join(baseDir, "state", "gone.json")), false);
  assert.equal(existsSync(join(baseDir, "outbox", "full.jsonl")), true);
  assert.equal(existsSync(join(baseDir, "state", "full.json")), true);
});

test("S11: cleanup never makes session_start throw", () => {
  const { casey } = setup({}, { baseDir: "/nonexistent/casey-base", now: () => { throw new Error("clock"); } });
  assert.doesNotThrow(() => casey.sessionStart({ reason: "startup" }, ctx()));
});
