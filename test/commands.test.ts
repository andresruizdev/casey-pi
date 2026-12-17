import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, type CaseyConfig, type LoadedConfig } from "../src/config.ts";
import type { CaseyEvent } from "../src/payload.ts";
import type { Sender } from "../src/sender.ts";
import { createCasey, replyRef, type CaseyContext } from "../src/plugin.ts";
import type { Logger } from "../src/log.ts";

const made: string[] = [];
const tmpBase = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "casey-cmd-"));
  made.push(dir);
  return dir;
};
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
const quietLog: Logger = { info() {}, warn() {}, error() {} };

function setup(over: Partial<CaseyConfig> = {}, opts: { sendable?: boolean; baseDir?: string; log?: Logger } = {}) {
  const config: CaseyConfig = { ...DEFAULTS, host: "test-host", dryRun: true, ...over };
  const loaded: LoadedConfig = { config, secret: null, sendable: opts.sendable ?? true, issues: [] };
  const sent: CaseyEvent[] = [];
  const sender: Sender = {
    enqueue: (e) => void sent.push(e),
    start() {},
    stop() {},
    flush: async () => {},
    get pending() {
      return 0;
    },
  };
  const baseDir = opts.baseDir ?? tmpBase();
  const casey = createCasey({ loaded, baseDir, log: opts.log ?? quietLog, makeSender: () => sender });
  return { casey, sent, baseDir };
}

const msg = (role: string, ...parts: object[]) => ({ type: "message", message: { role, content: parts } });
const text = (t: string) => ({ type: "text", text: t });

function ctx(entries: unknown[] = [], over: Partial<CaseyContext> = {}) {
  const statuses: [string, string | undefined][] = [];
  const notes: [string, string | undefined][] = [];
  const c: CaseyContext & { statuses: typeof statuses; notes: typeof notes } = {
    statuses,
    notes,
    hasUI: true,
    cwd: "/work/project",
    ui: {
      setStatus: (k: string, v: string | undefined) => void statuses.push([k, v]),
      notify: (m: string, t?: string) => void notes.push([m, t]),
    },
    isIdle: () => true,
    sessionManager: {
      getSessionId: () => "sess-1",
      getSessionFile: () => "/agent/sessions/sess-1.jsonl",
      getSessionName: () => "Payments migration",
      getBranch: () => entries,
    },
    ...over,
  };
  return c;
}

test("S2/S3: /casey enqueues a casey.request with id, text and context, chip and notify", () => {
  const { casey, sent } = setup();
  const c = ctx();
  casey.command("  probar  ", c);
  assert.equal(sent.length, 1);
  const e = sent[0]!;
  assert.equal(e.type, "casey.request");
  assert.equal(e.seq, 1);
  assert.match(e.request!.id, /^[0-9a-f-]{36}$/);
  assert.equal(e.request!.text, "probar");
  assert.deepEqual(e.request!.context, {
    cwd: "/work/project",
    title: "Payments migration",
    state: "idle",
    messages: [],
  });
  assert.deepEqual(c.statuses.at(-1), ["casey", "Casey: 1 pending"]);
  assert.deepEqual(c.notes, [[`Sent to Casey (${e.request!.id.slice(0, 8)})`, "info"]]);
});

test("S2: other events keep request null", () => {
  const { casey, sent } = setup({}, {});
  casey.uiPromptStart({ kind: "confirm", title: "ok?" }, ctx());
  assert.equal(sent[0]!.type, "session.waiting");
  assert.equal(sent[0]!.request, null);
});

test("S2: context keeps the last 6 user/assistant texts, 300 chars, redacted, no thinking/tools", () => {
  const entries: unknown[] = [
    { type: "thinking_level_change" },
    msg("user", text("m0 old")),
    msg("assistant", text("m1")),
    msg("user", text("m2")),
    msg("assistant", { type: "thinking", thinking: "secret plan" }, { type: "toolCall", name: "bash" }, text("m3 key AKIAIOSFODNN7EXAMPLE")),
    { type: "message", message: { role: "toolResult", content: [text("FILE CONTENT")] } },
    msg("user", text("m4")),
    { type: "message", message: { role: "user", content: "m5 plain string" } },
    msg("assistant", text("m6 " + "x".repeat(500))),
  ];
  const { casey, sent } = setup();
  casey.command("hola", ctx(entries));
  const m = sent[0]!.request!.context.messages;
  assert.deepEqual(m.map((x) => x.role), ["assistant", "user", "assistant", "user", "user", "assistant"]);
  assert.equal(m.length, 6);
  assert.deepEqual(m.map((x) => x.text.slice(0, 2)), ["m1", "m2", "m3", "m4", "m5", "m6"]);
  assert.equal(m[2]!.text, "m3 key [REDACTED]");
  assert.ok(m[5]!.text.length <= 300);
  const json = JSON.stringify(sent[0]);
  assert.ok(!json.includes("secret plan") && !json.includes("FILE CONTENT") && !json.includes("bash"));
});

