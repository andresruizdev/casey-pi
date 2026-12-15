import { test } from "node:test";
import assert from "node:assert/strict";
import { signedHeaders } from "../src/sign.ts";
import { startReceiver } from "../scripts/receiver.ts";

const SECRET = "receiver-secret";

async function post(port: number, body: string, headers: Record<string, string>) {
  const res = await fetch(`http://127.0.0.1:${port}/hook`, { method: "POST", headers, body });
  return { status: res.status, text: await res.text() };
}

test("S12: dedupes on the signed body id, not on the unsigned X-Casey-Event-Id header", async () => {
  const r = await startReceiver({ secret: SECRET });
  try {
    const body = JSON.stringify({ id: "evt-1", type: "session.settled" });
    assert.deepEqual(await post(r.port, body, signedHeaders(SECRET, "hdr-a", body)), { status: 200, text: "ok" });
    assert.deepEqual(await post(r.port, body, signedHeaders(SECRET, "hdr-b", body)), { status: 200, text: "duplicate" });
    assert.equal(r.accepted.length, 1);
    const other = JSON.stringify({ id: "evt-2", type: "session.settled" });
    assert.equal((await post(r.port, other, signedHeaders(SECRET, "hdr-a", other))).text, "ok");
    assert.equal(r.accepted.length, 2);
  } finally {
    await r.close();
  }
});

test("S12: a signed body that is not valid JSON or has no string id gets 400 and is not stored", async () => {
  const r = await startReceiver({ secret: SECRET });
  try {
    for (const body of ["{ not json", "[1,2]", JSON.stringify({ type: "x" }), JSON.stringify({ id: 5 })]) {
      const res = await post(r.port, body, signedHeaders(SECRET, "hdr", body));
      assert.equal(res.status, 400, body);
    }
    assert.equal(r.accepted.length, 0);
    assert.equal(r.rejected.length, 0, "signature was valid");
  } finally {
    await r.close();
  }
});

test("S12: a bad signature is still 401", async () => {
  const r = await startReceiver({ secret: SECRET });
  try {
    const body = JSON.stringify({ id: "evt-1" });
    assert.equal((await post(r.port, body, signedHeaders("wrong", "hdr", body))).status, 401);
  } finally {
    await r.close();
  }
});
