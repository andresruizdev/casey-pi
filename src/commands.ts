/** `/casey` subcommands: keyword parsing, completions and result texts. Pure functions. */
import type { LastEvent, RequestRecord } from "./state.ts";

export const SUBCOMMANDS = ["status", "list", "pause", "resume"] as const;
export type Subcommand = (typeof SUBCOMMANDS)[number];

/** Deprecated Spanish names: still accepted, never completed or described. */
const ALIASES: Record<string, Subcommand> = { estado: "status", lista: "list", pausar: "pause", reanudar: "resume" };

const DESCRIPTIONS: Record<Subcommand, string> = {
  status: "Show pending requests and the last event",
  list: "Recent requests and their status",
  pause: "Stop sending automatic events (all sessions)",
  resume: "Resume sending automatic events",
};

/** Exact keyword rule: the whole argument must be one keyword (trimmed, case-insensitive). */
/** The deprecated Spanish alias used in `args` (e.g. "estado"), or null. */
export function deprecatedAlias(args: string): string | null {
  if (typeof args !== "string") return null;
  const word = args.trim().toLowerCase();
  return Object.hasOwn(ALIASES, word) ? word : null;
}

export function parseSubcommand(args: string): Subcommand | null {
  if (typeof args !== "string") return null;
  const word = args.trim().toLowerCase();
  if ((SUBCOMMANDS as readonly string[]).includes(word)) return word as Subcommand;
  return Object.hasOwn(ALIASES, word) ? ALIASES[word]! : null;
}

export interface CompletionItem {
  value: string;
  label: string;
  description: string;
}

export function completions(prefix: string): CompletionItem[] | null {
  const p = (typeof prefix === "string" ? prefix : "").trimStart().toLowerCase();
  const items = SUBCOMMANDS.filter((k) => k.startsWith(p)).map((k) => ({ value: k, label: k, description: DESCRIPTIONS[k] }));
  return items.length > 0 ? items : null;
}

export const shortId = (id: string): string => id.slice(0, 8);

export function formatStatus(i: {
  active: boolean;
  issue: string | null;
  pausedSince: string | null | undefined;
  paused: boolean;
  pending: number;
  last: LastEvent | null;
}): string {
  const head = i.active ? "Casey: active" : `Casey: disabled${i.issue ? ` (${i.issue})` : ""}`;
  const pause = i.paused ? `Sending: paused${i.pausedSince ? ` since ${i.pausedSince}` : ""}` : "Sending: active";
  const last = i.last ? `Last event: ${i.last.type} #${i.last.seq} (${i.last.status}) ${i.last.at}` : "Last event: none";
  return [head, pause, `Pending: ${i.pending}`, last].join("\n");
}

export function formatList(requests: RequestRecord[]): string {
  if (requests.length === 0) return "Casey: no requests";
  const lines = [...requests].reverse().map((r) => `${shortId(r.id)} ${r.status} ${r.text}`);
  return ["Casey: recent requests", ...lines].join("\n");
}

export const WIDGET_MAX_LINES = 6;

export function widgetLines(requests: RequestRecord[], pendingIds: string[]): string[] | undefined {
  const lines = requests
    .filter((r) => pendingIds.includes(r.id))
    .slice(-WIDGET_MAX_LINES)
    .map((r) => `• ${shortId(r.id)} ${r.status} ${r.text}`);
  return lines.length > 0 ? lines : undefined;
}
