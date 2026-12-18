import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REPLY_PREFIX_MIN, SeqStore } from "../src/state.ts";

const made: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "casey-state-"));
  made.push(d);
  return d;
};
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const rec = (n: number, status: "sent" | "replied" | "failed" = "sent") => ({ id: `id-${n}`, text: `t${n}`, at: "2026-01-01T00:00:00.000Z", status });

test("S5: files from before requests existed load with an empty history", () => {
  const dir = tmp();
  writeFileSync(join(dir, "s.json"), JSON.stringify({ seq: 4, turns: 2, pending: ["a"] }));
  const s = new SeqStore(dir);
  assert.deepEqual(s.requests("s"), []);
  assert.equal(s.lastEvent("s"), null);
  assert.equal(s.next("s"), 5);
  assert.equal(s.pendingCount("s"), 1);
});

test("S5: requests keep the last 10, persist and cut text to 80 chars", () => {
  const dir = tmp();
  const s = new SeqStore(dir);
  for (let i = 1; i <= 12; i++) s.addRequest("s", i === 12 ? { ...rec(i), text: "x".repeat(200) } : rec(i));
  const again = new SeqStore(dir).requests("s");
  assert.equal(again.length, 10);
  assert.equal(again[0]!.id, "id-3");
  assert.equal(again[9]!.text.length, 80);
});

test("S5: setRequestStatus and respondPending move only the right requests", () => {
  const dir = tmp();
  const s = new SeqStore(dir);
  s.addRequest("s", rec(1));
  s.addRequest("s", rec(2));
  s.addPending("s", "id-1");
  s.addPending("s", "id-2");
  assert.equal(s.setRequestStatus("s", "id-2", "failed"), true);
  assert.equal(s.setRequestStatus("s", "nope", "failed"), false);
  s.addRequest("s", rec(3, "replied"));
  s.respondPending("s");
  assert.deepEqual(new SeqStore(dir).requests("s").map((r) => r.status), ["replied", "replied", "replied"]);
  assert.equal(s.pendingCount("s"), 0);
});

test("R4: respondRequest marks one request by full id or unique prefix (>= 8 chars); unknown, short or ambiguous marks nothing", () => {
  const dir = tmp();
  const s = new SeqStore(dir);
  for (const id of ["abcdef12-1", "abcdef12-2", "cdef5678-3", "ab"]) {
    s.addRequest("s", { ...rec(0), id });
    s.addPending("s", id);
  }
  assert.equal(REPLY_PREFIX_MIN, 8);
  assert.equal(s.respondRequest("s", "abcdef12"), "ambiguous");
  assert.equal(s.respondRequest("s", "zzzzzzzz"), "not-found");
  assert.equal(s.respondRequest("s", "cdef567"), "not-found", "7-char prefix is too short");
  assert.equal(s.pendingCount("s"), 4);
  assert.deepEqual(s.requests("s").map((r) => r.status), ["sent", "sent", "sent", "sent"]);
  assert.equal(s.respondRequest("s", "abcdef12-"), "ambiguous");
  assert.equal(s.respondRequest("s", "abcdef12-2"), "replied");
  assert.equal(s.respondRequest("s", "cdef5678"), "replied");
  assert.equal(s.respondRequest("s", "ab"), "replied", "an exact id matches at any length");
  const again = new SeqStore(dir);
  assert.deepEqual(again.requests("s").map((r) => r.status), ["sent", "replied", "replied", "replied"]);
  assert.deepEqual(again.pendingIds("s"), ["abcdef12-1"]);
  assert.equal(s.respondRequest("s", "abcdef12"), "replied", "a replied request no longer competes for a prefix");
});

test("S5: last event status only changes when seq matches; corrupt requests are ignored", () => {
  const dir = tmp();
  const s = new SeqStore(dir);
  s.setLastEvent("s", { type: "session.settled", seq: 3, at: "2026-01-01T00:00:00.000Z", status: "queued" });
  s.setLastStatus("s", 2, "delivered");
  assert.equal(s.lastEvent("s")?.status, "queued");
  s.setLastStatus("s", 3, "delivered");
  assert.equal(new SeqStore(dir).lastEvent("s")?.status, "delivered");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "bad.json"), JSON.stringify({ seq: 1, requests: [{ id: 1 }, "x", rec(1)], last: "zzz" }));
  const b = new SeqStore(dir);
  assert.equal(b.requests("bad").length, 1);
  assert.equal(b.lastEvent("bad"), null);
  assert.ok(JSON.parse(readFileSync(join(dir, "s.json"), "utf8")).requests);
});

test("S5: state files written by the Spanish version load as sent/replied/failed and queued/delivered/failed", () => {
  const dir = tmp();
  const at = "2026-01-01T00:00:00.000Z";
  writeFileSync(
    join(dir, "s.json"),
    JSON.stringify({
      seq: 3,
      turns: 1,
      pending: ["a"],
      requests: [
        { id: "a", text: "x", at, status: "enviado" },
        { id: "b", text: "y", at, status: "respondido" },
        { id: "c", text: "z", at, status: "fallido" },
      ],
      last: { type: "casey.request", seq: 3, at, status: "en cola" },
    }),
  );
  const s = new SeqStore(dir);
  assert.deepEqual(s.requests("s").map((r) => r.status), ["sent", "replied", "failed"]);
  assert.equal(s.lastEvent("s")?.status, "queued");
  writeFileSync(join(dir, "t.json"), JSON.stringify({ seq: 1, last: { type: "t", seq: 1, at, status: "entregado" } }));
  assert.equal(new SeqStore(dir).lastEvent("t")?.status, "delivered");
  writeFileSync(join(dir, "u.json"), JSON.stringify({ seq: 1, last: { type: "t", seq: 1, at, status: "fallido" } }));
  assert.equal(new SeqStore(dir).lastEvent("u")?.status, "failed");
  assert.equal(s.next("s"), 4, "seq and pending untouched");
  assert.equal(s.pendingCount("s"), 1);
});