test("S4: secrets are redacted before cutting and paths outside cwd are hidden in the request", () => {
  const key = "AKIAIOSFODNN7EXAMPLE";
  const entries = [msg("user", text("a".repeat(290) + " " + key + " see /etc/passwd"))];
  const { casey, sent } = setup();
  casey.command(`use ${key} at /home/bob/x`, ctx(entries));
  const r = sent[0]!.request!;
  assert.ok(!JSON.stringify(r).includes("AKIAIOSFODNN7"));
  assert.ok(!r.text.includes("/home/bob"));
  assert.ok(!JSON.stringify(r.context).includes("/etc/passwd"));
});

test("S2: request text is cut to 2000 chars", () => {
  const { casey, sent } = setup();
  casey.command("y".repeat(5000), ctx());
  assert.ok(sent[0]!.request!.text.length <= 2000);
});

test("S2: state is working when the agent is streaming", () => {
  const { casey, sent } = setup();
  casey.command("hola", ctx([], { isIdle: () => false }));
  assert.equal(sent[0]!.request!.context.state, "working");
  assert.equal(sent[0]!.state, "working");
});

test("S2: sent even when events are off; not sent when disabled or not sendable; nothing stored", () => {
  const events = { ...DEFAULTS.events, started: false, settled: false, waiting: false, resumed: false, error: false };
  const on = setup({ events });
  on.casey.command("hola", ctx());
  assert.equal(on.sent.length, 1);

  for (const s of [setup({ enabled: false }), setup({}, { sendable: false })]) {
    const c = ctx();
    s.casey.command("hola", c);
    assert.equal(s.sent.length, 0);
    assert.equal(c.notes.length, 1);
    assert.equal(c.notes[0]![1], "warning");
    assert.equal(c.statuses.length, 0);
    const c2 = ctx();
    s.casey.sessionStart({}, c2);
    assert.deepEqual(c2.statuses.at(-1), ["casey", undefined], "no pending stored");
  }
});

test("S2: empty text gives a usage notify and sends nothing", () => {
  const { casey, sent } = setup();
  const c = ctx();
  casey.command("   ", c);
  assert.equal(sent.length, 0);
  assert.deepEqual(c.notes, [["Usage: /casey <text>", "warning"]]);
  assert.equal(c.statuses.length, 0);
});

test("S2: no UI means no notify/setStatus calls but the request is still sent", () => {
  const { casey, sent } = setup();
  const c = ctx([], { hasUI: false });
  casey.command("hola", c);
  assert.equal(sent.length, 1);
  assert.equal(c.notes.length, 0);
  assert.equal(c.statuses.length, 0);
});

test("S2: two requests count 2 pending; request is never superseded by waiting rule", () => {
  const { casey, sent } = setup();
  const c = ctx();
  casey.command("uno", c);
  casey.command("dos", c);
  assert.equal(sent.length, 2);
  assert.deepEqual(c.statuses.at(-1), ["casey", "Casey: 2 pending"]);
});

test("S2: pending is bounded to 20 and persisted compatibly with {seq,turns} files", () => {
  const baseDir = tmpBase();
  mkdirSync(join(baseDir, "state"), { recursive: true });
  writeFileSync(join(baseDir, "state", "sess-1.json"), JSON.stringify({ seq: 5, turns: 3 }));
  const { casey, sent } = setup({}, { baseDir });
  const c = ctx();
  for (let i = 0; i < 25; i++) casey.command(`r${i}`, c);
  assert.equal(sent[0]!.seq, 6);
  assert.equal(sent[0]!.turns, 3);
  assert.deepEqual(c.statuses.at(-1), ["casey", "Casey: 20 pending"]);
  const saved = JSON.parse(readFileSync(join(baseDir, "state", "sess-1.json"), "utf8"));
  assert.equal(saved.pending.length, 20);
  assert.equal(saved.seq, 30);
  // survives a restart: chip restored on session_start
  const again = setup({}, { baseDir });
  const c2 = ctx();
  again.casey.sessionStart({}, c2);
  assert.deepEqual(c2.statuses.at(-1), ["casey", "Casey: 20 pending"]);
});

