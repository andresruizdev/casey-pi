/** Session listing, enrichment with `get_state` and the id table (relayId ⇄ piSessionId ⇄ sessionFile). */
import { RpcClient } from "./rpc.ts";
import { EXIT, GsError, type Transport } from "./transport.ts";

export interface SessionInfo {
  id: string;
  state: string;
  title: string;
  cwd: string;
}

export interface Session extends SessionInfo {
  piId: string | null;
  sessionFile: string | null;
  messageCount: number | null;
  isStreaming: boolean | null;
}

export interface SessionOptions {
  timeoutMs?: number;
  concurrency?: number;
}

export async function listSessions(transport: Transport): Promise<SessionInfo[]> {
  const raw = await transport.list();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new GsError(EXIT.SERVER, "server returned invalid JSON for `list --json`");
  }
  if (!Array.isArray(parsed)) throw new GsError(EXIT.SERVER, "server returned an unexpected `list --json` payload");
  return parsed.map((s: any) => ({
    id: String(s?.id ?? ""),
    state: String(s?.state ?? ""),
    title: String(s?.title ?? ""),
    cwd: String(s?.cwd ?? ""),
  }));
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" ? v : null);

/** Adds `get_state` data to each session; a session whose state cannot be read keeps nulls. */
export async function enrichSessions(transport: Transport, sessions: SessionInfo[], options: SessionOptions = {}): Promise<Session[]> {
  const out: Session[] = sessions.map((s) => ({ ...s, piId: null, sessionFile: null, messageCount: null, isStreaming: null }));
  let next = 0;
  const worker = async () => {
    while (next < out.length) {
      const session = out[next++]!;
      let client: RpcClient | undefined;
      try {
        client = new RpcClient(transport.rpc(session.id), { timeoutMs: options.timeoutMs });
        const data = (await client.request("get_state")) as any;
        session.piId = str(data?.sessionId);
        session.sessionFile = str(data?.sessionFile);
        session.messageCount = num(data?.messageCount);
        session.isStreaming = typeof data?.isStreaming === "boolean" ? data.isStreaming : null;
      } catch {
        /* leave nulls: listing must not fail because one session is unreadable */
      } finally {
        await client?.close();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.concurrency ?? 4, out.length) }, worker));
  return out;
}

export async function loadSessions(transport: Transport, options: SessionOptions = {}): Promise<Session[]> {
  return enrichSessions(transport, await listSessions(transport), options);
}

/** `<id>` = server id, pi session id, or a unique prefix of either. */
export function resolveSession(sessions: Session[], query: string): Session {
  const q = query.trim().toLowerCase();
  if (!q) throw new GsError(EXIT.USAGE, "missing session id");
  const exact = sessions.filter((s) => s.id.toLowerCase() === q || s.piId?.toLowerCase() === q);
  if (exact.length === 1) return exact[0]!;
  const pool = exact.length > 1 ? exact : sessions.filter((s) => s.id.toLowerCase().startsWith(q) || s.piId?.toLowerCase().startsWith(q));
  if (pool.length === 0) throw new GsError(EXIT.NOT_FOUND, `session not found: ${query}`);
  if (pool.length > 1) {
    throw new GsError(EXIT.NOT_FOUND, `ambiguous session id "${query}", matches: ${pool.map((s) => s.id).join(", ")}`);
  }
  return pool[0]!;
}
