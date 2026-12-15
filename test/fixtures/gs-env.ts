import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const FAKE_SERVER = fileURLToPath(new URL("./fake-server.ts", import.meta.url));
export const FAKE_SSH = fileURLToPath(new URL("./fake-ssh.ts", import.meta.url));

export interface FakeEnv {
  dir: string;
  env: Record<string, string>;
  log(): Array<Record<string, any>>;
  cleanup(): void;
}

/** Temp dir with a fixture + log file and the env vars that point gs at the fake server/ssh. */
export function makeFakeEnv(fixture: unknown): FakeEnv {
  const dir = mkdtempSync(join(tmpdir(), "gs-fake-"));
  const fixturePath = join(dir, "fixture.json");
  const logPath = join(dir, "log.jsonl");
  writeFileSync(fixturePath, JSON.stringify(fixture));
  return {
    dir,
    env: {
      GS_SERVER_BIN: `${process.execPath} ${FAKE_SERVER}`,
      GS_SSH_BIN: FAKE_SSH,
      GS_FAKE_FIXTURE: fixturePath,
      GS_FAKE_LOG: logPath,
    },
    log: () =>
      existsSync(logPath)
        ? readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
        : [],
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
