import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sweepRetention, STATE_MAX_AGE_MS } from "../src/retention.ts";

const made: string[] = [];
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

const NOW = Date.parse("2026-12-15T00:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function base() {
  const dir = mkdtempSync(join(tmpdir(), "casey-retention-"));
  made.push(dir);
  mkdirSync(join(dir, "outbox"));
  mkdirSync(join(dir, "state"));
  const outbox = (name: string, content: string, ageMs = 2 * 60 * 60 * 1000) => {
    const f = join(dir, "outbox", `${name}.jsonl`);
    writeFileSync(f, content);
    const t = new Date(NOW - ageMs);
    utimesSync(f, t, t);
  };
  const state = (name: string, ageMs: number) => {
    const f = join(dir, "state", `${name}.json`);
    writeFileSync(f, '{"seq":1,"turns":1}');
    const t = new Date(NOW - ageMs);
    utimesSync(f, t, t);
  };
  return { dir, outbox, state, has: (rel: string) => existsSync(join(dir, rel)) };
}

test("S11: empty outbox files of other sessions are deleted; non-empty and current ones are kept", () => {
  const b = base();
  b.outbox("empty-other", "");
  b.outbox("blank-other", "\n  \n");
  b.outbox("full-other", '{"event":{}}\n');
  b.outbox("current", "");
  sweepRetention({ baseDir: b.dir, currentSessionId: "current", now: () => NOW });
  assert.equal(b.has("outbox/empty-other.jsonl"), false);
  assert.equal(b.has("outbox/blank-other.jsonl"), false);
  assert.equal(b.has("outbox/full-other.jsonl"), true);
  assert.equal(b.has("outbox/current.jsonl"), true);
});

test("S11: an empty outbox modified in the last hour is kept (another live session may write to it)", () => {
  const b = base();
  b.outbox("fresh-empty", "", 10 * 60 * 1000);
  b.outbox("old-empty", "", 61 * 60 * 1000);
  sweepRetention({ baseDir: b.dir, currentSessionId: "current", now: () => NOW });
  assert.equal(b.has("outbox/fresh-empty.jsonl"), true);
  assert.equal(b.has("outbox/old-empty.jsonl"), false);
});

test("S11: state files untouched for 30 days are deleted when the outbox is empty or missing", () => {
  const b = base();
  b.state("old-missing", STATE_MAX_AGE_MS + DAY);
  b.state("old-empty", STATE_MAX_AGE_MS + DAY);
  b.outbox("old-empty", "");
  b.state("old-full", STATE_MAX_AGE_MS + DAY);
  b.outbox("old-full", "line\n");
  b.state("recent", 29 * DAY);
  b.state("current", 90 * DAY);
  sweepRetention({ baseDir: b.dir, currentSessionId: "current", now: () => NOW });
  assert.equal(b.has("state/old-missing.json"), false);
  assert.equal(b.has("state/old-empty.json"), false);
  assert.equal(b.has("outbox/old-empty.jsonl"), false);
  assert.equal(b.has("state/old-full.json"), true);
  assert.equal(b.has("outbox/old-full.jsonl"), true);
  assert.equal(b.has("state/recent.json"), true);
  assert.equal(b.has("state/current.json"), true);
});

test("S11: the scan is capped per directory", () => {
  const b = base();
  for (let i = 0; i < 10; i++) b.outbox(`s${i}`, "");
  const r = sweepRetention({ baseDir: b.dir, currentSessionId: "x", now: () => NOW, maxFiles: 4 });
  assert.equal(r.removed, 4);
});

test("S11: missing directories and other file names never throw", () => {
  const dir = mkdtempSync(join(tmpdir(), "casey-retention-"));
  made.push(dir);
  assert.doesNotThrow(() => sweepRetention({ baseDir: join(dir, "nope"), currentSessionId: "x", now: () => NOW }));
  const b = base();
  writeFileSync(join(b.dir, "outbox", "notes.txt"), "");
  writeFileSync(join(b.dir, "outbox", "a.jsonl.tmp"), "");
  mkdirSync(join(b.dir, "outbox", "dir.jsonl"));
  assert.doesNotThrow(() => sweepRetention({ baseDir: b.dir, currentSessionId: "x", now: () => NOW }));
  assert.equal(b.has("outbox/notes.txt"), true);
  assert.equal(b.has("outbox/a.jsonl.tmp"), true);
  assert.equal(b.has("outbox/dir.jsonl"), true);
});