test("S2: the handler never throws and does not await the network", () => {
  const { casey } = setup();
  const bad = ctx([], {
    ui: {
      setStatus() {
        throw new Error("boom");
      },
      notify() {
        throw new Error("boom");
      },
    },
  });
  assert.doesNotThrow(() => casey.command("hola", bad));
  const noSm = ctx([], { sessionManager: { getSessionId: () => { throw new Error("x"); } } as never });
  assert.doesNotThrow(() => casey.command("hola", noSm));
  assert.equal(casey.command("hola", ctx()), undefined, "synchronous, returns nothing");
});

test("S5: a [Casey] rpc input clears pending, shows chip, and continues", () => {
  const { casey } = setup();
  const c = ctx();
  casey.command("uno", c);
  const r = casey.input({ text: "[Casey] hola", source: "rpc" }, c);
  assert.deepEqual(r, { action: "continue" });
  assert.deepEqual(c.statuses.at(-1), ["casey", "Casey replied"]);
});

test("S5: pending cleared on disk after a Casey reply", () => {
  const baseDir = tmpBase();
  const a = setup({}, { baseDir });
  const c = ctx();
  a.casey.command("uno", c);
  a.casey.input({ text: "[Casey] hola", source: "rpc" }, c);
  const b = setup({}, { baseDir });
  const c2 = ctx();
  b.casey.sessionStart({}, c2);
  assert.deepEqual(c2.statuses.at(-1), ["casey", undefined]);
});

test("S5: other input continues untouched; the Casey chip clears on the next non-Casey input", () => {
  const { casey } = setup();
  const c = ctx();
  casey.command("uno", c);
  casey.input({ text: "[Casey] hola", source: "rpc" }, c);
  const n = c.statuses.length;
  assert.deepEqual(casey.input({ text: "hola", source: "interactive" }, c), { action: "continue" });
  assert.deepEqual(c.statuses.at(-1), ["casey", undefined]);
  assert.equal(c.statuses.length, n + 1);
  casey.input({ text: "otra", source: "interactive" }, c);
  assert.equal(c.statuses.length, n + 1, "no repeated clears");
});

test("S5: [Casey] from non-rpc is a normal input; plain rpc input keeps pending", () => {
  const { casey } = setup();
  const c = ctx();
  casey.command("uno", c);
  const n = c.statuses.length;
  assert.deepEqual(casey.input({ text: "[Casey] x", source: "interactive" }, c), { action: "continue" });
  assert.deepEqual(casey.input({ text: "hola", source: "rpc" }, c), { action: "continue" });
  assert.equal(c.statuses.length, n);
});

test("S5: input never throws and always continues", () => {
  const { casey } = setup();
  const bad = ctx([], { sessionManager: { getSessionId: () => { throw new Error("x"); } } as never });
  assert.deepEqual(casey.input({ text: "[Casey] x", source: "rpc" }, bad), { action: "continue" });
});

test("S6/S10: /casey-note sends a display message without triggering a turn", () => {
  const { casey } = setup();
  const sent: [object, object | undefined][] = [];
  casey.caseyNote("  info útil ", ctx(), (m, o) => void sent.push([m, o]));
  assert.deepEqual(sent, [[{ customType: "casey.note", content: "[Casey] info útil", display: true }, { triggerTurn: false }]]);
});

test("S6: /casey-note does not double the prefix; empty gives usage", () => {
  const { casey } = setup();
  const sent: object[] = [];
  const c = ctx();
  casey.caseyNote("[Casey] ya", c, (m) => void sent.push(m));
  assert.equal((sent[0] as { content: string }).content, "[Casey] ya");
  casey.caseyNote("  ", c, (m) => void sent.push(m));
  assert.equal(sent.length, 1);
  assert.deepEqual(c.notes, [["Usage: /casey-note <text>", "warning"]]);
  assert.doesNotThrow(() => casey.caseyNote("x", c, () => { throw new Error("no"); }));
});

