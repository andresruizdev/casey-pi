import { test } from "node:test";
import assert from "node:assert/strict";
import { buildEvent, makeExcerpt, SCHEMA } from "../src/payload.ts";
import { REDACTED } from "../src/redact.ts";

const session = {
  piId: "0b6c1d0e",
  file: "/agent/sessions/s.jsonl",
  title: "Payments migration",
  cwd: "/work/project",
};

test("buildEvent produces the casey.event/1 shape", () => {
  const event = buildEvent({
    id: "b7f1c2e4-5d7a-4a58-9a4e-0e3c1c2f8a11",
    ts: "2026-12-12T19:30:00.000Z",
    seq: 12,
    host: "test-host",
    type: "session.settled",
    session,
    state: "idle",
    outcome: "completed",
    excerpt: "Done.",
    turns: 7,
  });
  assert.deepEqual(event, {
    schema: "casey.event/1",
    id: "b7f1c2e4-5d7a-4a58-9a4e-0e3c1c2f8a11",
    seq: 12,
    ts: "2026-12-12T19:30:00.000Z",
    host: "test-host",
    type: "session.settled",
    session: { ...session, relayId: null },
    state: "idle",
    outcome: "completed",
    prompt: null,
    request: null,
    excerpt: "Done.",
    turns: 7,
  });
  assert.equal(SCHEMA, "casey.event/1");
});

test("buildEvent defaults id to a UUID and ts to UTC ISO-8601", () => {
  const event = buildEvent({ seq: 1, host: "h", type: "session.waiting", session, state: "waiting" });
  assert.match(event.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.match(event.ts, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(event.outcome, null);
  assert.equal(event.excerpt, null);
  assert.equal(event.turns, 0);
});

test("prompt keeps only kind and a title cut to 200 characters", () => {
  const event = buildEvent({
    seq: 2,
    host: "h",
    type: "session.waiting",
    session,
    state: "waiting",
    prompt: { kind: "confirm", title: "x".repeat(250) },
  });
  assert.deepEqual(Object.keys(event.prompt ?? {}), ["kind", "title"]);
  assert.equal(event.prompt?.kind, "confirm");
  assert.equal(event.prompt?.title.length, 200);
  assert.ok(event.prompt?.title.endsWith("…"));
});

test("prompt titles are redacted", () => {
  const event = buildEvent({
    seq: 3,
    host: "h",
    type: "session.waiting",
    session,
    state: "waiting",
    prompt: { kind: "confirm", title: "Run with ghp_abcdefghijklmnopqrstuvwxyz0123456789?" },
  });
  assert.equal(event.prompt?.title, `Run with ${REDACTED}?`);
});

test("makeExcerpt collapses whitespace and cuts to maxChars", () => {
  const out = makeExcerpt("a  b\n\nc " + "d".repeat(400), { enabled: true, maxChars: 300, redact: true }, "/work");
  assert.ok(out);
  assert.equal(out.length, 300);
  assert.ok(out.startsWith("a b c d"));
  assert.ok(out.endsWith("…"));
});

test("makeExcerpt redacts before cutting so secrets never leak partially", () => {
  const text = "x".repeat(290) + " sk-ant-api03-ABCDEFGHIJKLMNOP";
  const out = makeExcerpt(text, { enabled: true, maxChars: 300, redact: true }, "/work");
  assert.ok(out);
  assert.ok(!out.includes("sk-ant"));
});

test("makeExcerpt redacts .env lines on any line, before collapsing whitespace", () => {
  const out = makeExcerpt("Done.\nAPI_KEY=supersecretvalue123\nDB_PASSWORD=hunter2", { enabled: true, maxChars: 300, redact: true }, "/w");
  assert.equal(out, `Done. API_KEY=${REDACTED} DB_PASSWORD=${REDACTED}`);
});

test("makeExcerpt hides absolute paths outside cwd and keeps those inside", () => {
  const out = makeExcerpt(
    "edited /work/project/src/a.ts and read /etc/secrets/db.conf",
    { enabled: true, maxChars: 300, redact: true },
    "/work/project",
  );
  assert.equal(out, "edited /work/project/src/a.ts and read [path]");
});

test("makeExcerpt returns null when disabled or empty", () => {
  assert.equal(makeExcerpt("hello", { enabled: false, maxChars: 300, redact: true }, "/w"), null);
  assert.equal(makeExcerpt("   ", { enabled: true, maxChars: 300, redact: true }, "/w"), null);
  assert.equal(makeExcerpt(undefined, { enabled: true, maxChars: 300, redact: true }, "/w"), null);
});

test("makeExcerpt can skip redaction when configured", () => {
  const out = makeExcerpt("AKIAIOSFODNN7EXAMPLE", { enabled: true, maxChars: 300, redact: false }, "/w");
  assert.equal(out, "AKIAIOSFODNN7EXAMPLE");
});
