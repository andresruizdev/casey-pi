import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPaused, pauseFile, pauseInfo, resume, setPaused } from "../src/pause.ts";

const made: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "casey-pause-"));
  made.push(d);
  return d;
};
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

test("S6: setPaused writes <baseDir>/paused with ISO timestamp and session id; idempotent", () => {
  const dir = tmp();
  assert.equal(isPaused(dir), false);
  assert.equal(pauseInfo(dir), null);
  const first = setPaused(dir, "sess-1", new Date("2026-01-02T03:04:05.000Z"));
  assert.equal(first, true);
  assert.equal(pauseFile(dir), join(dir, "paused"));
  assert.equal(isPaused(dir), true);
  assert.match(readFileSync(pauseFile(dir), "utf8"), /^2026-01-02T03:04:05\.000Z sess-1\n?$/);
  assert.deepEqual(pauseInfo(dir), { since: "2026-01-02T03:04:05.000Z", sessionId: "sess-1" });
  assert.equal(setPaused(dir, "sess-2", new Date("2027-01-01T00:00:00.000Z")), false, "already paused");
  assert.equal(pauseInfo(dir)?.sessionId, "sess-1", "content untouched");
});

test("S6: resume removes the file once; pauseInfo tolerates garbage content", () => {
  const dir = tmp();
  assert.equal(resume(dir), false);
  writeFileSync(pauseFile(dir), "???");
  assert.equal(isPaused(dir), true);
  assert.deepEqual(pauseInfo(dir), { since: null, sessionId: null });
  assert.equal(resume(dir), true);
  assert.equal(existsSync(pauseFile(dir)), false);
  assert.equal(isPaused(dir), false);
});

test("S6: pause helpers never throw when the directory is unusable", () => {
  const dir = join(tmp(), "file");
  writeFileSync(dir, "x");
  assert.equal(isPaused(dir), false);
  assert.doesNotThrow(() => setPaused(dir, "s"));
  assert.doesNotThrow(() => resume(dir));
});