function replyCase() {
  const lines: [string, string, object | undefined][] = [];
  const log: Logger = {
    info: (m, d) => void lines.push(["info", m, d]),
    warn: (m, d) => void lines.push(["warn", m, d]),
    error: (m, d) => void lines.push(["error", m, d]),
  };
  const s = setup({}, { log });
  const c = ctx();
  s.casey.command("uno", c);
  s.casey.command("dos", c);
  const ids = s.sent.map((e) => e.request!.id);
  const listed = (): string => {
    c.notes.length = 0;
    s.casey.command("list", c);
    return c.notes[0]![0];
  };
  return { ...s, c, ids, lines, listed };
}

test("R4: a [Casey] rpc reply with (re: <id>) marks only that request, by full id or unique prefix", () => {
  for (const short of [false, true]) {
    const { casey, c, ids, listed } = replyCase();
    const ref = short ? ids[0]!.slice(0, 8) : ids[0]!;
    assert.deepEqual(casey.input({ text: `[Casey] (re: ${ref}) listo`, source: "rpc" }, c), { action: "continue" });
    const out = listed();
    assert.match(out, /replied uno/);
    assert.match(out, /sent dos/);
    assert.deepEqual(c.statuses.at(-1), ["casey", "Casey replied"]);
  }
});

test("R4: an unknown (re: <id>) marks nothing and logs it", () => {
  const { casey, c, lines, listed } = replyCase();
  const before = c.statuses.length;
  assert.deepEqual(casey.input({ text: "[Casey] (re: zzzz) listo", source: "rpc" }, c), { action: "continue" });
  const out = listed();
  assert.match(out, /sent uno/);
  assert.match(out, /sent dos/);
  assert.equal(c.statuses.length, before, "chip unchanged");
  assert.deepEqual(lines.filter((l) => /reply id/.test(l[1])), [["warn", "reply id not found", { re: "zzzz" }]]);
});

test("R4: /casey-note (re: <id>) marks only that request and keeps the reference in the card", () => {
  const { casey, c, ids, listed } = replyCase();
  const sent: object[] = [];
  casey.caseyNote(`(re: ${ids[1]!.slice(0, 8)}) build verde`, c, (m) => void sent.push(m));
  assert.equal((sent[0] as { content: string }).content, `[Casey] (re: ${ids[1]!.slice(0, 8)}) build verde`);
  const out = listed();
  assert.match(out, /sent uno/);
  assert.match(out, /replied dos/);
  assert.deepEqual(c.statuses.at(-1), ["casey", "Casey replied"]);
  casey.caseyNote(`[Casey] (re: ${ids[0]}) y uno`, c, (m) => void sent.push(m));
  assert.match(listed(), /replied uno/);
});

test("R4: a note without (re: <id>) or with an unknown id keeps every pending request", () => {
  const { casey, c, lines, listed } = replyCase();
  const before = c.statuses.length;
  casey.caseyNote("solo informo", c, () => {});
  casey.caseyNote("(re: zzzz) nada", c, () => {});
  const out = listed();
  assert.match(out, /sent uno/);
  assert.match(out, /sent dos/);
  assert.equal(c.statuses.length, before);
  assert.deepEqual(lines.filter((l) => /reply id/.test(l[1])), [["warn", "reply id not found", { re: "zzzz" }]]);
});

test("R4: (re: <id>) after parenthesized labels names the request, over RPC and in notes", () => {
  const a = replyCase();
  const ref = a.ids[0]!.slice(0, 8);
  a.casey.input({ text: `[Casey] (Casey Code) (re: ${ref}) listo`, source: "rpc" }, a.c);
  const out = a.listed();
  assert.match(out, /replied uno/);
  assert.match(out, /sent dos/);
  const b = replyCase();
  b.casey.caseyNote(`(Casey Code) (re: ${b.ids[1]!.slice(0, 8)}) ok`, b.c, () => {});
  const out2 = b.listed();
  assert.match(out2, /sent uno/);
  assert.match(out2, /replied dos/);
});

test("R4: replyRef reads only leading labels; a (re: ...) in the body is not a reference", () => {
  assert.equal(replyRef("[Casey] (Casey Code) (re: abcd1234) ok"), "abcd1234");
  assert.equal(replyRef("(Casey Code) (re: abcd1234) ok"), "abcd1234");
  assert.equal(replyRef("(re: abcd1234) ok"), "abcd1234");
  assert.equal(replyRef("[Casey] hola (re: abcd1234)"), null);
  assert.equal(replyRef("[Casey] (Casey Code) hola (re: abcd1234)"), null);
  const t0 = Date.now();
  assert.equal(replyRef("(x) ".repeat(50_000)), null);
  assert.equal(replyRef("(" .repeat(200_000)), null);
  assert.equal(replyRef("(x) ".repeat(50_000) + "(re: abcd1234)"), "abcd1234");
  assert.equal(replyRef("[Casey] " + "a".repeat(200_000)), null);
  assert.ok(Date.now() - t0 < 2000, "linear time");
});

