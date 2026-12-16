/** `gs` argument parsing, shared context and subcommand dispatch. */
import { RpcClient, DEFAULT_TIMEOUT_MS } from "./rpc.ts";
import { loadSessions, resolveSession, type Session } from "./sessions.ts";
import { EXIT, GsError, createTransport, type Transport, type TransportOptions } from "./transport.ts";
import { runList } from "./list.ts";
import { runRead } from "./read.ts";
import { runTail } from "./tail.ts";
import { runSend } from "./send.ts";

/** Shared by every subcommand. */
export interface GsContext {
  transport: Transport;
  options: TransportOptions;
  json: boolean;
  timeoutMs: number;
  stdout(text: string): void;
  stderr(text: string): void;
  /** Resolves `<id>` (server id, pi session id, or unique prefix) through the id table; throws GsError (exit 2). */
  resolve(query: string): Promise<Session>;
  /** Opens a read-only RPC client on a server session id. The caller must `close()` it. */
  openRpc(serverId: string): RpcClient;
  /** Every session with its `get_state` data. */
  sessions(): Promise<Session[]>;
}

export interface GsIo {
  stdout(text: string): void;
  stderr(text: string): void;
}

export const HELP = `gs - access to Gentle Shell sessions (read-only, except send)

Usage:
  gs [options] list                      list sessions (table + total)
  gs [options] read <id> [--last N] [--full] [--last-text]
  gs [options] tail <id>
  gs [options] send <id> <texto...> [--confirm] [--steer|--follow-up] [--re <requestId>]
                                    [--timeout <s>] [--no-wait]
      Sends ONE '[Casey] <texto>' prompt (followUp when the session is streaming) and prints the
      last assistant text once agent_settled arrives. Without --confirm it only shows what it would
      send and exits 1. Only on the user's explicit request. Never answers ui requests ([waiting] lines).
      Default timeout 300 s (exit 4). Use -- before text starting with "-".

Options:
  --host <host>   SSH host (env GS_HOST); without it the server runs locally
  --port <port>   SSH port (env GS_SSH_PORT)
  --key <file>    SSH identity file (env GS_SSH_KEY)
  --json          machine-readable output
  --help          this help

Env: GS_SERVER_BIN (local server command), GS_RPC_TIMEOUT_MS (default ${DEFAULT_TIMEOUT_MS}).
<id> is the server id, the pi session id, or a unique prefix of either.
Exit codes: 0 ok, 1 usage, 2 not found/ambiguous, 3 server/SSH/denied, 4 timeout.
`;

export interface ParsedArgs {
  host?: string;
  port?: string;
  identity?: string;
  json: boolean;
  help: boolean;
  command?: string;
  rest: string[];
}

const VALUE_FLAGS: Record<string, "host" | "port" | "identity"> = { "--host": "host", "--port": "port", "--key": "identity" };

/** Global flags are accepted anywhere; everything else is left for the subcommand. */
export function parseArgs(argv: string[], env: Record<string, string | undefined>): ParsedArgs {
  const parsed: ParsedArgs = { json: false, help: false, rest: [] };
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const name = eq > 0 ? arg.slice(0, eq) : arg;
    const field = VALUE_FLAGS[name];
    if (field) {
      const value = eq > 0 ? arg.slice(eq + 1) : argv[++i];
      if (value === undefined || value === "") throw new GsError(EXIT.USAGE, `${name} needs a value`);
      parsed[field] = value;
    } else if (arg === "--json") parsed.json = true;
    else if (arg === "--help" || arg === "-h") parsed.help = true;
    else positional.push(arg);
  }
  parsed.host ??= env.GS_HOST || undefined;
  parsed.port ??= env.GS_SSH_PORT || undefined;
  parsed.identity ??= env.GS_SSH_KEY || undefined;
  [parsed.command, ...parsed.rest] = positional;
  return parsed;
}

export function makeContext(parsed: ParsedArgs, env: Record<string, string | undefined>, io: GsIo): GsContext {
  const options: TransportOptions = {
    host: parsed.host,
    port: parsed.port,
    identityFile: parsed.identity,
    serverBin: env.GS_SERVER_BIN || undefined,
    sshBin: env.GS_SSH_BIN || undefined,
  };
  const transport = createTransport(options);
  const timeout = Number(env.GS_RPC_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS;
  let cached: Promise<Session[]> | undefined;
  // One at a time over SSH so connections reuse the master instead of racing to create it.
  const sessions = () => (cached ??= loadSessions(transport, { timeoutMs, concurrency: options.host ? 1 : 4 }));
  return {
    transport,
    options,
    json: parsed.json,
    timeoutMs,
    stdout: io.stdout,
    stderr: io.stderr,
    sessions,
    resolve: async (query) => resolveSession(await sessions(), query),
    openRpc: (serverId) => new RpcClient(transport.rpc(serverId), { timeoutMs }),
  };
}

/** Runs `gs`; resolves with the process exit code. */
export async function main(argv: string[], env: Record<string, string | undefined>, io: GsIo): Promise<number> {
  let ctx: GsContext | undefined;
  try {
    const parsed = parseArgs(argv, env);
    if (parsed.help) {
      io.stdout(HELP);
      return EXIT.OK;
    }
    if (!parsed.command) {
      io.stderr(HELP);
      return EXIT.USAGE;
    }
    const run = ({ list: runList, read: runRead, tail: runTail, send: runSend } as Record<string, (c: GsContext, a: string[]) => Promise<number>>)[parsed.command];
    if (!run) throw new GsError(EXIT.USAGE, `unknown command: ${parsed.command} (try gs --help)`);
    ctx = makeContext(parsed, env, io);
    return await run(ctx, parsed.rest);
  } catch (error) {
    if (error instanceof GsError) {
      io.stderr(`gs: ${error.message}\n`);
      return error.code;
    }
    io.stderr(`gs: unexpected error: ${error instanceof Error ? error.message : String(error)}\n`);
    return EXIT.SERVER;
  } finally {
    await ctx?.transport.close();
  }
}
