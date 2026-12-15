import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { sign, signedHeaders, verify } from "../src/sign.ts";

const secret = "test-secret";
const body = JSON.stringify({ schema: "casey.event/1", id: "e1" });

test("sign is HMAC-SHA256 over timestamp + '.' + body, prefixed sha256=", () => {
  const expected = createHmac("sha256", secret).update(`1700000000.${body}`).digest("hex");
  assert.equal(sign(secret, "1700000000", body), `sha256=${expected}`);
});

test("signedHeaders carries the three X-Casey headers and never the secret", () => {
  const headers = signedHeaders(secret, "e1", body, 1_700_000_000_000);
  assert.equal(headers["X-Casey-Timestamp"], "1700000000");
  assert.equal(headers["X-Casey-Event-Id"], "e1");
  assert.equal(headers["X-Casey-Signature"], sign(secret, "1700000000", body));
  assert.equal(headers["Content-Type"], "application/json");
  assert.ok(!JSON.stringify(headers).includes(secret));
});

test("verify accepts a fresh valid signature", () => {
  const headers = signedHeaders(secret, "e1", body, 1_700_000_000_000);
  assert.deepEqual(verify(secret, headers, body, 1_700_000_010_000), { ok: true });
});

test("verify rejects a tampered body, a wrong secret and a malformed signature", () => {
  const headers = signedHeaders(secret, "e1", body, 1_700_000_000_000);
  const now = 1_700_000_000_000;
  assert.deepEqual(verify(secret, headers, body + " ", now), { ok: false, reason: "bad-signature" });
  assert.deepEqual(verify("other", headers, body, now), { ok: false, reason: "bad-signature" });
  assert.deepEqual(
    verify(secret, { ...headers, "X-Casey-Signature": "sha256=zz" }, body, now),
    { ok: false, reason: "bad-signature" },
  );
});

test("verify rejects signatures older than 5 minutes and missing headers", () => {
  const headers = signedHeaders(secret, "e1", body, 1_700_000_000_000);
  assert.deepEqual(verify(secret, headers, body, 1_700_000_301_000), { ok: false, reason: "stale" });
  assert.deepEqual(verify(secret, {}, body, 1_700_000_000_000), { ok: false, reason: "missing-headers" });
});
