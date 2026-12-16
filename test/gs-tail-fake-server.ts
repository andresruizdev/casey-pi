#!/usr/bin/env node
/**
 * Fake `gentle-shell-server` for `gs tail` tests. Env GS_TAIL_FIXTURE (JSON):
 * { "session": {id,state,title,cwd}, "events": [...], "gapMs": 10, "exitCode": 0 | undefined }
 * `list --json` returns the session; `rpc <id>` emits the events (gapMs apart), then exits with
 * exitCode if set, otherwise stays attached until stdin ends. Every stdin line and the stdin end are
 * appended to GS_FAKE_LOG so tests can assert nothing was ever written. get_state is answered
 * (the id table needs it); nothing else is.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const logPath = process.env.GS_FAKE_LOG;
const log = (r: unknown) => logPath && appendFileSync(logPath, `${JSON.stringify(r)}\n`);
const fx = JSON.parse(readFileSync(process.env.GS_TAIL_FIXTURE!, "utf8"));
const argv = process.argv.slice(2);

if (argv[0] === "list") {
  process.stdout.write(`${JSON.stringify([fx.session])}\n`);
} else if (argv[0] === "rpc" && argv[1] === fx.session.id) {
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    log({ kind: "stdin", line });
    const req = JSON.parse(line);
    if (req.type === "get_state") {
      process.stdout.write(`${JSON.stringify({ id: req.id, type: "response", command: "get_state", success: true, data: { sessionId: "pi-session-1", sessionFile: "/s/x.jsonl", messageCount: 1, isStreaming: true } })}\n`);
    }
  });
  rl.on("close", () => {
    log({ kind: "stdin-end" });
    setTimeout(() => process.exit(0), 10);
  });
  (async () => {
    for (const e of fx.events ?? []) {
      process.stdout.write(`${JSON.stringify(e)}\n`);
      await new Promise((r) => setTimeout(r, fx.gapMs ?? 10));
    }
    if (typeof fx.exitCode === "number") {
      if (fx.stderr) process.stderr.write(fx.stderr);
      process.exit(fx.exitCode);
    }
  })();
} else {
  process.stderr.write("denied\n");
  process.exit(126);
}
