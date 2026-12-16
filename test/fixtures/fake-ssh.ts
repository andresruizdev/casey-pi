#!/usr/bin/env node
/**
 * Fake `ssh` for gs tests (env GS_SSH_BIN). Logs its argv to GS_FAKE_LOG as {kind:"ssh", argv};
 * `-O exit` just succeeds; otherwise the words after `gentle-shell-server` run the fake server.
 */
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
if (process.env.GS_FAKE_LOG) appendFileSync(process.env.GS_FAKE_LOG, `${JSON.stringify({ kind: "ssh", argv })}\n`);
if (argv.includes("-O")) process.exit(0);
const at = argv.indexOf("gentle-shell-server");
if (at < 0) {
  process.stderr.write("fake-ssh: no remote command\n");
  process.exit(255);
}
const server = fileURLToPath(new URL("./fake-server.ts", import.meta.url));
const child = spawn(process.execPath, [server, ...argv.slice(at + 1)], { stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 1));
