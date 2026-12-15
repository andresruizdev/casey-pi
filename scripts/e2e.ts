/**
 * End-to-end check of the extension inside a real pi process, with no real
 * credentials: a mock OpenAI-compatible provider answers the model calls and
 * a local HTTPS receiver (self-signed cert) verifies the signed webhooks.
 *
 *   node scripts/e2e.ts
 *
 * Needs `openssl` on PATH. Everything lives in a temporary agent directory.
 */
import { spawn, spawnSync } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AddressInfo } from "node:net";
import { startReceiver } from "./receiver.ts";

const ROOT = resolve(import.meta.dirname, "..");
const SECRET = "e2e-secret";
let failures = 0;

function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

function sse(res: ServerResponse, text: string): void {
  const chunk = (delta: object, finish: string | null) =>
    `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 0, model: "mock-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write(chunk({ role: "assistant", content: text }, null));
  res.write(chunk({}, "stop"));
  res.end("data: [DONE]\n\n");
}

async function startMockProvider(mode: { fail: boolean }) {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    req.resume();
    req.on("end", () => {
      if (mode.fail) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "mock provider failure", type: "invalid_request_error" } }));
        return;
      }
      sse(res, "Mock done: tests pass. token ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { port: (server.address() as AddressInfo).port, close: () => server.close() };
}

function runPi(
  agentDir: string,
  caFile: string,
  extraArgs: string[] = [],
): Promise<{ code: number | null; ms: number; output: string }> {
  return new Promise((done) => {
    const start = performance.now();
    const child = spawn(
      join(ROOT, "node_modules", ".bin", "pi"),
      ["--no-extensions", "-e", join(ROOT, "extensions", "casey.ts"), "--provider", "mock", "--model", "mock-model", ...extraArgs, "-p", "hello"],
      {
        cwd: agentDir,
        env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, NODE_EXTRA_CA_CERTS: caFile, CASEY_DRY_RUN: "" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    const kill = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.on("close", (code) => {
      clearTimeout(kill);
      done({ code, ms: performance.now() - start, output });
    });
  });
}

const agentDir = mkdtempSync(join(tmpdir(), "casey-e2e-"));
try {
  const key = join(agentDir, "key.pem");
  const cert = join(agentDir, "cert.pem");
  const ssl = spawnSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1",
  ]);
  if (ssl.status !== 0) throw new Error(`openssl failed: ${ssl.stderr}`);

  const mode = { fail: false };
  const gateway = { down: false };
  const provider = await startMockProvider(mode);
  const receiver = await startReceiver({
    secret: SECRET,
    failWith: () => (gateway.down ? 503 : undefined),
    tls: { cert: readFileSync(cert, "utf8"), key: readFileSync(key, "utf8") },
  });

  writeFileSync(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        mock: {
          baseUrl: `http://127.0.0.1:${provider.port}/v1`,
          api: "openai-completions",
          apiKey: "mock",
          models: [{ id: "mock-model" }],
        },
      },
    }),
  );
  writeFileSync(join(agentDir, "secret"), `${SECRET}\n`, { mode: 0o600 });
  writeFileSync(
    join(agentDir, "casey.json"),
    JSON.stringify({
      host: "e2e-host",
      webhookUrl: `https://127.0.0.1:${receiver.port}/hook`,
      secretFile: join(agentDir, "secret"),
      debounceSeconds: 1,
    }),
    { mode: 0o600 },
  );

  // 1. A completed run produces exactly one signed session.settled.
  const ok = await runPi(agentDir, cert);
  check("pi run exits 0", ok.code === 0, `code ${ok.code}, ${Math.round(ok.ms)} ms`);
  await new Promise((r) => setTimeout(r, 300));
  const settled = receiver.accepted.filter((r) => r.event.type === "session.settled");
  check("exactly one session.settled delivered", settled.length === 1, `got ${settled.length}`);
  const e = settled[0]?.event;
  check("outcome completed", e?.outcome === "completed");
  check("host from config", e?.host === "e2e-host");
  check("excerpt redacted", !!e?.excerpt && !e.excerpt.includes("ghp_"), JSON.stringify(e?.excerpt));
  check("no signature rejections", receiver.rejected.length === 0, JSON.stringify(receiver.rejected));

  // 2. A provider error produces session.error.
  mode.fail = true;
  await runPi(agentDir, cert);
  await new Promise((r) => setTimeout(r, 300));
  const errors = receiver.accepted.filter((r) => r.event.type === "session.error");
  check("session.error delivered on provider failure", errors.length === 1, `got ${errors.length}`);
  check("error excerpt present", !!errors[0]?.event.excerpt, JSON.stringify(errors[0]?.event.excerpt));

  // 3. Gateway down: the event waits in the outbox and is delivered once when
  //    the same session runs again (agent restart / resume).
  mode.fail = false;
  gateway.down = true;
  const before = receiver.accepted.length;
  await runPi(agentDir, cert, ["--session-id", "e2e-resume"]);
  check("nothing accepted while the gateway is down", receiver.accepted.length === before);
  gateway.down = false;
  await runPi(agentDir, cert, ["--session-id", "e2e-resume"]);
  await new Promise((r) => setTimeout(r, 1500));
  const resumed = receiver.accepted.slice(before).filter((r) => r.event.session.piId.includes("e2e-resume"));
  const ids = resumed.map((r) => r.event.id);
  check("both runs delivered after the gateway recovers", resumed.length === 2, `got ${resumed.length}`);
  check("no duplicate event ids", new Set(ids).size === ids.length);
  check("seq keeps growing across restarts", resumed.map((r) => r.event.seq).join(",") === "1,2", resumed.map((r) => r.event.seq).join(","));

  const log = readFileSync(join(agentDir, "casey", "casey.log"), "utf8");
  check("log never contains the secret", !log.includes(SECRET));

  provider.close();
  await receiver.close();
} finally {
  rmSync(agentDir, { recursive: true, force: true });
}

console.log(failures === 0 ? "\nE2E OK" : `\nE2E FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
