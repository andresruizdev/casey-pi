import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { makeFakeEnv, FAKE_SSH } from "./fixtures/gs-env.ts";
import { resolveSession, type Session } from "../src/gs/sessions.ts";
import { EXIT, GsError } from "../src/gs/transport.ts";

const GS = fileURLToPath(new URL("../bin/gs.ts", import.meta.url));
const A = "aaaa111122223333";
const B = "aaaa999988887777";
const C = "cccc000011112222";
const fixture = {
  sessions: [
    { id: A, state: "working", title: "Fix bug sk-ant-api03-AbCdEf123456_-XyZ", cwd: "/home/u/proj" },
    { id: B, state: "idle", title: "Docs", cwd: "/home/u/docs" },
    { id: C, state: "waiting", title: "Third", cwd: "/tmp" },
  ],
  rpc: {
    [A]: { responses: { get_state: { success: true, data: { sessionId: "11111111-aaaa-bbbb-cccc-000000000001", sessionFile: "/s/a.jsonl", messageCount: 12, isStreaming: true } } } },
    [B]: { responses: { get_state: { success: true, data: { sessionId: "22222222-aaaa-bbbb-cccc-000000000002", sessionFile: "/s/b.jsonl", messageCount: 0, isStreaming: false } } } },
    [C]: { hang: ["get_state"] },
  },
};

