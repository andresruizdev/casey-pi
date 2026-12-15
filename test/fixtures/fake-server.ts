#!/usr/bin/env node
/**
 * Fake `gentle-shell-server` for gs tests. Driven by a JSON fixture (env GS_FAKE_FIXTURE):
 *
 * {
 *   "sessions": [{ "id", "state", "title", "cwd" }],      // answer of `list --json`
 *   "listExit": 0, "listStderr": "",                      // make `list --json` fail
 *   "rpc": {
 *     "<id>": {
 *       "responses": { "<command>": { "success": true, "data": ... } | { "success": false, "error": "..." } },
 *       "hang": ["<command>"],                            // never answer these commands
 *       "events": [ { ...record } ],                      // emitted right after connect
 *       "eventDelayMs": 0,
 *       "exitAfterRequests": 1,                           // exit(1) after N received lines
 *       "latencyMs": 0                                    // delay before every response
 *     }
 *   }
 * }
 *
 * Every invocation (`argv`) and every received stdin line is appended as JSON to GS_FAKE_LOG,
 * plus a `stdin-end` record when stdin closes, so tests can assert what was ever sent.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const logPath = process.env.GS_FAKE_LOG;
function log(record: unknown): void {
  if (logPath) appendFileSync(logPath, `${JSON.stringify(record)}\n`);
}

interface RpcFixture {
  responses?: Record<string, { success: boolean; data?: unknown; error?: string }>;
  hang?: string[];
  events?: unknown[];
  eventDelayMs?: number;
  exitAfterRequests?: number;
  latencyMs?: number;
}
interface Fixture {
  sessions?: unknown[];
  listExit?: number;
  listStderr?: string;
  rpc?: Record<string, RpcFixture>;
}

const fixturePath = process.env.GS_FAKE_FIXTURE;
const fixture: Fixture = fixturePath ? JSON.parse(readFileSync(fixturePath, "utf8")) : {};
const argv = process.argv.slice(2);
log({ kind: "argv", argv });

if (argv[0] === "list" && argv[1] === "--json" && argv.length === 2) {
  if (fixture.listExit) {
    process.stderr.write(fixture.listStderr ?? "denied\n");
    process.exit(fixture.listExit);
  }
  process.stdout.write(`${JSON.stringify(fixture.sessions ?? [])}\n`);
} else if (argv[0] === "rpc" && argv.length === 2) {
  const spec = fixture.rpc?.[argv[1]!];
  if (!spec) {
    process.stderr.write(`unknown session ${argv[1]}\n`);
    process.exit(1);
  }
  let received = 0;
  setTimeout(() => {
    for (const event of spec.events ?? []) process.stdout.write(`${JSON.stringify(event)}\n`);
  }, spec.eventDelayMs ?? 0);
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    log({ kind: "stdin", line });
    received++;
    let request: { id?: string; type?: string } = {};
    try {
      request = JSON.parse(line);
    } catch {
      /* ignore garbage */
    }
    const type = request.type ?? "";
    if (!(spec.hang ?? []).includes(type)) {
      const answer = spec.responses?.[type] ?? { success: false, error: `unknown command ${type}` };
      setTimeout(() => {
        process.stdout.write(`${JSON.stringify({ id: request.id, type: "response", command: type, ...answer })}\n`);
      }, spec.latencyMs ?? 0);
    }
    if (spec.exitAfterRequests !== undefined && received >= spec.exitAfterRequests) setTimeout(() => process.exit(1), 20);
  });
  rl.on("close", () => {
    log({ kind: "stdin-end" });
    setTimeout(() => process.exit(0), 10);
  });
} else {
  process.stderr.write(`fake-server: command not allowed: ${argv.join(" ")}\n`);
  process.exit(126);
}
