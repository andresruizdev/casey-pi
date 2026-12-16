import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SeqStore } from "../src/state.ts";

const made: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "casey-state-"));
  made.push(d);
  return d;
};
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const rec = (n: number, status: "enviado" | "respondido" | "fallido" = "enviado") => ({ id: `id-${n}`, text: `t${n}`, at: "2026-01-01T00:00:00.000Z", status });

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
  assert.equal(s.setRequestStatus("s", "id-2", "fallido"), true);
  assert.equal(s.setRequestStatus("s", "nope", "fallido"), false);
  s.addRequest("s", rec(3, "respondido"));
  s.respondPending("s");
  assert.deepEqual(new SeqStore(dir).requests("s").map((r) => r.status), ["respondido", "respondido", "respondido"]);
  assert.equal(s.pendingCount("s"), 0);
});

test("S5: last event status only changes when seq matches; corrupt requests are ignored", () => {
  const dir = tmp();
  const s = new SeqStore(dir);
  s.setLastEvent("s", { type: "session.settled", seq: 3, at: "2026-01-01T00:00:00.000Z", status: "en cola" });
  s.setLastStatus("s", 2, "entregado");
  assert.equal(s.lastEvent("s")?.status, "en cola");
  s.setLastStatus("s", 3, "entregado");
  assert.equal(new SeqStore(dir).lastEvent("s")?.status, "entregado");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "bad.json"), JSON.stringify({ seq: 1, requests: [{ id: 1 }, "x", rec(1)], last: "zzz" }));
  const b = new SeqStore(dir);
  assert.equal(b.requests("bad").length, 1);
  assert.equal(b.lastEvent("bad"), null);
  assert.ok(JSON.parse(readFileSync(join(dir, "s.json"), "utf8")).requests);
});
