import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const GS = fileURLToPath(new URL("../bin/gs.ts", import.meta.url));
const FAKE = fileURLToPath(new URL("./gs-tail-fake-server.ts", import.meta.url));
const ID = "aaaa111122223333";
const SECRET = "sk-ant-api03-AbCdEf123456_-XyZ";
const events = [
  { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Hello wor" } },
  { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: `ld\nkey ${SECRET}` } },
  { type: "tool_execution_start", toolName: "bash", args: { command: `echo ${SECRET}` } },
  { type: "tool_execution_end", toolName: "bash", isError: false, durationMs: 12, result: { content: [{ type: "text", text: `out ${SECRET}` }] } },
  { type: "extension_ui_request", id: "u1", method: "confirm", title: `Allow ${SECRET}?` },
  { type: "extension_ui_request", id: "u2", method: "notify", message: "fyi" },
  { type: "agent_end" },
  { type: "agent_settled" },
];

function setup(extra: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), "gs-tail-"));
  const fx = join(dir, "fx.json");
  const logPath = join(dir, "log.jsonl");
  writeFileSync(fx, JSON.stringify({ session: { id: ID, state: "working", title: "T", cwd: "/x" }, events, ...extra }));
  const env = { ...process.env, GS_SERVER_BIN: `${process.execPath} ${FAKE}`, GS_TAIL_FIXTURE: fx, GS_FAKE_LOG: logPath, GS_RPC_TIMEOUT_MS: "2000" };
  const log = () => (existsSync(logPath) ? readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { env, log, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function run(env: NodeJS.ProcessEnv, args: string[], opts: { sigintWhen?: RegExp } = {}) {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const child = spawn(process.execPath, [GS, ...args], { env });
    let out = "";
    let err = "";
    let sent = false;
    child.stdout.on("data", (d) => {
      out += d;
      if (opts.sigintWhen && !sent && opts.sigintWhen.test(out)) {
        sent = true;
        child.kill("SIGINT");
      }
    });
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

const neverAnswers = (log: Array<Record<string, any>>) => {
  assert.ok(log.every((x) => x.kind !== "stdin" || !/extension_ui_response|answer/.test(x.line)));
  assert.deepEqual(log.filter((x) => x.kind === "stdin").map((x) => JSON.parse(x.line).type).filter((t) => t !== "get_state"), []);
};

test("gs tail prints coalesced redacted events, reports the dialog, and exits 0 on Ctrl+C", async () => {
  const f = setup({});
  try {
    const r = await run(f.env, ["tail", ID], { sigintWhen: /\[agent_settled\]/ });
    assert.equal(r.code, 0, r.err);
    const lines = r.out.trimEnd().split("\n");
    assert.deepEqual(lines, [
      "Hello world",
      "key [REDACTED]",
      "[tool] bash: echo [REDACTED]",
      "[tool] bash ok 12ms: out [REDACTED]",
      "[waiting] confirm: Allow [REDACTED]?",
      "[agent_end]",
      "[agent_settled]",
    ]);
    assert.ok(!r.out.includes("sk-ant"));
    neverAnswers(f.log());
    assert.ok(f.log().some((x) => x.kind === "stdin-end"), "detached by ending stdin");
  } finally {
    f.cleanup();
  }
});

test("gs tail --json prints one redacted object per event and never answers", async () => {
  const f = setup({});
  try {
    const r = await run(f.env, ["tail", ID, "--json"], { sigintWhen: /agent_settled/ });
    assert.equal(r.code, 0, r.err);
    const objs = r.out.trimEnd().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(objs.map((o) => o.type), ["assistant_text", "assistant_text", "tool_start", "tool_end", "waiting", "agent_end", "agent_settled"]);
    assert.deepEqual(objs[4], { type: "waiting", kind: "confirm", title: "Allow [REDACTED]?" });
    assert.ok(!r.out.includes("sk-ant"));
    neverAnswers(f.log());
  } finally {
    f.cleanup();
  }
});

test("gs tail exits 3 when the server closes the stream", async () => {
  const f = setup({ exitCode: 1, stderr: "boom\n" });
  try {
    const r = await run(f.env, ["tail", ID]);
    assert.equal(r.code, 3);
    assert.match(r.err, /server closed the connection/);
    assert.match(r.out, /\[agent_settled\]/);
    neverAnswers(f.log());
  } finally {
    f.cleanup();
  }
});

test("gs tail exits 3 when the server denies, 2 for unknown id, 1 for usage", async () => {
  const f = setup({ exitCode: 126, events: [] });
  try {
    assert.equal((await run(f.env, ["tail", ID])).code, 3);
    assert.equal((await run(f.env, ["tail", "zzzz"])).code, 2);
    assert.equal((await run(f.env, ["tail"])).code, 1);
    assert.equal((await run(f.env, ["tail", ID, "--bogus"])).code, 1);
  } finally {
    f.cleanup();
  }
});
