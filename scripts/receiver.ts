/**
 * Minimal Casey webhook receiver for local verification. It checks the
 * HMAC signature, rejects stale timestamps and repeated event ids (signed body `id`), and prints
 * each accepted event. It is a reference for the gateway, not production code.
 *
 *   CASEY_WEBHOOK_SECRET=... node scripts/receiver.ts [port] [--tls-cert c.pem --tls-key k.pem]
 */
import { createServer as createHttp, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttps } from "node:https";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { verify } from "../src/sign.ts";
import type { CaseyEvent } from "../src/payload.ts";

export interface Received {
  event: CaseyEvent;
  headers: Record<string, string>;
  at: number;
}

export interface ReceiverOptions {
  secret: string;
  port?: number;
  tls?: { cert: string; key: string };
  /** Status to answer instead of processing (simulates a down gateway). */
  failWith?: () => number | undefined;
  onEvent?: (r: Received) => void;
}

export async function startReceiver(opts: ReceiverOptions) {
  const accepted: Received[] = [];
  const rejected: { reason: string; at: number }[] = [];
  const seen = new Set<string>();

  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const forced = opts.failWith?.();
      if (forced) {
        res.writeHead(forced).end();
        return;
      }
      const body = Buffer.concat(chunks).toString("utf8");
      const headers = Object.fromEntries(
        Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(",") : (v ?? "")]),
      );
      const check = verify(opts.secret, headers, body);
      if (!check.ok) {
        rejected.push({ reason: check.reason, at: Date.now() });
        res.writeHead(401).end(check.reason);
        return;
      }
      // Dedupe on the signed body id: the X-Casey-Event-Id header is not covered by the HMAC.
      let event: CaseyEvent;
      try {
        event = JSON.parse(body) as CaseyEvent;
        if (typeof event !== "object" || event === null || typeof event.id !== "string" || !event.id) throw new Error("no id");
      } catch {
        res.writeHead(400).end("malformed body");
        return;
      }
      if (seen.has(event.id)) {
        res.writeHead(200).end("duplicate");
        return;
      }
      seen.add(event.id);
      const received = { event, headers, at: Date.now() };
      accepted.push(received);
      opts.onEvent?.(received);
      res.writeHead(200).end("ok");
    });
  };

  const server = opts.tls ? createHttps({ cert: opts.tls.cert, key: opts.tls.key }, handler) : createHttp(handler);
  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    accepted,
    rejected,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

if (import.meta.main) {
  const secret = process.env.CASEY_WEBHOOK_SECRET;
  if (!secret) {
    console.error("Set CASEY_WEBHOOK_SECRET to the shared webhook secret.");
    process.exit(2);
  }
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const cert = flag("--tls-cert");
  const key = flag("--tls-key");
  const port = Number(args.find((a) => /^\d+$/.test(a)) ?? 8787);
  const r = await startReceiver({
    secret,
    port,
    tls: cert && key ? { cert: readFileSync(cert, "utf8"), key: readFileSync(key, "utf8") } : undefined,
    onEvent: ({ event }) => console.log(JSON.stringify(event)),
  });
  console.error(`casey receiver listening on ${cert ? "https" : "http"}://127.0.0.1:${r.port}`);
}
