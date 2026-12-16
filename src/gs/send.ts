/**
 * `gs send <id> <texto...> [--confirm] [--steer|--follow-up] [--re <requestId>] [--timeout <s>] [--no-wait] [--json]`
 *
 * Writes ONE `prompt` into a session as `[Casey] ...`. Without `--confirm` nothing is sent (exit 1).
 * `extension_ui_request` dialogs are only reported (`[waiting] ...`), never answered.
 */
import { redact } from "../redact.ts";
import type { GsContext } from "./cli.ts";
import { EXIT, GsError } from "./transport.ts";
import { buildMessage, sendPrompt, type StreamingBehavior } from "./write.ts";

export const DEFAULT_SETTLE_TIMEOUT_S = 300;
export const MAX_SETTLE_TIMEOUT_S = 86400;
const DIALOGS = new Set(["select", "confirm", "input", "editor"]);
const USAGE = "usage: gs send <id> <texto...> [--confirm] [--steer|--follow-up] [--re <requestId>] [--timeout <s>] [--no-wait] [--json]";

interface SendOptions {
  id: string;
  text: string;
  confirm: boolean;
  mode?: StreamingBehavior;
  re?: string;
  timeoutS: number;
  wait: boolean;
}

function parseSendArgs(args: string[]): SendOptions {
  const words: string[] = [];
  let confirm = false;
  let steer = false;
  let followUp = false;
  let re: string | undefined;
  let timeoutS = DEFAULT_SETTLE_TIMEOUT_S;
  let wait = true;
  const value = (name: string, i: number, arg: string): string => {
    const v = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : args[i + 1];
    if (v === undefined || v === "") throw new GsError(EXIT.USAGE, `${name} needs a value`);
    return v;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      words.push(...args.slice(i + 1));
      break;
    }
    const name = arg.startsWith("--") ? arg.split("=")[0]! : arg;
    if (name === "--confirm") confirm = true;
    else if (name === "--steer") steer = true;
    else if (name === "--follow-up") followUp = true;
    else if (name === "--no-wait") wait = false;
    else if (name === "--re" || name === "--timeout") {
      const v = value(name, i, arg);
      if (!arg.includes("=")) i++;
      if (name === "--re") {
        if (!/^[A-Za-z0-9._-]{1,64}$/.test(v)) throw new GsError(EXIT.USAGE, "--re needs a requestId (letters, digits, . _ -)");
        re = v;
      } else {
        if (!/^[0-9]{1,6}$/.test(v) || Number(v) < 1 || Number(v) > MAX_SETTLE_TIMEOUT_S) {
          throw new GsError(EXIT.USAGE, `--timeout needs an integer number of seconds between 1 and ${MAX_SETTLE_TIMEOUT_S}`);
        }
        timeoutS = Number(v);
      }
    } else if (arg.startsWith("-") && arg.length > 1) throw new GsError(EXIT.USAGE, `unknown option for send: ${arg} (use -- before text that starts with "-")`);
    else words.push(arg);
  }
  if (steer && followUp) throw new GsError(EXIT.USAGE, "--steer and --follow-up are mutually exclusive");
  const [id, ...rest] = words;
  if (id === undefined) throw new GsError(EXIT.USAGE, USAGE);
  const text = rest.join(" ").trim();
  if (!text) throw new GsError(EXIT.USAGE, `send needs a text\n${USAGE}`);
  return { id, text, confirm, mode: steer ? "steer" : followUp ? "followUp" : undefined, re, timeoutS, wait };
}

const flat = (text: string, max = 120): string => {
  const one = redact(text).replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

export async function runSend(ctx: GsContext, args: string[]): Promise<number> {
  const opts = parseSendArgs(args);
  const message = buildMessage(opts.text, opts.re);

  if (!opts.confirm) {
    const behavior = opts.mode
      ? `${opts.mode} (forced by --${opts.mode === "steer" ? "steer" : "follow-up"})`
      : "followUp if the session is streaming, otherwise none";
    ctx.stdout(
      `gs send: dry run, nothing was sent (add --confirm after the user explicitly asked for it)\n` +
        `  session:   ${opts.id}\n  message:   ${redact(message)}\n  streaming: ${behavior}\n` +
        `  wait:      ${opts.wait ? `agent_settled (timeout ${opts.timeoutS} s)` : "no (--no-wait)"}\n`,
    );
    return EXIT.USAGE;
  }

  const session = await ctx.resolve(opts.id);
  const rpc = ctx.openRpc(session.id);
  const note = (line: string): void => (ctx.json ? ctx.stderr(`${line}\n`) : ctx.stdout(`${line}\n`));
  try {
    let settled = false;
    // Only settle events received after the prompt response count; earlier ones belong to a previous turn.
    let accepted = false;
    let onSettled: () => void = () => {};
    let onClosed: (e: GsError) => void = () => {};
    const settledP = new Promise<void>((resolve, reject) => {
      onSettled = () => ((settled = true), resolve());
      onClosed = reject;
    });
    settledP.catch(() => {});
    rpc.on("event", (e: any) => {
      if (e?.type === "agent_settled") {
        if (accepted) onSettled();
      }
      else if (e?.type === "extension_ui_request" && DIALOGS.has(e.method)) {
        note(`[waiting] ${flat(String(e.method), 20)}: ${flat(String(e.title ?? ""))}`);
      }
    });
    rpc.on("close", () => !settled && onClosed(new GsError(EXIT.SERVER, "server closed the connection before the session settled")));
    // The server closing while the prompt is still in flight is reported by the request itself.

    const state = (await rpc.request("get_state")) as { isStreaming?: unknown } | null;
    const streamingBehavior: StreamingBehavior | undefined = opts.mode ?? (state?.isStreaming === true ? "followUp" : undefined);
    const { disposition } = await sendPrompt(rpc, message, streamingBehavior);
    accepted = true;

    if (!opts.wait || disposition === "handled") {
      ctx.stdout(ctx.json ? `${JSON.stringify({ id: session.id, disposition })}\n` : `sent (${disposition})\n`);
      return EXIT.OK;
    }
    if (!ctx.json) note(`sent (${disposition}), waiting for agent_settled...`);

    let timer: NodeJS.Timeout | undefined;
    const timeoutP = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new GsError(EXIT.TIMEOUT, `no agent_settled within ${opts.timeoutS} s`)), opts.timeoutS * 1000);
    });
    try {
      await Promise.race([settledP, timeoutP]);
    } catch (error) {
      // The prompt WAS accepted: say so loudly so nobody resends it.
      const why = error instanceof GsError ? error.message : String(error);
      const line =
        error instanceof GsError && error.code === EXIT.TIMEOUT
          ? `delivered (disposition: ${disposition}) but no agent_settled within ${opts.timeoutS} s; do not resend (session ${session.id})`
          : `delivered (disposition: ${disposition}) but ${why}; do not resend (session ${session.id})`;
      if (ctx.json) ctx.stdout(`${JSON.stringify({ id: session.id, disposition, delivered: true, settled: false, error: line })}\n`);
      throw new GsError(error instanceof GsError ? error.code : EXIT.SERVER, line);
    } finally {
      clearTimeout(timer);
    }
    const data = (await rpc.request("get_last_assistant_text")) as { text?: unknown } | null;
    const text = typeof data?.text === "string" ? redact(data.text) : "";
    ctx.stdout(ctx.json ? `${JSON.stringify({ id: session.id, disposition, text }, null, 2)}\n` : text ? `${text}\n` : "");
    return EXIT.OK;
  } finally {
    await rpc.close();
  }
}
