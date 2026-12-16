import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, type CaseyConfig, type LoadedConfig } from "../src/config.ts";
import type { CaseyEvent } from "../src/payload.ts";
import type { Sender, DeliveryOutcome } from "../src/sender.ts";
import { createCasey, type CaseyContext } from "../src/plugin.ts";
import { completions, parseSubcommand } from "../src/commands.ts";
import { isPaused, pauseFile } from "../src/pause.ts";
import type { Logger } from "../src/log.ts";

const made: string[] = [];
const tmpBase = (): string => {
  const d = mkdtempSync(join(tmpdir(), "casey-ui-"));
  made.push(d);
  return d;
};
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const quietLog: Logger = { info() {}, warn() {}, error() {} };

function setup(opts: { sendable?: boolean; baseDir?: string; clock?: { t: number }; over?: Partial<CaseyConfig> } = {}) {
  const config: CaseyConfig = { ...DEFAULTS, host: "h", dryRun: true, ...opts.over };
  const loaded: LoadedConfig = {
    config,
    secret: null,
    sendable: opts.sendable ?? true,
    issues: opts.sendable === false ? ["webhookUrl is not configured"] : [],
  };
  const sent: CaseyEvent[] = [];
  let outcome: (e: CaseyEvent, o: DeliveryOutcome) => void = () => {};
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
  const clock = opts.clock ?? { t: Date.parse("2026-06-01T10:00:00Z") };
  const casey = createCasey({
    loaded,
    baseDir,
    log: quietLog,
    now: () => clock.t,
    makeSender: (_id, onOutcome) => {
      if (onOutcome) outcome = onOutcome;
      return sender;
    },
  });
  return { casey, sent, baseDir, clock, deliver: (e: CaseyEvent, o: DeliveryOutcome) => outcome(e, o) };
}

function ctx(over: Partial<CaseyContext> = {}, id = "sess-1") {
  const notes: [string, string | undefined][] = [];
  const widgets: [string, string[] | undefined][] = [];
  const widgetOpts: unknown[] = [];
  const statuses: (string | undefined)[] = [];
  const c = Object.assign(
    {
      hasUI: true,
      cwd: "/work/project",
      ui: {
        setStatus: (_k: string, v: string | undefined) => void statuses.push(v),
        notify: (m: string, t?: string) => void notes.push([m, t]),
        setWidget: (k: string, v: string[] | undefined, o?: unknown) => {
          widgets.push([k, v]);
          widgetOpts.push(o);
        },
      },
      isIdle: () => true,
      sessionManager: {
        getSessionId: () => id,
        getSessionFile: () => null as string | undefined | null,
        getSessionName: () => "T",
        getBranch: () => [],
      },
    },
    over,
  ) as unknown as CaseyContext & { notes: typeof notes; widgets: typeof widgets; widgetOpts: unknown[]; statuses: typeof statuses };
  c.widgetOpts = widgetOpts;
  c.notes = notes;
  c.widgets = widgets;
  c.statuses = statuses;
  return c;
}

test("S5: subcommands only match the whole argument (case-insensitive, trimmed)", () => {
  assert.equal(parseSubcommand("status"), "status");
  assert.equal(parseSubcommand("  LIST \n"), "list");
  assert.equal(parseSubcommand("Pause"), "pause");
  assert.equal(parseSubcommand("resume"), "resume");
  assert.equal(parseSubcommand("status of the build?"), null);
  assert.equal(parseSubcommand("pause now"), null);
  assert.equal(parseSubcommand(""), null);
  assert.equal(parseSubcommand(undefined as unknown as string), null);
});

test("S5: completions offer the four keywords, filtered by prefix", () => {
  assert.deepEqual(completions("")!.map((i) => i.value), ["status", "list", "pause", "resume"]);
  assert.deepEqual(completions("re")!.map((i) => i.value), ["resume"]);
  assert.equal(completions("zz"), null);
  assert.equal(completions("status of")?.length ?? 0, 0);
});

test("S5: '/casey status of the build?' is a request, not a subcommand", () => {
  const { casey, sent } = setup();
  const c = ctx();
  casey.command("status of the build?", c);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.type, "casey.request");
  assert.equal(sent[0]!.request!.text, "status of the build?");
});

