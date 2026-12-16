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

test("makeExcerpt stays fast on huge whitespace input", () => {
  const opts = { enabled: true, maxChars: 300, redact: true };
  for (const input of ["\n".repeat(200_000), "   \n".repeat(50_000)]) {
    const t = performance.now();
    makeExcerpt(input, opts, "/work/project");
    assert.ok(performance.now() - t < 100, "makeExcerpt too slow");
  }
});

test("makeExcerpt redacts the excerpt of a very long text", () => {
  const opts = { enabled: true, maxChars: 300, redact: true };
  const text = `\n\n  TOKEN=supersecret\nresult ok\n${"word ".repeat(100_000)}`;
  const out = makeExcerpt(text, opts, "/work/project");
  assert.ok(out && out.startsWith(`TOKEN=${REDACTED} result ok`));
  assert.ok(out.length <= 300);
});

test("makeExcerpt never leaks a token fragment cut by the scan cap", () => {
  const opts = { enabled: true, maxChars: 300, redact: true };
  const cap = 8192 + 300 * 20;
  const a = makeExcerpt("done" + " ".repeat(cap - 4 - 15) + "sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", opts, "/w");
  assert.ok(a && !a.includes("sk-ant"));
  const b = makeExcerpt("ok" + "\n".repeat(cap - 12) + "ghp_abcdefghijklmnopqrstuvwxyz0123456789", opts, "/w");
  assert.ok(b && !b.includes("ghp_"));
  const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
  for (let cut = 1; cut <= token.length + 1; cut++) {
    const pad = cap - 2 - cut;
    const out = makeExcerpt("ok" + " ".repeat(pad) + token, opts, "/w");
    assert.ok(out && !out.includes("ghp"), `leak at cut ${cut}: ${out}`);
  }
});

const OPTS = { enabled: true, maxChars: 300, redact: true };
const CWD = "/work/project";

test("S21 makeExcerpt hides ~/ and ../ paths", () => {
  assert.equal(makeExcerpt("read ~/notes/todo.txt now", OPTS, CWD), "read [path] now");
  assert.equal(makeExcerpt("see ../other/data.txt ok", OPTS, CWD), "see [path] ok");
  assert.equal(makeExcerpt("see ../../etc/passwd", OPTS, CWD), "see [path]");
});

test("S21 makeExcerpt normalizes .. before checking cwd", () => {
  assert.equal(makeExcerpt("x /work/project/../../etc/passwd y", OPTS, CWD), "x [path] y");
  assert.equal(makeExcerpt("x /work/project/src/../lib/a.ts y", OPTS, CWD), "x /work/project/src/../lib/a.ts y");
  assert.equal(makeExcerpt("x /work/project/.. y", OPTS, CWD), "x [path] y");
});

test("S21 makeExcerpt never alters URLs", () => {
  const text = "go to https://example.com/a/b/c?x=1 and git+ssh://h/org/repo.git";
  assert.equal(makeExcerpt(text, OPTS, CWD), text);
  assert.equal(makeExcerpt("https://e.test/a/b and /etc/x/y", OPTS, CWD), "https://e.test/a/b and [path]");
});

test("S21 path hiding is linear on pathological input", () => {
  for (const input of ["a.".repeat(100_000), "../".repeat(100_000), "/a".repeat(100_000), "~/".repeat(100_000)]) {
    const t = performance.now();
    makeExcerpt(input, OPTS, CWD);
    assert.ok(performance.now() - t < 100, "path hiding too slow");
  }
});

test("S22 prompt titles hide paths outside cwd and keep those inside", () => {
  const event = buildEvent({
    seq: 1,
    host: "h",
    type: "session.waiting",
    session,
    state: "waiting",
    prompt: { kind: "confirm", title: "Write /etc/hosts/x or /work/project/a.ts or ~/notes/k?" },
  });
  assert.equal(event.prompt?.title, "Write [path] or /work/project/a.ts or [path]?");
});

