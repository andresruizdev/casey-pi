/**
 * Transport for `gs`: runs `gentle-shell-server` locally or over SSH.
 * Only `list --json` and `rpc <id>` are ever built; never `sh -c`, never a free-form command.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Process exit codes of `gs`. */
export const EXIT = { OK: 0, USAGE: 1, NOT_FOUND: 2, SERVER: 3, TIMEOUT: 4 } as const;

export class GsError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "GsError";
    this.code = code;
  }
}

export interface TransportOptions {
  /** SSH host; when set, the server runs remotely. */
  host?: string;
  port?: number | string;
  /** SSH identity file (`-i`). */
  identityFile?: string;
  /** Local server command (words split on whitespace); default `gentle-shell-server`. */
  serverBin?: string;
  /** ssh binary (words split on whitespace); default `ssh`. */
  sshBin?: string;
  /** Timeout of `list --json` in ms (default 15000). */
  listTimeoutMs?: number;
}

export interface CommandLine {
  command: string;
  args: string[];
}

export interface Transport {
  commandLine(serverArgs: string[]): CommandLine;
  /** Runs `list --json` and resolves with its stdout. */
  list(): Promise<string>;
  /** Spawns `rpc <id>` (stdio piped). The id is validated first. */
  rpc(id: string): ChildProcess;
  /** Ends the shared SSH master (`ssh -O exit`) and removes its socket directory. */
  close(): Promise<void>;
}

const ID_PATTERN = /^[0-9a-fA-F][0-9a-fA-F-]*$/;

/** Server ids are hex (with dashes for uuid-like ids); anything else never reaches a command line. */
export function validateId(id: string): string {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) {
    throw new GsError(EXIT.NOT_FOUND, `invalid session id: ${JSON.stringify(String(id).slice(0, 40))}`);
  }
  return id;
}

function words(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

export function createTransport(options: TransportOptions): Transport {
  const { host } = options;
  if (host !== undefined) {
    if (!host || host.startsWith("-") || /[\s\0]/.test(host)) throw new GsError(EXIT.USAGE, `invalid host: ${JSON.stringify(host)}`);
  }
  if (options.port !== undefined && !/^\d{1,5}$/.test(String(options.port))) {
    throw new GsError(EXIT.USAGE, `invalid port: ${JSON.stringify(String(options.port))}`);
  }
  const sshWords = words(options.sshBin ?? "ssh");
  const serverWords = words(options.serverBin ?? "gentle-shell-server");
  let socketDir: string | undefined;
  let spawned = false;

  const controlPath = (): string => {
    socketDir ??= mkdtempSync(join(tmpdir(), "gs-ssh-"));
    return join(socketDir, "m");
  };
  const portArgs = (): string[] => (options.port !== undefined ? ["-p", String(options.port)] : []);

  const commandLine = (serverArgs: string[]): CommandLine => {
    if (host === undefined) {
      return { command: serverWords[0]!, args: [...serverWords.slice(1), ...serverArgs] };
    }
    return {
      command: sshWords[0]!,
      args: [
        ...sshWords.slice(1),
        "-T", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes",
        ...portArgs(),
        ...(options.identityFile !== undefined ? ["-i", options.identityFile] : []),
        "-o", "ControlMaster=auto", "-o", `ControlPath=${controlPath()}`, "-o", "ControlPersist=60",
        host, "gentle-shell-server", ...serverArgs,
      ],
    };
  };

  const start = (serverArgs: string[]): ChildProcess => {
    const { command, args } = commandLine(serverArgs);
    spawned = true;
    return spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
  };

  return {
    commandLine,
    rpc(id) {
      return start(["rpc", validateId(id)]);
    },
    list() {
      return new Promise((resolve, reject) => {
        const child = start(["list", "--json"]);
        child.stdin!.on("error", () => {});
        child.stdin!.end();
        let out = "";
        let err = "";
        let done = false;
        const finish = (fn: () => void) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          fn();
        };
        const timer = setTimeout(() => {
          child.kill("SIGTERM");
          finish(() => reject(new GsError(EXIT.TIMEOUT, "timeout waiting for `list --json`")));
        }, options.listTimeoutMs ?? 15000);
        child.stdout!.setEncoding("utf8").on("data", (d: string) => (out += d));
        child.stderr!.setEncoding("utf8").on("data", (d: string) => (err += d));
        child.on("error", (e) => finish(() => reject(new GsError(EXIT.SERVER, `cannot run server: ${e.message}`))));
        child.on("close", (code, signal) =>
          finish(() => {
            if (code === 0) resolve(out);
            else reject(new GsError(EXIT.SERVER, `server failed (${signal ?? `exit ${code}`}): ${err.trim() || "no output"}`));
          }),
        );
      });
    },
    async close() {
      if (socketDir === undefined) return;
      const dir = socketDir;
      socketDir = undefined;
      try {
        if (host !== undefined && spawned) {
          spawnSync(sshWords[0]!, [...sshWords.slice(1), "-O", "exit", "-o", `ControlPath=${join(dir, "m")}`, ...portArgs(), host], {
            stdio: "ignore",
            timeout: 5000,
          });
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