test("S5: /casey status reports status, pause, pending and last event via notify info; sends nothing", () => {
  const { casey, sent } = setup();
  const c = ctx();
  casey.command("status", c);
  assert.equal(c.notes.length, 1);
  assert.equal(c.notes[0]![1], "info");
  assert.match(c.notes[0]![0], /Casey: active/);
  assert.match(c.notes[0]![0], /Sending: active/);
  assert.match(c.notes[0]![0], /Pending: 0/);
  assert.match(c.notes[0]![0], /Last event: none/);
  casey.command("hola", c);
  c.notes.length = 0;
  casey.command("status", c);
  assert.match(c.notes[0]![0], /Pending: 1/);
  assert.match(c.notes[0]![0], /Last event: casey\.request #1 \(queued\) 2026-06-01T10:00:00\.000Z/);
  assert.equal(sent.length, 1, "status enqueues nothing");
});

test("S5: /casey status when disabled/unconfigured names the first issue", () => {
  const { casey, sent } = setup({ sendable: false });
  const c = ctx();
  casey.command("status", c);
  assert.match(c.notes[0]![0], /Casey: disabled \(webhookUrl is not configured\)/);
  assert.equal(c.notes[0]![1], "info");
  assert.equal(sent.length, 0);
});

test("S5: /casey list shows recent requests newest first, or 'no requests'", () => {
  const { casey } = setup();
  const c = ctx();
  casey.command("list", c);
  assert.deepEqual(c.notes[0], ["Casey: no requests", "info"]);
  casey.command("primero", c);
  casey.command("segundo", c);
  c.notes.length = 0;
  casey.command("list", c);
  const lines = c.notes[0]![0].split("\n");
  assert.equal(c.notes[0]![1], "info");
  assert.match(lines[1]!, /^[0-9a-f]{8} sent segundo$/);
  assert.match(lines[2]!, /^[0-9a-f]{8} sent primero$/);
});

test("S6: pause/resume use the global file, are idempotent and keep /casey <text> working", () => {
  const { casey, sent, baseDir } = setup();
  const c = ctx();
  casey.command("pause", c);
  assert.equal(isPaused(baseDir), true);
  assert.match(c.notes[0]![0], /paused/i);
  assert.equal(c.notes[0]![1], "info");
  casey.command("pause", c);
  assert.match(c.notes[1]![0], /was already paused/i);
  casey.command("status", c);
  assert.match(c.notes[2]![0], /Sending: paused since \d{4}-\d\d-\d\dT/);
  casey.command("sigue funcionando", c);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.type, "casey.request");
  casey.command("resume", c);
  assert.equal(existsSync(pauseFile(baseDir)), false);
  assert.match(c.notes.at(-1)![0], /resumed/i);
  casey.command("resume", c);
  assert.match(c.notes.at(-1)![0], /was not paused/i);
});

test("S6: pause is machine-wide: another instance on the same baseDir sees it and skips automatic events", () => {
  const a = setup();
  const b = setup({ baseDir: a.baseDir });
  const ca = ctx({}, "sess-a");
  const cb = ctx({}, "sess-b");
  a.casey.command("pause", ca);
  b.casey.sessionStart({ reason: "startup" }, cb);
  b.casey.uiPromptStart({ kind: "confirm", title: "ok?" }, cb);
  b.casey.uiPromptEnd({ kind: "confirm" }, cb);
  assert.equal(b.sent.length, 0, "session.* skipped while paused");
  b.casey.command("urgente", cb);
  assert.equal(b.sent.length, 1);
  assert.equal(b.sent[0]!.seq, 1, "skipped events do not consume seq");
  a.casey.command("resume", ca);
  b.casey.uiPromptStart({ kind: "confirm", title: "ok?" }, cb);
  assert.equal(b.sent.at(-1)!.type, "session.waiting");
});

test("S6: debounced settled events are also skipped while paused", async () => {
  const { casey, sent } = setup({ over: { debounceSeconds: 0.01 } });
  const c = ctx();
  casey.command("pause", c);
  casey.agentEnd({ messages: [{ role: "assistant", content: [{ type: "text", text: "hi" }] }] }, c);
  casey.agentBeforeSettle({ outcome: "completed" }, c);
  casey.agentSettled({ aborted: false }, c);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(sent.length, 0);
});