test("S23 session.title is redacted and path-hidden", () => {
  const event = buildEvent({
    seq: 1,
    host: "h",
    type: "session.settled",
    session: { ...session, title: "fix /etc/app/x with ghp_abcdefghijklmnopqrstuvwxyz0123456789 in /work/project/a" },
    state: "idle",
  });
  assert.equal(event.session.title, `fix [path] with ${REDACTED} in /work/project/a`);
  assert.equal(event.session.cwd, "/work/project");
});

test("path hiding is linear on runs of ./ (JD-A-001)", () => {
  const evil = "./".repeat(100_000);
  const t = Date.now();
  const e = buildEvent({
    id: "b7f1c2e4-5d7a-4a58-9a4e-0e3c1c2f8a11",
    ts: "2026-12-12T19:30:00.000Z",
    seq: 1,
    host: "h",
    type: "session.settled",
    session: { ...session, title: evil },
    prompt: { kind: "input", title: evil },
  } as never);
  // Generous budget: the quadratic version took tens of seconds here; avoid CI flakes.
  assert.ok(Date.now() - t < 1000, "buildEvent");
  assert.ok(e.session.title.length > 0);
  const t2 = Date.now();
  makeExcerpt("./".repeat(7000), { enabled: true, redact: true, maxChars: 300 }, "/work/project");
  assert.ok(Date.now() - t2 < 1000, "makeExcerpt");
});

test("an absolute path after a doubled slash inside a ./ token is hidden", () => {
  const ex = (s: string) => makeExcerpt(s, { enabled: true, redact: true, maxChars: 300 }, "/work/project");
  assert.equal(ex("see ./build//home/alice/secret"), "see ./build/[path]");
  assert.equal(ex("see ./a//etc/passwd and ./b/c"), "see ./a/[path] and ./b/c");
});

test("relative paths with ../ are still hidden", () => {
  const ex = (s: string) => makeExcerpt(s, { enabled: true, redact: true, maxChars: 300 }, "/work/project");
  assert.equal(ex("see ../../etc/passwd now"), "see [path] now");
  assert.equal(ex("see ~/x/y now"), "see [path] now");
  assert.equal(ex("see ./a/b now"), "see ./a/b now");
  assert.equal(ex("see ./a/../b now"), "see ./a/[path] now");
  assert.equal(ex("see ././../b now"), "see [path] now");
});

function titleOf(title: string): string {
  return buildEvent({ seq: 1, host: "h", type: "session.settled", session: { ...session, title }, state: "idle" }).session.title;
}

test("S4 hides absolute paths with single spaces (>= 2 segments)", () => {
  assert.equal(makeExcerpt("cat /home/bob/my file.txt", OPTS, CWD), "cat [path]");
  assert.equal(makeExcerpt("/Users/bob/Library/Application Support/x", OPTS, CWD), "[path]");
  assert.equal(makeExcerpt("read /etc/secrets/db.conf now", OPTS, CWD), "read [path] now");
  assert.equal(makeExcerpt("edited /work/project/src/a b.ts ok", OPTS, CWD), "edited /work/project/src/a b.ts ok");
  assert.equal(makeExcerpt("Write /etc/hosts/x or /work/project/a.ts or ~/n", OPTS, CWD), "Write [path] or /work/project/a.ts or [path]");
});

test("S4 hides single-component system roots only", () => {
  assert.equal(makeExcerpt("ls /opt now", OPTS, CWD), "ls [path] now");
  for (const root of ["etc", "root", "home", "Users", "var", "srv", "mnt", "tmp"]) {
    assert.equal(makeExcerpt(`in /${root} dir`, OPTS, CWD), "in [path] dir", root);
  }
  assert.equal(makeExcerpt("in /optional and /foo and and/or", OPTS, CWD), "in /optional and /foo and and/or");
});