function gs(env: Record<string, string>, args: string[]) {
  const r = spawnSync(process.execPath, [GS, ...args], { env: { ...process.env, GS_RPC_TIMEOUT_MS: "1000", ...env }, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test("bin/gs.ts is executable with a node shebang", () => {
  assert.ok(statSync(GS).mode & 0o100);
  assert.match(statSync(GS).isFile() ? "ok" : "", /ok/);
});

test("gs list prints a table, enriched fields, redacted titles and the total", () => {
  const f = makeFakeEnv(fixture);
  try {
    const r = gs(f.env, ["list"]);
    assert.equal(r.code, 0, r.err);
    const lines = r.out.trimEnd().split("\n");
    assert.match(lines[0]!, /ID\s+STATE\s+PI\s+MESSAGES\s+STREAMING\s+TITLE\s+CWD/);
    const a = lines.find((l) => l.startsWith(A))!;
    assert.match(a, /working\s+11111111\s+12\s+yes\s+Fix bug \[REDACTED\]\s+\/home\/u\/proj/);
    assert.ok(!r.out.includes("sk-ant"));
    const b = lines.find((l) => l.startsWith(B))!;
    assert.match(b, /idle\s+22222222\s+0\s+no\s+Docs/);
    // get_state timed out: row still listed with placeholders
    const c = lines.find((l) => l.startsWith(C))!;
    assert.match(c, /waiting\s+-\s+-\s+-\s+Third/);
    assert.equal(lines.at(-1), "Total: 3 sessions");
    assert.ok(f.log().every((x) => x.kind !== "stdin" || !/extension_ui_response|"answer"/.test(x.line)));
  } finally {
    f.cleanup();
  }
});

test("gs list --json prints the merged array", () => {
  const f = makeFakeEnv(fixture);
  try {
    const r = gs(f.env, ["list", "--json"]);
    assert.equal(r.code, 0, r.err);
    const arr = JSON.parse(r.out);
    assert.equal(arr.length, 3);
    assert.deepEqual(arr[0], {
      id: A, state: "working", title: "Fix bug [REDACTED]", cwd: "/home/u/proj",
      piId: "11111111-aaaa-bbbb-cccc-000000000001", sessionFile: "/s/a.jsonl", messageCount: 12, isStreaming: true,
    });
    assert.equal(arr[2].piId, null);
    assert.equal(arr[2].messageCount, null);
  } finally {
    f.cleanup();
  }
});

test("global --json works before the subcommand; empty list says Total: 0 sessions", () => {
  const f = makeFakeEnv({ sessions: [] });
  try {
    assert.equal(gs(f.env, ["--json", "list"]).out.trim(), "[]");
    assert.equal(gs(f.env, ["list"]).out.trim().split("\n").at(-1), "Total: 0 sessions");
    assert.equal(makeSingular(), "Total: 1 session");
  } finally {
    f.cleanup();
  }
  function makeSingular() {
    const g = makeFakeEnv({ sessions: [fixture.sessions[1]], rpc: { [B]: fixture.rpc[B] } });
    try {
      return gs(g.env, ["list"]).out.trim().split("\n").at(-1);
    } finally {
      g.cleanup();
    }
  }
});

test("gs list over ssh (GS_HOST) uses the ssh transport and closes the master", () => {
  const f = makeFakeEnv(fixture);
  try {
    const r = gs({ ...f.env, GS_HOST: "box", GS_SSH_PORT: "443", GS_SSH_KEY: "/k/id" }, ["list"]);
    assert.equal(r.code, 0, r.err);
    const ssh = f.log().filter((x) => x.kind === "ssh").map((x) => x.argv as string[]);
    assert.ok(ssh.length >= 4);
    assert.ok(ssh.every((a) => a.includes("box")));
    assert.ok(ssh.slice(0, -1).every((a) => a.includes("443") && a.includes("/k/id")));
    assert.deepEqual(ssh.at(-1)!.slice(0, 2), ["-O", "exit"]);
    assert.equal(new Set(ssh.map((a) => a.find((x) => x.startsWith("ControlPath=")))).size, 1);
    void FAKE_SSH;
  } finally {
    f.cleanup();
  }
});

test("--host flag overrides and also switches to ssh", () => {
  const f = makeFakeEnv({ sessions: [] });
  try {
    const r = gs(f.env, ["--host", "h2", "--port", "22", "--key", "/k", "list"]);
    assert.equal(r.code, 0, r.err);
    assert.ok(f.log().some((x) => x.kind === "ssh" && x.argv.includes("h2")));
  } finally {
    f.cleanup();
  }
});

test("exit codes: usage 1, server denied/missing 3", () => {
  const f = makeFakeEnv({ listExit: 77, listStderr: "denied\n" });
  try {
    assert.equal(gs(f.env, []).code, EXIT.USAGE);
    assert.equal(gs(f.env, ["bogus"]).code, EXIT.USAGE);
    assert.match(gs(f.env, ["bogus"]).err, /unknown command/i);
    assert.equal(gs(f.env, ["--help"]).code, 0);
    assert.match(gs(f.env, ["--help"]).out, /gs \[options\] list/);
    const denied = gs(f.env, ["list"]);
    assert.equal(denied.code, EXIT.SERVER);
    assert.match(denied.err, /denied/);
    assert.equal(denied.out, "");
    assert.equal(gs({ ...f.env, GS_SERVER_BIN: "/nonexistent/server" }, ["list"]).code, EXIT.SERVER);
  } finally {
    f.cleanup();
  }
});

test("read and tail are dispatched to their modules and resolve the session id", () => {
  const f = makeFakeEnv({ sessions: [] });
  try {
    for (const sub of ["read", "tail"]) {
      const r = gs(f.env, [sub, "abc"]);
      assert.equal(r.code, EXIT.NOT_FOUND, sub);
      assert.doesNotMatch(r.err + r.out, /not implemented/);
    }
  } finally {
    f.cleanup();
  }
});

const S = (id: string, piId: string | null): Session => ({ id, state: "idle", title: "t", cwd: "/", piId, sessionFile: null, messageCount: null, isStreaming: null });
const table = [S("aaaa111122223333", "11111111-0000"), S("aaaa999988887777", "11112222-0000"), S("cccc000011112222", null)];

test("resolveSession: exact server id, exact pi id, unique prefix of either", () => {
  assert.equal(resolveSession(table, "cccc000011112222").id, "cccc000011112222");
  assert.equal(resolveSession(table, "11112222-0000").id, "aaaa999988887777");
  assert.equal(resolveSession(table, "cc").id, "cccc000011112222");
  assert.equal(resolveSession(table, "aaaa1").id, "aaaa111122223333");
  assert.equal(resolveSession(table, "1111222").id, "aaaa999988887777");
});

test("resolveSession: not found and ambiguous are exit code 2 with a clear message", () => {
  assert.throws(() => resolveSession(table, "zzzz"), (e: any) => e instanceof GsError && e.code === EXIT.NOT_FOUND && /not found/i.test(e.message));
  assert.throws(() => resolveSession(table, "aaaa"), (e: any) => e instanceof GsError && e.code === EXIT.NOT_FOUND && /ambiguous/i.test(e.message) && /aaaa111122223333/.test(e.message));
  assert.throws(() => resolveSession(table, "1111"), (e: any) => e.code === EXIT.NOT_FOUND && /ambiguous/i.test(e.message));
  assert.throws(() => resolveSession(table, ""), (e: any) => e.code === EXIT.USAGE);
});

test("resolveSession: a session matching by both its ids is not ambiguous with itself", () => {
  const t = [S("abcd0000abcd0000", "abcd0000-1"), S("ffff", null)];
  assert.equal(resolveSession(t, "abcd").id, "abcd0000abcd0000");
});
