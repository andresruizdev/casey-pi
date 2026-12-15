import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "../src/log.ts";

const dir = () => mkdtempSync(join(tmpdir(), "casey-log-"));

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
