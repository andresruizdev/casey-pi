import { test } from "node:test";
import assert from "node:assert/strict";
import { redact, REDACTED } from "../src/redact.ts";

test("redacts Anthropic keys", () => {
  assert.equal(redact("key sk-ant-api03-AbCdEf123456_-XyZ done"), `key ${REDACTED} done`);
});

test("redacts GitHub tokens", () => {
  assert.equal(redact("token ghp_abcdefghijklmnopqrstuvwxyz0123456789"), `token ${REDACTED}`);
  assert.equal(redact("github_pat_11ABCDEFG0123456789_abcdefghijklmnop"), REDACTED);
});

test("redacts AWS access key ids", () => {
  assert.equal(redact("aws AKIAIOSFODNN7EXAMPLE x"), `aws ${REDACTED} x`);
});

test("redacts Bearer tokens but keeps the scheme", () => {
  assert.equal(redact("Authorization: Bearer abc.def-ghi_123"), `Authorization: Bearer ${REDACTED}`);
});

test("redacts private key blocks, including truncated ones", () => {
  const block = "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAAB3Nza\nC1yc2E\n-----END OPENSSH PRIVATE KEY-----";
  assert.equal(redact(`before ${block} after`), `before ${REDACTED} after`);
  assert.equal(redact("x -----BEGIN RSA PRIVATE KEY-----\nMIIEow"), `x ${REDACTED}`);
});

test("redacts .env style assignments", () => {
  assert.equal(
    redact("DATABASE_URL=postgres://u:p@h/db\nexport API_TOKEN=abc123\nok"),
    `DATABASE_URL=${REDACTED}\nexport API_TOKEN=${REDACTED}\nok`,
  );
});

test("redacts .env lines indented with any non-newline whitespace", () => {
  for (const indent of [" ", "\t", " ", "\f", "\v", "　"]) {
    assert.equal(redact(`x\n${indent}API_KEY=s3cr3tvalue`), `x\n${indent}API_KEY=${REDACTED}`, JSON.stringify(indent));
  }
});

test("leaves ordinary text untouched", () => {
  const text = "Listo: apliqué la migración y corrí los tests (42 pasan).";
  assert.equal(redact(text), text);
});

test("redact is linear on long whitespace/newline runs", () => {
  for (const input of ["\n".repeat(200_000), "   \n".repeat(50_000), `${" ".repeat(200_000)}\n`]) {
    const t = performance.now();
    redact(input);
    assert.ok(performance.now() - t < 100, "redact too slow");
  }
});

test("still redacts indented and exported .env lines", () => {
  assert.equal(redact("  export API_KEY=abc123"), `  export API_KEY=${REDACTED}`);
  assert.equal(redact("\n\n  FOO=bar"), `\n\n  FOO=${REDACTED}`);
});
