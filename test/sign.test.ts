import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { sign, signedHeaders, verify } from "../src/sign.ts";

const secret = "test-secret";
const body = JSON.stringify({ schema: "casey.event/1", id: "e1" });
const hmac = (ts: string, raw = body, key = secret) => createHmac("sha256", key).update(`${ts}.${raw}`).digest("hex");

test("sign returns t=<timestamp>,v1=<HMAC-SHA256 hex of timestamp + '.' + body>", () => {
  assert.equal(sign(secret, "1700000000", body), `t=1700000000,v1=${hmac("1700000000")}`);
});

test("signedHeaders carries the X-Casey headers, t matches X-Casey-Timestamp, never the secret", () => {
  const headers = signedHeaders(secret, "e1", body, 1_700_000_000_000);
  assert.equal(headers["X-Casey-Timestamp"], "1700000000");
  assert.equal(headers["X-Casey-Event-Id"], "e1");
  assert.equal(headers["X-Casey-Signature"], `t=1700000000,v1=${hmac("1700000000")}`);
  assert.equal(headers["Content-Type"], "application/json");
  assert.ok(!JSON.stringify(headers).includes(secret));
});

test("verify accepts a fresh valid signature", () => {
  const headers = signedHeaders(secret, "e1", body, 1_700_000_000_000);
  assert.deepEqual(verify(secret, headers, body, 1_700_000_010_000), { ok: true });
});

test("verify reads t and v1 from X-Casey-Signature alone, in any order and with spaces", () => {
  const sig = `v1=${hmac("1700000000")}, t=1700000000`;
  assert.deepEqual(verify(secret, { "x-casey-signature": sig }, body, 1_700_000_000_000), { ok: true });
});

test("verify takes the time window from t, not from X-Casey-Timestamp", () => {
  const headers = { "X-Casey-Signature": `t=1700000000,v1=${hmac("1700000000")}`, "X-Casey-Timestamp": "1800000000" };
  assert.deepEqual(verify(secret, headers, body, 1_700_000_010_000), { ok: true });
  const stale = { "X-Casey-Signature": `t=1700000000,v1=${hmac("1700000000")}`, "X-Casey-Timestamp": "1700000300" };
  assert.deepEqual(verify(secret, stale, body, 1_700_000_301_000), { ok: false, reason: "stale" });
});

test("verify rejects a tampered body, a wrong secret, a changed t and malformed signatures", () => {
  const headers = signedHeaders(secret, "e1", body, 1_700_000_000_000);
  const now = 1_700_000_000_000;
  const bad = { ok: false, reason: "bad-signature" };
  assert.deepEqual(verify(secret, headers, body + " ", now), bad);
  assert.deepEqual(verify("other", headers, body, now), bad);
  assert.deepEqual(verify(secret, { "X-Casey-Signature": `t=1700000001,v1=${hmac("1700000000")}` }, body, now), bad);
  assert.deepEqual(verify(secret, { "X-Casey-Signature": "t=1700000000,v1=zz" }, body, now), bad);
  assert.deepEqual(verify(secret, { "X-Casey-Signature": `sha256=${hmac("1700000000")}` }, body, now), {
    ok: false,
    reason: "missing-headers",
  });
});

test("verify rejects signatures older than 5 minutes and missing headers", () => {
  const headers = signedHeaders(secret, "e1", body, 1_700_000_000_000);
  assert.deepEqual(verify(secret, headers, body, 1_700_000_301_000), { ok: false, reason: "stale" });
  assert.deepEqual(verify(secret, {}, body, 1_700_000_000_000), { ok: false, reason: "missing-headers" });
});
