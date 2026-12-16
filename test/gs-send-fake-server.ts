#!/usr/bin/env node
/**
 * Fake `gentle-shell-server` for `gs send` tests. Env GS_SEND_FIXTURE (JSON):
 * { session:{id,state,title,cwd}, isStreaming?, promptResponse?:{success,data?|error?},
 *   afterPrompt?:[events emitted after the prompt response], gapMs?, lastText?, closeAfterPrompt? }
 * Answers get_state, prompt and get_last_assistant_text; anything else is logged and ignored.
 * Every argv, stdin line and stdin end goes to GS_FAKE_LOG.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const logPath = process.env.GS_FAKE_LOG;
const log = (r: unknown) => logPath && appendFileSync(logPath, `${JSON.stringify(r)}\n`);
const fx = JSON.parse(readFileSync(process.env.GS_SEND_FIXTURE!, "utf8"));
const argv = process.argv.slice(2);
log({ kind: "argv", argv });
const out = (r: unknown) => process.stdout.write(`${JSON.stringify(r)}\n`);

if (argv[0] === "list") {
  out([fx.session]);
} else if (argv[0] === "rpc" && argv[1] === fx.session.id) {
  const rl = createInterface({ input: process.stdin });
  rl.on("line", async (line) => {
    log({ kind: "stdin", line });
    const req = JSON.parse(line);
    const reply = (data: unknown) => out({ id: req.id, type: "response", command: req.type, success: true, data });
    if (req.type === "get_state") reply({ sessionId: "pi-session-1", sessionFile: "/s/x.jsonl", messageCount: 1, isStreaming: fx.isStreaming === true });
    else if (req.type === "get_last_assistant_text") reply({ text: fx.lastText ?? null });
    else if (req.type === "prompt") {
      out({ id: req.id, type: "response", command: "prompt", ...(fx.promptResponse ?? { success: true, data: { disposition: "started" } }) });
      for (const e of fx.afterPrompt ?? []) {
        await new Promise((r) => setTimeout(r, fx.gapMs ?? 10));
        out(e);
      }
      if (fx.closeAfterPrompt) process.exit(0);
    }
  });
  rl.on("close", () => {
    log({ kind: "stdin-end" });
    setTimeout(() => process.exit(0), 10);
  });
} else {
  process.stderr.write("denied\n");
  process.exit(126);
}