test("S4 hides $HOME, %USERPROFILE% and Windows drive paths", () => {
  assert.equal(makeExcerpt("open $HOME/work/notes now", OPTS, CWD), "open [path] now");
  assert.equal(makeExcerpt("open ${HOME}/work/notes now", OPTS, CWD), "open [path] now");
  assert.equal(makeExcerpt("open C:\\Users\\bob\\notes.txt now", OPTS, CWD), "open [path] now");
  assert.equal(makeExcerpt("open c:/Users/bob/my file.txt now", OPTS, CWD), "open [path] now");
  assert.equal(makeExcerpt("open %USERPROFILE%\\Documents\\x.txt now", OPTS, CWD), "open [path] now");
  assert.equal(makeExcerpt("echo $HOME and $PATH", OPTS, CWD), "echo $HOME and $PATH");
  assert.equal(makeExcerpt("note:a time 10:30 and a:b", OPTS, CWD), "note:a time 10:30 and a:b");
});

test("S4 treats file:// URLs as paths and leaves other URLs intact", () => {
  assert.equal(makeExcerpt("see file:///opt/data/x now", OPTS, CWD), "see [path] now");
  assert.equal(makeExcerpt("see (file:///etc/a/b).", OPTS, CWD), "see ([path]).");
  assert.equal(makeExcerpt("see file:///work/project/a.ts now", OPTS, CWD), "see file:///work/project/a.ts now");
  assert.equal(makeExcerpt("see file:///work/project/../../etc/x", OPTS, CWD), "see [path]");
  assert.equal(makeExcerpt("see file:///work/project/%2e%2e/%2e%2e/etc/x", OPTS, CWD), "see [path]");
  assert.equal(makeExcerpt("see FILE://server/share/x", OPTS, CWD), "see [path]");
  const urls = "go https://example.com/home/a/b and ftp://h/opt/x";
  assert.equal(makeExcerpt(urls, OPTS, CWD), urls);
});

test("S4 new path rules stay linear on pathological input (200k chars)", () => {
  const inputs = [
    "/a/b ".repeat(40_000),
    `/a/b ${"x".repeat(200_000)}`,
    "/a/b x.".repeat(30_000),
    `/a/b${" x".repeat(100_000)}`,
    `/a/b${" .".repeat(100_000)}`,
    "C:\\".repeat(66_000),
    "c:/a ".repeat(40_000),
    "%USERPROFILE%\\".repeat(15_000),
    "%".repeat(200_000),
    "$HOME/".repeat(33_000),
    "${HOME}".repeat(28_000),
    "/tmp ".repeat(40_000),
    "/home".repeat(40_000),
    "file:///".repeat(25_000),
    "file://".repeat(28_000),
    `file:///${"%2e".repeat(66_000)}`,
    "a:".repeat(100_000),
    "a:/".repeat(66_000),
  ];
  for (const input of inputs) {
    const t = performance.now();
    titleOf(input);
    assert.ok(performance.now() - t < 1000, `path hiding too slow on ${input.slice(0, 12)}`);
  }
});

test("S5 makeExcerpt cut of a long token is linear", () => {
  const opts = { enabled: true, maxChars: 3000, redact: true };
  const limit = 8192 + 3000 * 20;
  const input = `${"a".repeat(limit - 1200)} ${"b".repeat(5000)}`;
  const t = performance.now();
  const out = makeExcerpt(input, opts, CWD);
  assert.ok(performance.now() - t < 1000, "makeExcerpt cut too slow");
  assert.ok(out && out.length <= 3000);
  assert.equal(makeExcerpt("a".repeat(limit + 10), opts, CWD), null);
  const t2 = performance.now();
  makeExcerpt(`${"a".repeat(limit - 1200)}\n${"b ".repeat(30_000)}`, opts, CWD);
  assert.ok(performance.now() - t2 < 1000);
});

test("S5 the cut still drops only the trailing partial word", () => {
  const opts = { enabled: true, maxChars: 300, redact: true };
  const limit = 8192 + 300 * 20;
  const out = makeExcerpt("w ".repeat(limit), opts, CWD);
  assert.ok(out && out.startsWith("w w w"));
  assert.equal(makeExcerpt("short text", opts, CWD), "short text");
});