test("S2/S4: widget 'casey' lists pending requests and clears on reply; hasUI=false gets no UI calls", () => {
  const { casey } = setup();
  const c = ctx();
  casey.command("revisa el build", c);
  const w = c.widgets.at(-1)!;
  assert.equal(w[0], "casey");
  assert.equal(w[1]!.length, 1);
  assert.match(w[1]![0]!, /^• [0-9a-f]{8} sent revisa el build$/);
  casey.input({ text: "[Casey] listo", source: "rpc" }, c);
  assert.deepEqual(c.widgets.at(-1), ["casey", undefined]);

  const quiet = ctx({ hasUI: false });
  casey.command("otro", quiet);
  casey.command("status", quiet);
  assert.deepEqual([quiet.widgets, quiet.notes, quiet.statuses], [[], [], []]);
});

test("S2: widget shows at most 6 lines", () => {
  const { casey } = setup();
  const c = ctx();
  for (let i = 0; i < 9; i++) casey.command(`request ${i}`, c);
  assert.equal(c.widgets.at(-1)![1]!.length, 6);
  assert.match(c.widgets.at(-1)![1]!.at(-1)!, /request 8$/);
});

test("S5: a [Casey] reply marks pending requests replied in the list", () => {
  const { casey } = setup();
  const c = ctx();
  casey.command("uno", c);
  casey.input({ text: "[Casey] ok", source: "rpc" }, c);
  c.notes.length = 0;
  casey.command("list", c);
  assert.match(c.notes[0]![0], /replied uno/);
});

test("S3/S5: rejected or max-attempts mark the request failed and toast error; delivered does not", () => {
  const { casey, sent, deliver } = setup();
  const c = ctx();
  casey.command("uno", c);
  deliver(sent[0]!, "delivered");
  assert.equal(c.notes.filter((n) => n[1] === "error").length, 0);
  c.notes.length = 0;
  casey.command("list", c);
  assert.match(c.notes[0]![0], /sent uno/);
  casey.command("status", c);
  assert.match(c.notes[1]![0], /\(delivered\)/);

  deliver(sent[0]!, "rejected");
  const errs = c.notes.filter((n) => n[1] === "error");
  assert.equal(errs.length, 1);
  c.notes.length = 0;
  casey.command("list", c);
  assert.match(c.notes[0]![0], /failed uno/);
  casey.command("status", c);
  assert.match(c.notes[1]![0], /\(failed\)/);
  assert.deepEqual(c.widgets.at(-1)![1]!.length, 1, "still pending, shown as failed");
  assert.match(c.widgets.at(-1)![1]![0]!, /failed uno/);
});

test("S3: at most one error toast per 10 minutes per process; info events never toast", () => {
  const { casey, sent, deliver, clock } = setup();
  const c = ctx();
  casey.command("uno", c);
  casey.command("dos", c);
  const errors = () => c.notes.filter((n) => n[1] === "error").length;
  deliver(sent[0]!, "rejected");
  deliver(sent[1]!, "max-attempts");
  assert.equal(errors(), 1);
  clock.t += 9 * 60_000;
  deliver(sent[1]!, "rejected");
  assert.equal(errors(), 1);
  clock.t += 2 * 60_000;
  deliver(sent[1]!, "rejected");
  assert.equal(errors(), 2);
  assert.ok(c.notes.filter((n) => n[1] !== "error").every((n) => n[1] === "info"));
});

test("S3/S4: no toast without UI, and a throwing ui never escapes", () => {
  const { casey, sent, deliver } = setup();
  const c = ctx();
  casey.command("uno", c);
  const q = ctx({ hasUI: false });
  casey.sessionStart({ reason: "startup" }, q);
  deliver(sent[0]!, "rejected");
  assert.equal(q.notes.length, 0);

  const bad = ctx({
    ui: {
      setStatus() {},
      notify() {
        throw new Error("ui down");
      },
      setWidget() {
        throw new Error("ui down");
      },
    },
  });
  assert.doesNotThrow(() => casey.command("list", bad));
  assert.doesNotThrow(() => casey.command("pause", bad));
  assert.doesNotThrow(() => casey.command("otro", bad));
  assert.doesNotThrow(() => deliver(sent[0]!, "max-attempts"));
});

test("S5: casey-note keeps sendMessage with display and no turn (S7)", () => {
  const { casey } = setup();
  const calls: unknown[][] = [];
  casey.caseyNote("hola", ctx(), (...a: unknown[]) => void calls.push(a));
  assert.deepEqual(calls[0], [{ customType: "casey.note", content: "[Casey] hola", display: true }, { triggerTurn: false }]);
});

