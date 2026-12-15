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

test("S1 redacts the whole userinfo password up to the last @", () => {
  const cases: [string, string][] = [
    ["postgres://user:p@ss@host/db", `postgres://user:${REDACTED}@host/db`],
    ["https://user:ab/cd@host/x", `https://user:${REDACTED}@host/x`],
    ["(https://u:pw@host)", `(https://u:${REDACTED}@host)`],
    ["https://user:p:w@host", `https://user:${REDACTED}@host`],
  ];
  for (const [input, expected] of cases) assert.equal(redact(input), expected, input);
});

test("S1 redacts a long token used alone as userinfo", () => {
  assert.equal(redact("https://tok3nvalue1234567890@host/x"), `https://${REDACTED}@host/x`);
  assert.equal(redact("git+https://ghx_abc.DEF-1234567890zz@host"), `git+https://${REDACTED}@host`);
});

test("S1 leaves URLs without credentials intact", () => {
  for (const text of [
    "https://user@host/x",
    "ssh://git@github.com/org/repo.git",
    "http://localhost:8080/x",
    "https://registry.npmjs.org:443/@scope/pkg",
    "https://example.com/a:b@c",
    "mail me at someone.long.name.here@example.com",
  ]) assert.equal(redact(text), text, text);
});

test("S2 quoted and unquoted values are fully redacted", () => {
  const cases: [string, string][] = [
    ["password=abc;def123", `password=${REDACTED}`],
    ["password: abc,def", `password: ${REDACTED}`],
    ['Password: "my pa\\"ss word" tail', `Password: ${REDACTED} tail`],
    ["pwd='it''s' tail", `pwd=${REDACTED} tail`],
    ['pwd="a ""b"" c" tail', `pwd=${REDACTED} tail`],
    ["token='a\\'b c' tail", `token=${REDACTED} tail`],
    ['secret: "unterminated value here\nnext', `secret: ${REDACTED}\nnext`],
    ['{"password": "x\\\\", "k": 1}', `{"password": ${REDACTED}, "k": 1}`],
    ["pwd=''", `pwd=${REDACTED}`],
  ];
  for (const [input, expected] of cases) assert.equal(redact(input), expected, input);
});

test("S2 new keys and CLI flags", () => {
  const cases: [string, string][] = [
    ["DB_PASS: x", `DB_PASS: ${REDACTED}`],
    ["passphrase: x", `passphrase: ${REDACTED}`],
    ["pass=x", `pass=${REDACTED}`],
    ["aws_credential=abc", `aws_credential=${REDACTED}`],
    ["credentials: abc", `credentials: ${REDACTED}`],
    ["run --password x now", `run --password ${REDACTED} now`],
    ["run --token abc123 --secret 's p' --db-password  zz", `run --token ${REDACTED} --secret ${REDACTED} --db-password  ${REDACTED}`],
    ["run --password=x", `run --password=${REDACTED}`],
  ];
  for (const [input, expected] of cases) assert.equal(redact(input), expected, input);
});

test("S2 leaves related prose and flags intact", () => {
  for (const text of [
    "pass the salt; bypass: none; compass north; passed: 5 tests; the passenger list",
    "run --author x --verbose",
    "run --password --other",
    "the password is secret enough",
  ]) assert.equal(redact(text), text, text);
});

test("S3 redacts JWT, Stripe, npm and GitLab tokens", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const cases: [string, string][] = [
    [`jwt ${jwt} ok`, `jwt ${REDACTED} ok`],
    ["k sk_live_4eC39HqLyjWDarjtT1zdp7dc ok", `k ${REDACTED} ok`],
    ["k sk_test_4eC39HqLyjWDarjtT1zdp7dc", `k ${REDACTED}`],
    ["k rk_live_4eC39HqLyjWDarjtT1zdp7dc", `k ${REDACTED}`],
    ["npm npm_abcdefghijklmnopqrstuvwxyz0123456789 ok", `npm ${REDACTED} ok`],
    ["glpat-abcdefghij0123456789 ok", `${REDACTED} ok`],
    ["glpat-ab_cd-efghij0123456789xyz", REDACTED],
    ["unsigned eyJhbGciOiJub25lIn0.eyJzdWIiOiIxIn0. end", `unsigned ${REDACTED} end`],
  ];
  for (const [input, expected] of cases) assert.equal(redact(input), expected, input);
});

test("S3 leaves look-alike prose intact", () => {
  for (const text of ["use npm_config_x or sk_live_ prefix", "see eyJ and glpat- docs", "a.eyJ.b the npm_ registry"]) {
    assert.equal(redact(text), text);
  }
});

test("S1-S3 new rules stay linear on pathological input (200k chars)", () => {
  const inputs = [
    `https://${"u".repeat(200_000)}`,
    `https://u:${"p".repeat(200_000)}`,
    `https://u:${"@".repeat(200_000)}`,
    `https://u:${"/@".repeat(100_000)}`,
    "https://a:b@".repeat(16_000),
    "https://".repeat(25_000),
    `https://${"a".repeat(20)}${"@".repeat(100_000)}`,
    "eyJ".repeat(66_000),
    "eyJa.".repeat(40_000),
    `eyJ${"a".repeat(200_000)}`,
    `eyJa.eyJb.${"c".repeat(200_000)}`,
    "sk_live_".repeat(25_000),
    "npm_".repeat(50_000),
    "glpat-".repeat(33_000),
    `glpat-${"a".repeat(200_000)}`,
    "--password ".repeat(18_000),
    "--".repeat(100_000),
    `${"-".repeat(200_000)} x`,
    `--password${" ".repeat(200_000)}x`,
    `password="${"a".repeat(200_000)}`,
    `password='${"''".repeat(100_000)}`,
    `password="${"\\".repeat(100_000)}`,
    `password=${"\\".repeat(100_000)}`,
    `pass="${' "'.repeat(100_000)}`,
    "pass:".repeat(40_000),
    "pass=''".repeat(30_000),
    'pwd="x" '.repeat(25_000),
    "credential".repeat(20_000),
    `pass${" ".repeat(200_000)}=x`,
  ];
  for (const input of inputs) {
    const t = performance.now();
    redact(input);
    assert.ok(performance.now() - t < 1000, `redact too slow on ${input.slice(0, 14)}`);
  }
});
