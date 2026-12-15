import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "../src/log.ts";
import { REDACTED } from "../src/redact.ts";

const made: string[] = [];
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), "casey-log-"));
  made.push(d);
  return d;
};
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

test("writes JSON lines with level, message and fields", () => {
  const d = dir();
  const log = createLogger(d, { now: () => new Date("2026-01-01T00:00:00Z") });
  log.info("sent", { id: "e1", status: 200 });
  const line = JSON.parse(readFileSync(join(d, "casey.log"), "utf8").trim());
  assert.deepEqual(line, { ts: "2026-01-01T00:00:00.000Z", level: "info", msg: "sent", id: "e1", status: 200 });
  assert.equal(statSync(join(d, "casey.log")).mode & 0o777, 0o600);
});

test("redacts secrets in messages and fields", () => {
  const d = dir();
  const log = createLogger(d);
  log.error("failed with Bearer abcdef123456", { detail: "token ghp_abcdefghijklmnopqrstuvwxyz0123456789" });
  const text = readFileSync(join(d, "casey.log"), "utf8");
  assert.ok(!text.includes("abcdef123456"));
  assert.ok(!text.includes("ghp_"));
});

test("rotates when the file exceeds maxBytes and keeps at most `files` backups", () => {
  const d = dir();
  const log = createLogger(d, { maxBytes: 200, files: 2 });
  for (let i = 0; i < 20; i++) log.info(`line ${i} ${"x".repeat(50)}`);
  assert.ok(existsSync(join(d, "casey.log")));
  assert.ok(existsSync(join(d, "casey.log.1")));
  assert.ok(existsSync(join(d, "casey.log.2")));
  assert.ok(!existsSync(join(d, "casey.log.3")));
  assert.ok(statSync(join(d, "casey.log")).size <= 200);
});

test("never throws when the directory is unusable", () => {
  const log = createLogger("/proc/casey-cannot-write-here");
  assert.doesNotThrow(() => log.warn("x"));
});

test("S26 redacts nested field values before serializing", () => {
  const d = dir();
  const log = createLogger(d);
  log.info("n", { a: { b: ["ghp_abcdefghijklmnopqrstuvwxyz0123456789", { c: "Bearer abcdef123456" }] }, n: 5 });
  const line = JSON.parse(readFileSync(join(d, "casey.log"), "utf8").trim());
  assert.deepEqual(line.a, { b: [REDACTED, { c: `Bearer ${REDACTED}` }] });
  assert.equal(line.n, 5);
});

test("S26 an unterminated private key in a field still yields valid JSON", () => {
  const d = dir();
  const log = createLogger(d);
  log.error("k", { detail: "x -----BEGIN RSA PRIVATE KEY-----\nMIIEow\nabc", after: "kept" });
  const text = readFileSync(join(d, "casey.log"), "utf8");
  const line = JSON.parse(text.trim());
  assert.equal(line.detail, `x ${REDACTED}`);
  assert.equal(line.after, "kept");
  assert.ok(!text.includes("MIIEow"));
});

test("S26 a multi-line KEY=value field is redacted", () => {
  const d = dir();
  const log = createLogger(d);
  log.info("env", { out: "start\nAPI_KEY=supersecret\nDB_PASSWORD=hunter2\nend" });
  const text = readFileSync(join(d, "casey.log"), "utf8");
  const line = JSON.parse(text.trim());
  assert.equal(line.out, `start\nAPI_KEY=${REDACTED}\nDB_PASSWORD=${REDACTED}\nend`);
  assert.ok(!text.includes("supersecret") && !text.includes("hunter2"));
});

test("S26 the message is redacted too", () => {
  const d = dir();
  createLogger(d).info("failed\nTOKEN=abc123xyz");
  const line = JSON.parse(readFileSync(join(d, "casey.log"), "utf8").trim());
  assert.equal(line.msg, `failed\nTOKEN=${REDACTED}`);
});
