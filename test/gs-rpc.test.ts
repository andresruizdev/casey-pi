import { test } from "node:test";
import assert from "node:assert/strict";
import { createTransport, GsError, EXIT } from "../src/gs/transport.ts";
import { RpcClient, READ_ONLY_COMMANDS } from "../src/gs/rpc.ts";
import { makeFakeEnv, FAKE_SERVER } from "./fixtures/gs-env.ts";

const ID = "0123456789abcdef";
const STATE = { success: true, data: { sessionId: "pi-1", sessionFile: "/s/a.jsonl", messageCount: 3, isStreaming: false } };

async function withClient(
  fixture: unknown,
  fn: (client: RpcClient, f: ReturnType<typeof makeFakeEnv>) => Promise<void>,
  timeoutMs = 2000,
): Promise<void> {
  const f = makeFakeEnv(fixture);
  try {
    Object.assign(process.env, f.env);
    const t = createTransport({ serverBin: `${process.execPath} ${FAKE_SERVER}` });
    const client = new RpcClient(t.rpc(ID), { timeoutMs });
    try {
      await fn(client, f);
    } finally {
      await client.close();
    }
  } finally {
    f.cleanup();
  }
}

test("the allowlist is exactly the five read-only commands and is frozen", () => {
  assert.deepEqual([...READ_ONLY_COMMANDS].sort(), ["get_entries", "get_last_assistant_text", "get_messages", "get_session_stats", "get_state"]);
  assert.ok(Object.isFrozen(READ_ONLY_COMMANDS));
});

test("request writes JSONL with an id and resolves with the response data", async () => {
  await withClient({ rpc: { [ID]: { responses: { get_state: STATE } } } }, async (client, f) => {
    const data = await client.request("get_state");
    assert.deepEqual(data, STATE.data);
    const sent = f.log().filter((r) => r.kind === "stdin").map((r) => JSON.parse(r.line));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, "get_state");
    assert.equal(typeof sent[0].id, "string");
  });
});

test("concurrent requests are correlated by id", async () => {
  await withClient(
    { rpc: { [ID]: { responses: { get_state: STATE, get_messages: { success: true, data: { messages: [] } } } } } },
    async (client) => {
      const [a, b] = await Promise.all([client.request("get_messages"), client.request("get_state")]);
      assert.deepEqual(a, { messages: [] });
      assert.deepEqual(b, STATE.data);
    },
  );
});

test("any command outside the allowlist throws before anything is written", async () => {
  await withClient({ rpc: { [ID]: {} } }, async (client, f) => {
    for (const cmd of ["extension_ui_response", "answer", "prompt", "steer", "abort", "bash", "set_model", "", "get_state "]) {
      await assert.rejects(client.request(cmd), (e: any) => e instanceof GsError && e.code === EXIT.USAGE, cmd);
    }
    assert.equal(f.log().filter((r) => r.kind === "stdin").length, 0);
  });
});

test("extra params cannot override the command type or id", async () => {
  await withClient({ rpc: { [ID]: { responses: { get_state: STATE } } } }, async (client, f) => {
    await client.request("get_state", { type: "extension_ui_response", id: "forced" });
    const sent = f.log().filter((r) => r.kind === "stdin").map((r) => JSON.parse(r.line));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, "get_state");
    assert.notEqual(sent[0].id, "forced");
  });
});

test("the client exposes no raw write path (structurally cannot send extension_ui_response/answer)", () => {
  const names = Object.getOwnPropertyNames(RpcClient.prototype);
  for (const n of names) assert.ok(!/^(write|send|raw|answer|respond)/i.test(n), `unexpected public method ${n}`);
  assert.ok(!names.some((n) => /ui_response|answer/i.test(n)));
});

test("a request that gets no answer times out with exit code 4", async () => {
  await withClient({ rpc: { [ID]: { hang: ["get_state"] } } }, async (client) => {
    await assert.rejects(client.request("get_state"), (e: any) => e instanceof GsError && e.code === EXIT.TIMEOUT);
  }, 150);
});

test("success:false responses map to exit code 3", async () => {
  await withClient({ rpc: { [ID]: { responses: { get_state: { success: false, error: "nope" } } } } }, async (client) => {
    await assert.rejects(client.request("get_state"), (e: any) => e instanceof GsError && e.code === EXIT.SERVER && /nope/.test(e.message));
  });
});

test("the server dying mid-request maps to exit code 3", async () => {
  await withClient({ rpc: { [ID]: { hang: ["get_state"], exitAfterRequests: 1 } } }, async (client) => {
    await assert.rejects(client.request("get_state"), (e: any) => e instanceof GsError && e.code === EXIT.SERVER);
  });
});

test("non-response records go to the event stream; ui requests are never answered", async () => {
  const events = [
    { type: "extension_ui_request", id: "u1", method: "confirm", title: "Approve?" },
    { type: "message_update", text: "hi" },
  ];
  await withClient({ rpc: { [ID]: { events, responses: { get_state: STATE } } } }, async (client, f) => {
    const seen: any[] = [];
    client.on("event", (r) => seen.push(r));
    await client.request("get_state");
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(seen, events);
    const sent = f.log().filter((r) => r.kind === "stdin").map((r) => r.line as string);
    assert.ok(sent.every((l) => !/extension_ui_response|"answer"/.test(l)));
  });
});

test("close() detaches by ending stdin", async () => {
  const f = makeFakeEnv({ rpc: { [ID]: {} } });
  try {
    Object.assign(process.env, f.env);
    const t = createTransport({ serverBin: `${process.execPath} ${FAKE_SERVER}` });
    const client = new RpcClient(t.rpc(ID), { timeoutMs: 1000 });
    await client.close();
    assert.ok(f.log().some((r) => r.kind === "stdin-end"));
  } finally {
    f.cleanup();
  }
});
