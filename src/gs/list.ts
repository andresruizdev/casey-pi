/** `gs list`: sessions table (or JSON) with the total. */
import { redact } from "../redact.ts";
import type { GsContext } from "./cli.ts";
import { EXIT, GsError } from "./transport.ts";

/** One line, no control characters, redacted. */
const clean = (text: string): string => redact(text).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim();

export async function runList(ctx: GsContext, args: string[]): Promise<number> {
  if (args.length > 0) throw new GsError(EXIT.USAGE, `list takes no arguments: ${args.join(" ")}`);
  const sessions = await ctx.sessions();
  if (ctx.json) {
    ctx.stdout(
      `${JSON.stringify(
        sessions.map((s) => ({
          id: s.id,
          state: s.state,
          title: clean(s.title),
          cwd: clean(s.cwd),
          piId: s.piId,
          sessionFile: s.sessionFile === null ? null : clean(s.sessionFile),
          messageCount: s.messageCount,
          isStreaming: s.isStreaming,
        })),
        null,
        2,
      )}\n`,
    );
    return EXIT.OK;
  }
  const rows = sessions.map((s) => [
    s.id,
    s.state,
    s.piId === null ? "-" : s.piId.slice(0, 8),
    s.messageCount === null ? "-" : String(s.messageCount),
    s.isStreaming === null ? "-" : s.isStreaming ? "yes" : "no",
    clean(s.title) || "-",
    clean(s.cwd) || "-",
  ]);
  const header = ["ID", "STATE", "PI", "MESSAGES", "STREAMING", "TITLE", "CWD"];
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i]!))).join("  ");
  const out = [line(header), ...rows.map(line), `Total: ${sessions.length} ${sessions.length === 1 ? "session" : "sessions"}`];
  ctx.stdout(`${out.join("\n")}\n`);
  return EXIT.OK;
}