test("R4: over RPC only the whole-word [Casey] prefix is a reply", () => {
  const { casey, c, ids, listed } = replyCase();
  const before = c.statuses.length;
  casey.input({ text: `[Casey]Code (re: ${ids[0]}) x`, source: "rpc" }, c);
  casey.input({ text: "[Casey]Code hi", source: "rpc" }, c);
  const out = listed();
  assert.match(out, /sent uno/);
  assert.match(out, /sent dos/);
  assert.equal(c.statuses.length, before, "chip untouched");
  casey.input({ text: "[Casey] hi", source: "rpc" }, c);
  assert.match(listed(), /replied uno[\s\S]*replied dos|replied dos[\s\S]*replied uno/);
  const r2 = replyCase();
  r2.casey.input({ text: "[Casey]", source: "rpc" }, r2.c);
  assert.deepEqual(r2.c.statuses.at(-1), ["casey", "Casey replied"]);
});

test("R4: a 7-char prefix marks nothing and logs reply id not found", () => {
  const { casey, c, ids, lines, listed } = replyCase();
  const ref = ids[0]!.slice(0, 7);
  casey.input({ text: `[Casey] (re: ${ref}) x`, source: "rpc" }, c);
  casey.caseyNote(`(re: ${ref}) x`, c, () => {});
  const out = listed();
  assert.match(out, /sent uno/);
  assert.match(out, /sent dos/);
  assert.deepEqual(lines.filter((l) => /reply id/.test(l[1])), [
    ["warn", "reply id not found", { re: ref }],
    ["warn", "reply id not found", { re: ref }],
  ]);
});

test("R4: /casey-note (re: <id>) while Casey is inactive still posts the note and marks nothing", () => {
  const baseDir = tmpBase();
  const on = setup({}, { baseDir });
  const c0 = ctx();
  on.casey.command("uno", c0);
  const id = on.sent[0]!.request!.id;
  const { casey } = setup({ enabled: false }, { baseDir });
  const c = ctx();
  const sent: { content: string }[] = [];
  casey.caseyNote(`(re: ${id}) hola`, c, (m) => void sent.push(m as { content: string }));
  assert.equal(sent[0]!.content, `[Casey] (re: ${id}) hola`);
  assert.deepEqual(c.statuses, []);
  const again = setup({}, { baseDir });
  const c2 = ctx();
  again.casey.sessionStart({}, c2);
  assert.deepEqual(c2.statuses.at(-1), ["casey", "Casey: 1 pending"]);
});

test("R4: the note prefix is removed only as a whole word", () => {
  const { casey } = setup();
  const sent: { content: string }[] = [];
  const push = (m: object) => void sent.push(m as { content: string });
  casey.caseyNote("[Casey]Code hola", ctx(), push);
  casey.caseyNote("[Casey]", ctx(), push);
  casey.caseyNote("[Casey Code] hola", ctx(), push);
  assert.deepEqual(sent.map((m) => m.content), ["[Casey] [Casey]Code hola", "[Casey]", "[Casey] [Casey Code] hola"]);
});

test("R3: when Casey is inactive (disabled or not sendable) input only continues and touches no chip or pending", () => {
  for (const [over, opts] of [[{ enabled: false }, {}], [{}, { sendable: false }]] as const) {
    const baseDir = tmpBase();
    const on = setup({}, { baseDir });
    on.casey.command("uno", ctx());
    const { casey } = setup(over, { ...opts, baseDir });
    const c = ctx();
    assert.deepEqual(casey.input({ text: "[Casey] hola", source: "rpc" }, c), { action: "continue" });
    assert.deepEqual(casey.input({ text: "hola", source: "interactive" }, c), { action: "continue" });
    assert.deepEqual(c.statuses, []);
    assert.deepEqual(c.notes, []);
    const again = setup({}, { baseDir });
    const c2 = ctx();
    again.casey.sessionStart({}, c2);
    assert.deepEqual(c2.statuses.at(-1), ["casey", "Casey: 1 pending"], "pending untouched");
  }
});
