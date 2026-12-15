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

test("S24 redacts credentials in URLs", () => {
  assert.equal(redact("clone https://user:pa55w0rd@host.test/repo.git now"), `clone https://user:${REDACTED}@host.test/repo.git now`);
  assert.equal(redact("postgres://u:p@h/db"), `postgres://u:${REDACTED}@h/db`);
  assert.equal(redact("https://example.com/a:b@c"), "https://example.com/a:b@c");
});

test("S24 redacts sensitive key/value pairs in any case", () => {
  const cases: [string, string][] = [
    ["password: hunter2", `password: ${REDACTED}`],
    ["PASSWORD = hunter2 rest", `PASSWORD = ${REDACTED} rest`],
    ["db_passwd=abc123", `db_passwd=${REDACTED}`],
    ["Pwd:   abc", `Pwd:   ${REDACTED}`],
    ["client_secret: s3cr3t", `client_secret: ${REDACTED}`],
    ["my token=abc.def", `my token=${REDACTED}`],
    ["api key: xyz", `api key: ${REDACTED}`],
    ["api_key=xyz", `api_key=${REDACTED}`],
    ["apikey = xyz", `apikey = ${REDACTED}`],
    ["Access Key: AAA111", `Access Key: ${REDACTED}`],
    ["private_key=zzz", `private_key=${REDACTED}`],
    ['{"password": "my pass phrase", "x": 1}', `{"password": ${REDACTED}, "x": 1}`],
    ["Authorization: Basic dXNlcjpwYXNz", `Authorization: Basic ${REDACTED}`],
  ];
  for (const [input, expected] of cases) assert.equal(redact(input), expected, input);
});

test("S24 redacts .env lines quoted in markdown", () => {
  assert.equal(redact("- API_KEY=abc123"), `- API_KEY=${REDACTED}`);
  assert.equal(redact("* export DB_URL=x"), `* export DB_URL=${REDACTED}`);
  assert.equal(redact("> > FOO=bar"), `> > FOO=${REDACTED}`);
  assert.equal(redact("text\n  - FOO=bar\nok"), `text\n  - FOO=${REDACTED}\nok`);
});

test("S24 redacts lowercase bearer", () => {
  assert.equal(redact("authorization: bearer abc.def-ghi_123"), `authorization: bearer ${REDACTED}`);
  assert.equal(redact("curl -H 'BEARER abcdef123456'"), `curl -H 'BEARER ${REDACTED}'`);
});

test("S24 redacts PGP private key blocks", () => {
  const block = "-----BEGIN PGP PRIVATE KEY BLOCK-----\nlQVYBF\n=abcd\n-----END PGP PRIVATE KEY BLOCK-----";
  assert.equal(redact(`a ${block} b`), `a ${REDACTED} b`);
  assert.equal(redact("a -----BEGIN PGP PRIVATE KEY BLOCK-----\nlQVY"), `a ${REDACTED}`);
});

test("S24 redacts Slack and Google keys", () => {
  assert.equal(redact("t xoxb-1234567890-abcdefABCDEF ok"), `t ${REDACTED} ok`);
  assert.equal(redact("xoxp-1234567890-1234567890-abcdef"), REDACTED);
  assert.equal(redact("k AIzaSyA1234567890abcdefghijklmnopqrstuv ok"), `k ${REDACTED} ok`);
});

test("S24 leaves more ordinary prose untouched", () => {
  for (const text of [
    "The author: Ana wrote the authority docs; authors agree.",
    "Resetting the password is documented; the token bucket and secret sauce are fine.",
    "The bearer of the news arrived. A bearer is someone who carries.",
    "Note: see http://example.com/path:80 and user@example.com for key points.",
    "Authentication flow uses OAuth; keys rotate monthly. a=b and x = 1",
  ]) assert.equal(redact(text), text);
});

test("S24 new rules stay linear on pathological input", () => {
  const inputs = [
    "\n".repeat(200_000),
    "   \n".repeat(50_000),
    `${" ".repeat(200_000)}\n`,
    "a=".repeat(100_000),
    "key: ".repeat(100_000),
    "token=".repeat(50_000),
    "password:".repeat(50_000),
    "bearer ".repeat(50_000),
    `token${" ".repeat(200_000)}x`,
    `bearer${" ".repeat(200_000)}x`,
    "a.".repeat(100_000),
    "x://u:".repeat(50_000),
    `x://${"u".repeat(200_000)}`,
    "- ".repeat(100_000),
    "> * ".repeat(50_000),
    "-----BEGIN PGP PRIVATE KEY BLOCK-----".repeat(5_000),
    "xoxb-".repeat(50_000),
    "AIza".repeat(50_000),
    "api ".repeat(50_000),
    `auth${"_".repeat(200_000)}`,
    "token".repeat(40_000),
    "pwd".repeat(60_000),
    "secret.".repeat(30_000),
  ];
  for (const input of inputs) {
    const t = performance.now();
    redact(input);
    assert.ok(performance.now() - t < 100, `redact too slow on ${input.slice(0, 12)}`);
  }
});

test("redacts sensitive pairs that follow another pair, inside URLs or form bodies (JD-B-001)", () => {
  const cases: Array<[string, string]> = [
    ["https://api.example.com/cb?access_token=abcdef1234567890XYZ", "abcdef1234567890XYZ"],
    ["curl 'https://hooks.example.com/x?api_key=abc123secret'", "abc123secret"],
    ["user=bob&password=hunter2", "hunter2"],
    ["-d client_id=1&client_secret=abc999", "abc999"],
    ["note:password=hunter2", "hunter2"],
    ["url=https://h/x?token=abc999", "abc999"],
  ];
  for (const [input, secret] of cases) assert.ok(!redact(input).includes(secret), input);
  assert.equal(redact("see https://example.com/a?page=2&sort=asc"), "see https://example.com/a?page=2&sort=asc");
});

test("pair redaction stays linear on chained separators", () => {
  const t = Date.now();
  redact("a=".repeat(50_000));
  redact("a:".repeat(50_000));
  assert.ok(Date.now() - t < 1000);
});
