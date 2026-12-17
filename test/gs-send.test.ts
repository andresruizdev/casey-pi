import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { READ_ONLY_COMMANDS, RpcClient } from "../src/gs/rpc.ts";
import { buildMessage } from "../src/gs/write.ts";

const GS = fileURLToPath(new URL("../bin/gs.ts", import.meta.url));
const FAKE = fileURLToPath(new URL("./gs-send-fake-server.ts", import.meta.url));
const ID = "bbbb111122223333";
const SECRET = "sk-ant-api03-AbCdEf123456_-XyZ";
const SETTLE = [{ type: "agent_end" }, { type: "agent_settled" }];

function setup(extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "gs-send-"));
  const fx = join(dir, "fx.json");
  const logPath = join(dir, "log.jsonl");
  writeFileSync(fx, JSON.stringify({ session: { id: ID, state: "idle", title: "T", cwd: "/x" }, afterPrompt: SETTLE, lastText: "done", ...extra }));
  const env = { ...process.env, GS_SERVER_BIN: `${process.execPath} ${FAKE}`, GS_SEND_FIXTURE: fx, GS_FAKE_LOG: logPath, GS_RPC_TIMEOUT_MS: "2000" };
  const log = () => (existsSync(logPath) ? readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const stdin = () => log().filter((x) => x.kind === "stdin").map((x) => JSON.parse(x.line));
  return { env, log, stdin, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function run(env: NodeJS.ProcessEnv, args: string[]) {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const child = spawn(process.execPath, [GS, ...args], { env });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

async function withFake(extra: Record<string, unknown>, fn: (s: ReturnType<typeof setup>) => Promise<void>) {
  const s = setup(extra);
  try {
    await fn(s);
  } finally {
    s.cleanup();
  }
}

const prompts = (s: ReturnType<typeof setup>) => s.stdin().filter((r) => r.type === "prompt");

test("S7: without --confirm it prints what it would send, exits 1 and sends nothing", async () => {
  await withFake({}, async (s) => {
    const r = await run(s.env, ["send", ID, "hola", "Casey"]);
    assert.equal(r.code, 1);
    assert.match(r.out, /\[Casey\] hola Casey/);
    assert.match(r.out, /followUp/);
    assert.match(r.out, new RegExp(ID));
    assert.deepEqual(s.log(), []);
  });
});

test("S7/S8: --confirm sends exactly one prompt with the [Casey] prefix and prints the last text", async () => {
  await withFake({ lastText: `listo ${SECRET}` }, async (s) => {
    const r = await run(s.env, ["send", ID.slice(0, 6), "hola", "mundo", "--confirm"]);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.includes("listo "));
    assert.ok(!r.out.includes(SECRET), "output is redacted");
    const p = prompts(s);
    assert.equal(p.length, 1);
    assert.equal(p[0].message, "[Casey] hola mundo");
    assert.ok(!("streamingBehavior" in p[0]));
    assert.deepEqual(Object.keys(p[0]).sort(), ["id", "message", "type"]);
    assert.deepEqual(s.stdin().map((r) => r.type).filter((t) => t !== "get_state"), ["prompt", "get_last_assistant_text"]);
  });
});

test("S8: followUp by default while streaming; --steer overrides; --follow-up forces it", async () => {
  await withFake({ isStreaming: true }, async (s) => {
    assert.equal((await run(s.env, ["send", ID, "x", "--confirm"])).code, 0);
    assert.equal(prompts(s)[0].streamingBehavior, "followUp");
  });
  await withFake({ isStreaming: true }, async (s) => {
    assert.equal((await run(s.env, ["send", ID, "x", "--steer", "--confirm"])).code, 0);
    assert.equal(prompts(s)[0].streamingBehavior, "steer");
  });
  await withFake({ isStreaming: false }, async (s) => {
    assert.equal((await run(s.env, ["send", ID, "x", "--follow-up", "--confirm"])).code, 0);
    assert.equal(prompts(s)[0].streamingBehavior, "followUp");
  });
  await withFake({}, async (s) => {
    const r = await run(s.env, ["send", ID, "x", "--steer", "--follow-up", "--confirm"]);
    assert.equal(r.code, 1);
    assert.deepEqual(s.log(), []);
  });
});

test("S10: --re builds '[Casey] (re: <id>) text'; an existing prefix is not doubled", async () => {
  assert.equal(buildMessage("hola"), "[Casey] hola");
  assert.equal(buildMessage("[Casey] hola"), "[Casey] hola");
  assert.equal(buildMessage("[Casey] hola", "r1"), "[Casey] (re: r1) hola");
  assert.equal(buildMessage("[Casey]Code hola"), "[Casey] [Casey]Code hola", "prefix removed only as a whole word");
  assert.equal(buildMessage("[Casey Code] hola"), "[Casey] [Casey Code] hola");
  assert.equal(buildMessage("[Casey]", "r1"), "[Casey] (re: r1) ");
  await withFake({}, async (s) => {
    assert.equal((await run(s.env, ["send", ID, "[Casey]", "ya", "--re", "req-42", "--confirm"])).code, 0);
    assert.equal(prompts(s)[0].message, "[Casey] (re: req-42) ya");
  });
});

test("S8: prompt success:false -> exit 3 with the server error", async () => {
  await withFake({ promptResponse: { success: false, error: "session busy" } }, async (s) => {
    const r = await run(s.env, ["send", ID, "x", "--confirm"]);
    assert.equal(r.code, 3);
    assert.match(r.err, /session busy/);
  });
});

test("S8: no agent_settled -> exit 4 after --timeout", async () => {
  await withFake({ afterPrompt: [] }, async (s) => {
    const r = await run(s.env, ["send", ID, "x", "--confirm", "--timeout", "1"]);
    assert.equal(r.code, 4);
    assert.match(r.err, /no agent_settled within/);
  });
});

test("S8: --no-wait returns after the prompt response; --json prints {id,disposition,text}", async () => {
  await withFake({ afterPrompt: [], promptResponse: { success: true, data: { disposition: "queued" } } }, async (s) => {
    const r = await run(s.env, ["send", ID, "x", "--confirm", "--no-wait"]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /queued/);
    assert.deepEqual(s.stdin().map((x) => x.type).filter((t) => t !== "get_state"), ["prompt"]);
  });
  await withFake({ lastText: "hi" }, async (s) => {
    const r = await run(s.env, ["send", ID, "x", "--confirm", "--json"]);
    assert.deepEqual(JSON.parse(r.out), { id: ID, disposition: "started", text: "hi" });
  });
});

test("S9: extension_ui_request is reported as [waiting] and never answered; settle still ends the wait", async () => {
  const afterPrompt = [{ type: "extension_ui_request", id: "u1", method: "confirm", title: `Allow ${SECRET}?` }, ...SETTLE];
  await withFake({ afterPrompt }, async (s) => {
    const r = await run(s.env, ["send", ID, "x", "--confirm"]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /\[waiting\] confirm: Allow /);
    assert.ok(!r.out.includes(SECRET));
    assert.ok(s.log().every((x) => x.kind !== "stdin" || !/extension_ui_response|"answer"/.test(x.line)));
  });
});

test("S9: server closing before settle -> exit 3", async () => {
  await withFake({ afterPrompt: [], closeAfterPrompt: true }, async (s) => {
    const r = await run(s.env, ["send", ID, "x", "--confirm"]);
    assert.equal(r.code, 3);
  });
});

test("S9: unknown session -> exit 2; missing text/id -> exit 1", async () => {
  await withFake({}, async (s) => {
    assert.equal((await run(s.env, ["send", "ffff", "x", "--confirm"])).code, 2);
    assert.equal(prompts(s).length, 0);
    assert.equal((await run(s.env, ["send", ID, "--confirm"])).code, 1);
    assert.equal((await run(s.env, ["send"])).code, 1);
  });
});

test("S9: the read-only allowlist is unchanged and the write path only builds prompt records", async () => {
  assert.deepEqual([...READ_ONLY_COMMANDS].sort(), ["get_entries", "get_last_assistant_text", "get_messages", "get_session_stats", "get_state"]);
  const names = Object.getOwnPropertyNames(RpcClient.prototype);
  assert.ok(!names.some((n) => /ui_response|answer|respond|^write|^raw/i.test(n)));
  const src = readFileSync(fileURLToPath(new URL("../src/gs/send.ts", import.meta.url)), "utf8") + readFileSync(fileURLToPath(new URL("../src/gs/write.ts", import.meta.url)), "utf8");
  assert.ok(!/extension_ui_response/.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")));
  const rpc = new RpcClient({ stdin: null, stdout: null, stderr: null, on() {} } as any);
  await assert.rejects(rpc.request("prompt"), /not allowed/);
});

test("help documents send", async () => {
  const r = await run(process.env, ["--help"]);
  assert.match(r.out, /gs \[options\] send <id>/);
  assert.match(r.out, /--confirm/);
});

test("R4: agent_settled before the prompt response (or before the prompt is sent) does not end the wait", async () => {
  const stale = [{ type: "agent_end" }, { type: "agent_settled" }];
  for (const extra of [{ beforeResponse: stale }, { afterState: stale }]) {
    await withFake({ ...extra, gapMs: 150, staleText: "viejo", lastText: "nuevo" }, async (s) => {
      const r = await run(s.env, ["send", ID, "x", "--confirm", "--timeout", "5"]);
      assert.equal(r.code, 0, r.err);
      assert.equal(r.out.includes("nuevo"), true, r.out);
      assert.ok(!r.out.includes("viejo"), r.out);
    });
  }
});

test("R4: stale settle with no later settle still times out (exit 4)", async () => {
  await withFake({ beforeResponse: SETTLE, afterPrompt: [] }, async (s) => {
    const r = await run(s.env, ["send", ID, "x", "--confirm", "--timeout", "1"]);
    assert.equal(r.code, 4);
  });
});

test("R4: accepted prompt then settle timeout -> says it WAS delivered and not to resend (text and --json)", async () => {
  await withFake({ afterPrompt: [] }, async (s) => {
    const r = await run(s.env, ["send", ID, "x", "--confirm", "--timeout", "1"]);
    assert.equal(r.code, 4);
    assert.match(r.err, /delivered \(disposition: started\) but no agent_settled within 1 s; do not resend/);
    assert.ok(r.err.includes(ID));
    assert.equal(prompts(s).length, 1);
  });
  await withFake({ afterPrompt: [] }, async (s) => {
    const r = await run(s.env, ["send", ID, "x", "--confirm", "--timeout", "1", "--json"]);
    assert.equal(r.code, 4);
    const o = JSON.parse(r.out);
    assert.deepEqual({ ...o, error: typeof o.error }, { id: ID, disposition: "started", delivered: true, settled: false, error: "string" });
    assert.match(o.error, /do not resend/);
    assert.match(r.err, /do not resend/);
  });
});

test("R4: accepted prompt then server closes before settle -> exit 3, delivered, do not resend (text and --json)", async () => {
  await withFake({ afterPrompt: [], closeAfterPrompt: true }, async (s) => {
    const r = await run(s.env, ["send", ID, "x", "--confirm"]);
    assert.equal(r.code, 3);
    assert.match(r.err, /delivered \(disposition: started\).*closed.*do not resend/);
  });
  await withFake({ afterPrompt: [], closeAfterPrompt: true }, async (s) => {
    const r = await run(s.env, ["send", ID, "x", "--confirm", "--json"]);
    assert.equal(r.code, 3);
    const o = JSON.parse(r.out);
    assert.equal(o.delivered, true);
    assert.equal(o.settled, false);
    assert.equal(o.id, ID);
    assert.equal(o.disposition, "started");
    assert.match(o.error, /do not resend/);
  });
});

test("R3: --timeout must be an integer 1..86400; usage error before contacting the server", async () => {
  for (const bad of ["0", "-1", "0.3", "1.5", "86401", "1e9", "abc", "Infinity", "1e400", "0x10"]) {
    await withFake({}, async (s) => {
      const r = await run(s.env, ["send", ID, "x", "--confirm", "--timeout", bad]);
      assert.equal(r.code, 1, `${bad}: ${r.err}`);
      assert.match(r.err, /--timeout/);
      assert.deepEqual(s.log(), [], bad);
    });
  }
  for (const ok of ["1", "86400"]) {
    await withFake({}, async (s) => {
      assert.equal((await run(s.env, ["send", ID, "x", "--confirm", "--timeout", ok])).code, 0);
    });
  }
});
