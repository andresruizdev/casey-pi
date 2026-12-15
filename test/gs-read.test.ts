import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeFakeEnv } from "./fixtures/gs-env.ts";

const GS = fileURLToPath(new URL("../bin/gs.ts", import.meta.url));
const A = "aaaa111122223333";
const PI = "11111111-aaaa-bbbb-cccc-000000000001";
const KEY = "sk-ant-api03-AbCdEf123456_-XyZ";

const text = (t: string) => ({ type: "text", text: t });
const messages: any[] = [
  { role: "user", content: "hello there", timestamp: 1 },
  {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "SECRET-THOUGHT" },
      text("I will read the file."),
      { type: "toolCall", id: "t1", name: "read", arguments: { path: "/etc/hosts", note: KEY } },
    ],
  },
  { role: "toolResult", toolCallId: "t1", toolName: "read", isError: false, content: [text(`line1 ${KEY}\n` + "x".repeat(500))], timestamp: 3 },
  { role: "assistant", content: [text("Done.")] },
  { role: "user", content: [text("array user text")], timestamp: 5 },
];
const many: any[] = Array.from({ length: 30 }, (_, i) => ({ role: "user", content: `msg-${i}`, timestamp: i }));

function fixture(msgs: any[]) {
  return {
    sessions: [{ id: A, state: "idle", title: "T", cwd: "/p" }],
    rpc: {
      [A]: {
        responses: {
          get_state: { success: true, data: { sessionId: PI, sessionFile: "/s/a.jsonl", messageCount: msgs.length, isStreaming: false } },
          get_messages: { success: true, data: { messages: msgs } },
          get_last_assistant_text: { success: true, data: { text: `final ${KEY}` } },
        },
      },
    },
  };
}

function run(msgs: any[], args: string[]) {
  const f = makeFakeEnv(fixture(msgs));
  try {
    const r = spawnSync(process.execPath, [GS, ...args], { env: { ...process.env, GS_RPC_TIMEOUT_MS: "1000", ...f.env }, encoding: "utf8" });
    const sent = f.log().filter((x) => x.kind === "stdin").map((x) => JSON.parse(x.line).type);
    return { code: r.status, out: r.stdout, err: r.stderr, sent };
  } finally {
    f.cleanup();
  }
}

test("gs read redacts before clipping, so a secret cut by a limit never leaks partially", () => {
  const TOKEN = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
  const msgs: any[] = [
    {
      role: "assistant",
      content: [
        text(`${"x".repeat(990)} ${TOKEN}`),
        { type: "toolCall", id: "t1", name: "bash", arguments: { command: `${"y".repeat(100)} ${TOKEN}` } },
      ],
    },
    { role: "toolResult", toolCallId: "t1", toolName: "bash", isError: false, content: [text(`${"z".repeat(100)} ${TOKEN}`)] },
  ];
  const r = run(msgs, ["read", A]);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.out, /ghp_/);
  const j = run(msgs, ["read", A, "--json"]);
  assert.doesNotMatch(j.out, /ghp_/);
});

test("gs read formats turns, summarizes tools, skips thinking, redacts", () => {
  const r = run(messages, ["read", A]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^user: hello there$/m);
  assert.match(r.out, /^assistant: I will read the file\.$/m);
  assert.match(r.out, /^ {2}→ read .*\/etc\/hosts/m);
  assert.match(r.out, /^ {2}← read ok: line1 \[REDACTED\]/m);
  assert.match(r.out, /^assistant: Done\.$/m);
  assert.match(r.out, /^user: array user text$/m);
  assert.ok(!r.out.includes("SECRET-THOUGHT"));
  assert.ok(!r.out.includes("sk-ant"));
  assert.ok(!r.out.includes("x".repeat(300)), "tool output is summarized");
  assert.ok(r.sent.every((t) => ["get_messages", "get_last_assistant_text", "get_state"].includes(t)));
  assert.ok(r.sent.includes("get_messages"));
});

test("gs read resolves pi id and unique prefix; unknown id exits 2", () => {
  assert.equal(run(messages, ["read", PI]).code, 0);
  assert.equal(run(messages, ["read", "aaaa1"]).code, 0);
  const r = run(messages, ["read", "zzzz"]);
  assert.equal(r.code, 2);
  assert.ok(!r.sent.includes("get_messages"));
});

test("gs read without id is a usage error", () => {
  const r = run(messages, ["read"]);
  assert.equal(r.code, 1);
  assert.ok(!r.sent.includes("get_messages"));
});

test("default shows last 20 turns; --last N overrides; --full shows all", () => {
  const def = run(many, ["read", A]).out.trimEnd().split("\n");
  assert.equal(def.filter((l) => l.startsWith("user:")).length, 20);
  assert.ok(def.some((l) => l === "user: msg-29") && def.some((l) => l === "user: msg-10") && !def.includes("user: msg-9"));
  const last3 = run(many, ["read", A, "--last", "3"]).out;
  assert.deepEqual(last3.match(/msg-\d+/g), ["msg-27", "msg-28", "msg-29"]);
  const full = run(many, ["read", A, "--full"]).out;
  assert.equal(full.match(/msg-\d+/g)!.length, 30);
});

test("invalid --last is a usage error", () => {
  for (const v of ["0", "abc", "-1"]) assert.equal(run(many, ["read", A, "--last", v]).code, 1, v);
  assert.equal(run(many, ["read", A, "--last"]).code, 1);
});

test("--full prints full text and tool output (still redacted)", () => {
  const r = run(messages, ["read", A, "--full"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes("x".repeat(500)));
  assert.ok(!r.out.includes("sk-ant"));
  assert.ok(!r.out.includes("SECRET-THOUGHT"));
});

test("--last-text sends only get_last_assistant_text and redacts", () => {
  const r = run(messages, ["read", A, "--last-text"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "final [REDACTED]\n");
  assert.ok(!r.sent.includes("get_messages"));
  assert.ok(r.sent.every((t) => ["get_last_assistant_text", "get_state"].includes(t)));
});

test("--json prints the same selection as structured data", () => {
  const r = run(messages, ["read", A, "--last", "2", "--json"]);
  assert.equal(r.code, 0, r.err);
  const j = JSON.parse(r.out);
  assert.equal(j.id, A);
  assert.equal(j.messages.length, 2);
  assert.deepEqual(j.messages.map((m: any) => m.role), ["assistant", "user"]);
  assert.equal(j.messages[0].text, "Done.");
  const all = JSON.parse(run(messages, ["read", A, "--json"]).out);
  assert.equal(all.messages[1].toolCalls[0].name, "read");
  assert.equal(all.messages[2].role, "toolResult");
  assert.ok(!JSON.stringify(all).includes("sk-ant") && !JSON.stringify(all).includes("SECRET-THOUGHT"));
  const lt = JSON.parse(run(messages, ["read", A, "--last-text", "--json"]).out);
  assert.deepEqual(lt, { id: A, text: "final [REDACTED]" });
});

test("gs read never sends extension_ui_response or answer", () => {
  const f = makeFakeEnv(fixture(messages));
  try {
    spawnSync(process.execPath, [GS, "read", A, "--full"], { env: { ...process.env, ...f.env }, encoding: "utf8" });
    const lines = f.log().filter((x) => x.kind === "stdin").map((x) => x.line);
    assert.ok(lines.length > 0);
    assert.ok(lines.every((l) => !/extension_ui_response|"answer"/.test(l)));
  } finally {
    f.cleanup();
  }
});
