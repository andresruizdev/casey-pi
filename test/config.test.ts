import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { homedir } from "node:os";
import { DEFAULTS, loadConfig, resolveAgentDir } from "../src/config.ts";

function agentDir(config?: unknown, mode = 0o600): string {
  const dir = mkdtempSync(join(tmpdir(), "casey-config-"));
  if (config !== undefined) {
    const file = join(dir, "casey.json");
    writeFileSync(file, typeof config === "string" ? config : JSON.stringify(config));
    chmodSync(file, mode);
  }
  return dir;
}

function secretFile(value: string): string {
  const file = join(mkdtempSync(join(tmpdir(), "casey-secret-")), "secret");
  writeFileSync(file, `${value}\n`, { mode: 0o600 });
  return file;
}

test("defaults match the documented config and are not sendable without url/secret", () => {
  const r = loadConfig({ agentDir: agentDir(), env: {} });
  assert.deepEqual(r.config.events, { settled: true, waiting: true, error: true, started: false, resumed: false });
  assert.deepEqual(r.config.excerpt, { enabled: true, maxChars: 300, redact: true });
  assert.equal(r.config.debounceSeconds, 20);
  assert.deepEqual(r.config.rateLimit, { perMinute: 10, perSessionPerMinute: 4 });
  assert.deepEqual(r.config.retry, { maxAttempts: 5, baseMs: 1000, maxMs: 60000 });
  assert.deepEqual(r.config.outbox, { maxItems: 200 });
  assert.equal(r.config.timeoutMs, 5000);
  assert.equal(r.config.dryRun, false);
  assert.equal(r.config.enabled, true);
  assert.equal(r.config.webhookUrl, null);
  assert.equal(r.sendable, false);
  assert.ok(r.issues.some((i) => i.includes("webhookUrl")));
  assert.equal(DEFAULTS.timeoutMs, 5000);
});

test("file values merge over defaults and the secret is read from secretFile", () => {
  const dir = agentDir({
    webhookUrl: "https://hooks.example.test/casey",
    secretFile: secretFile("s3cret"),
    host: "file-host",
    events: { started: true },
    rateLimit: { perMinute: 3 },
  });
  const r = loadConfig({ agentDir: dir, env: {} });
  assert.equal(r.sendable, true);
  assert.equal(r.secret, "s3cret");
  assert.equal(r.config.host, "file-host");
  assert.equal(r.config.events.started, true);
  assert.equal(r.config.events.settled, true);
  assert.deepEqual(r.config.rateLimit, { perMinute: 3, perSessionPerMinute: 4 });
  assert.deepEqual(r.issues, []);
});

test("environment variables win over the file", () => {
  const dir = agentDir({ webhookUrl: "https://file.example.test/x", host: "file-host", secretFile: secretFile("file") });
  const r = loadConfig({
    agentDir: dir,
    env: {
      CASEY_WEBHOOK_URL: "https://env.example.test/y",
      CASEY_WEBHOOK_SECRET: "env-secret",
      CASEY_HOST: "env-host",
      CASEY_DRY_RUN: "1",
      CASEY_ENABLED: "false",
    },
  });
  assert.equal(r.config.webhookUrl, "https://env.example.test/y");
  assert.equal(r.secret, "env-secret");
  assert.equal(r.config.host, "env-host");
  assert.equal(r.config.dryRun, true);
  assert.equal(r.config.enabled, false);
});

test("the secret never appears in the config object", () => {
  const r = loadConfig({
    agentDir: agentDir({ webhookUrl: "https://h.example.test/" }),
    env: { CASEY_WEBHOOK_SECRET: "top-secret-value" },
  });
  assert.ok(!JSON.stringify(r.config).includes("top-secret-value"));
});

test("non-HTTPS webhook URLs are not sendable unless dryRun", () => {
  const env = { CASEY_WEBHOOK_SECRET: "s" };
  const plain = loadConfig({ agentDir: agentDir({ webhookUrl: "http://h.example.test/" }), env });
  assert.equal(plain.sendable, false);
  assert.ok(plain.issues.some((i) => i.includes("https")));
  const dry = loadConfig({ agentDir: agentDir({ webhookUrl: "http://h.example.test/", dryRun: true }), env });
  assert.equal(dry.sendable, true);
});

test("dryRun is sendable without url or secret", () => {
  const r = loadConfig({ agentDir: agentDir({ dryRun: true }), env: {} });
  assert.equal(r.sendable, true);
});

test("missing secret makes the config not sendable", () => {
  const r = loadConfig({ agentDir: agentDir({ webhookUrl: "https://h.example.test/" }), env: {} });
  assert.equal(r.sendable, false);
  assert.ok(r.issues.some((i) => i.includes("secret")));
});

test("unreadable secretFile is reported without throwing", () => {
  const r = loadConfig({
    agentDir: agentDir({ webhookUrl: "https://h.example.test/", secretFile: "/nonexistent/casey/secret" }),
    env: {},
  });
  assert.equal(r.sendable, false);
  assert.ok(r.issues.some((i) => i.includes("secretFile")));
});

test("malformed casey.json disables sending and reports the problem", () => {
  const r = loadConfig({ agentDir: agentDir("{ not json"), env: { CASEY_WEBHOOK_SECRET: "s" } });
  assert.equal(r.config.enabled, false);
  assert.equal(r.sendable, false);
  assert.ok(r.issues.some((i) => i.includes("casey.json")));
});

test("casey.json readable by group/others is reported", () => {
  const r = loadConfig({ agentDir: agentDir({ dryRun: true }, 0o644), env: {} });
  assert.ok(r.issues.some((i) => i.includes("0600")));
});

test("invalid numbers fall back to defaults with an issue", () => {
  const r = loadConfig({ agentDir: agentDir({ dryRun: true, timeoutMs: -5, debounceSeconds: "x" }), env: {} });
  assert.equal(r.config.timeoutMs, 5000);
  assert.equal(r.config.debounceSeconds, 20);
  assert.ok(r.issues.some((i) => i.includes("timeoutMs")));
});

test("S25 resolveAgentDir uses PI_CODING_AGENT_DIR, expanding ~", () => {
  assert.equal(resolveAgentDir({ PI_CODING_AGENT_DIR: "/custom/agent" }), "/custom/agent");
  assert.equal(resolveAgentDir({ PI_CODING_AGENT_DIR: "~" }), homedir());
  assert.equal(resolveAgentDir({ PI_CODING_AGENT_DIR: "~/my/agent" }), join(homedir(), "my/agent"));
  assert.equal(resolveAgentDir({ PI_CODING_AGENT_DIR: "~other/x" }), "~other/x");
});

test("S25 resolveAgentDir defaults to ~/.pi/agent", () => {
  assert.equal(resolveAgentDir({}), join(homedir(), ".pi", "agent"));
  assert.equal(resolveAgentDir({ PI_CODING_AGENT_DIR: "  " }), join(homedir(), ".pi", "agent"));
});

test("S25 a secretFile readable by group/others is reported but still used", () => {
  const file = secretFile("s3cret");
  chmodSync(file, 0o644);
  const r = loadConfig({ agentDir: agentDir({ webhookUrl: "https://h.example.test/", secretFile: file }), env: {} });
  assert.ok(r.issues.some((i) => i.includes("secretFile") && i.includes("0600")));
  assert.equal(r.secret, "s3cret");
});

test("S25 a 0600 secretFile raises no permission issue", () => {
  const r = loadConfig({ agentDir: agentDir({ webhookUrl: "https://h.example.test/", secretFile: secretFile("s") }), env: {} });
  assert.ok(!r.issues.some((i) => i.includes("0600")));
});