test("S4: the widget goes below the editor", () => {
  const { casey } = setup();
  const c = ctx();
  casey.command("revisa", c);
  assert.ok(c.widgetOpts.length > 0);
  assert.ok(c.widgetOpts.every((o) => (o as { placement?: string })?.placement === "belowEditor"));
});

test("S6: /casey resume warns when the pause file cannot be removed", () => {
  const { casey, baseDir } = setup();
  mkdirSync(join(baseDir, "paused"));
  const c = ctx();
  casey.command("resume", c);
  assert.equal(c.notes.length, 1);
  assert.match(c.notes[0]![0], /^Casey: could not resume: /);
  assert.equal(c.notes[0]![1], "warning");
  assert.doesNotMatch(c.notes[0]![0], /was not paused/);
});

test("R3: an outcome for another session does not refresh the last context's widget", () => {
  const { casey, sent, deliver } = setup();
  const a = ctx({}, "sess-a");
  const b = ctx({}, "sess-b");
  casey.command("request a", a);
  casey.command("request b", b); // lastCtx is now b
  const before = b.widgets.length;
  deliver(sent[0]!, "delivered"); // belongs to sess-a
  assert.equal(b.widgets.length, before);
  assert.equal(a.widgets.length, 1);
  deliver(sent[1]!, "delivered"); // sess-b request refreshes b
  assert.equal(b.widgets.length, before + 1);
});

test("S3: the toast throttle boundary is exactly 10 minutes", () => {
  const { casey, sent, deliver, clock } = setup();
  const c = ctx();
  casey.command("uno", c);
  const errors = () => c.notes.filter((n) => n[1] === "error").length;
  deliver(sent[0]!, "rejected");
  clock.t += 10 * 60_000 - 1;
  deliver(sent[0]!, "rejected");
  assert.equal(errors(), 1);
  clock.t += 1;
  deliver(sent[0]!, "rejected");
  assert.equal(errors(), 2);
});

test("S6: skipped automatic events do not consume seq; a request while paused is still sent", () => {
  const { casey, sent } = setup();
  const c = ctx();
  casey.command("pause", c);
  casey.uiPromptStart({ kind: "confirm", title: "a" }, c);
  casey.uiPromptEnd({ kind: "confirm" }, c);
  assert.equal(sent.length, 0);
  casey.command("urgente", c);
  assert.deepEqual(sent.map((e) => [e.type, e.seq]), [["casey.request", 1]]);
  casey.command("resume", c);
  casey.uiPromptStart({ kind: "confirm", title: "a" }, c);
  assert.equal(sent.at(-1)!.seq, 2);
});

test("S2: Spanish aliases parse to the English subcommand but are not completions", () => {
  assert.equal(parseSubcommand("estado"), "status");
  assert.equal(parseSubcommand(" LISTA "), "list");
  assert.equal(parseSubcommand("Pausar"), "pause");
  assert.equal(parseSubcommand("reanudar"), "resume");
  const all = JSON.stringify(completions(""));
  assert.doesNotMatch(all, /estado|lista|pausar|reanudar/i);
  assert.equal(completions("es"), null);
  assert.equal(completions("pau")!.map((i) => i.value).join(), "pause");
});

test("S2: exact-keyword rule holds in both languages: extra words make a request", () => {
  for (const text of ["status of the build?", "estado del build?", "pausar ya", "lista de tareas"]) {
    const { casey, sent } = setup();
    const c = ctx();
    casey.command(text, c);
    assert.equal(sent.length, 1, text);
    assert.equal(sent[0]!.request!.text, text);
  }
});

test("S2: each Spanish alias behaves exactly like its English command (output, pause file, ordering)", () => {
  for (const [en, es] of [["status", "estado"], ["list", "lista"], ["pause", "pausar"], ["resume", "reanudar"]] as const) {
    const run = (word: string) => {
      const clock = { t: Date.parse("2026-06-01T10:00:00.000Z") };
      const { casey, sent, baseDir } = setup({ clock });
      const c = ctx();
      casey.command("uno", c);
      if (en === "resume") casey.command("pause", c);
      c.notes.length = 0;
      casey.command(word, c);
      return { notes: c.notes.map(([m, t]) => [m.replace(/[0-9a-f]{8}/g, "ID"), t]), sent: sent.length, paused: isPaused(baseDir), statuses: c.statuses, widgets: c.widgets.length };
    };
    assert.deepEqual(run(es), run(en), es);
  }
});
