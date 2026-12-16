/** `/casey` subcommands: keyword parsing, completions and result texts. Pure functions. */
import type { LastEvent, RequestRecord } from "./state.ts";

export const SUBCOMMANDS = ["estado", "lista", "pausar", "reanudar"] as const;
export type Subcommand = (typeof SUBCOMMANDS)[number];

const DESCRIPTIONS: Record<Subcommand, string> = {
  estado: "Muestra pendientes y último evento",
  lista: "Pedidos recientes y su estado",
  pausar: "Apaga el envío de eventos automáticos (todas las sesiones)",
  reanudar: "Vuelve a enviar eventos automáticos",
};

/** Exact keyword rule: the whole argument must be one keyword (trimmed, case-insensitive). */
export function parseSubcommand(args: string): Subcommand | null {
  if (typeof args !== "string") return null;
  const word = args.trim().toLowerCase();
  return (SUBCOMMANDS as readonly string[]).includes(word) ? (word as Subcommand) : null;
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

export function formatEstado(i: {
  active: boolean;
  issue: string | null;
  pausedSince: string | null | undefined;
  paused: boolean;
  pending: number;
  last: LastEvent | null;
}): string {
  const head = i.active ? "Casey: activo" : `Casey: desactivado${i.issue ? ` (${i.issue})` : ""}`;
  const pause = i.paused ? `Envío: pausado${i.pausedSince ? ` desde ${i.pausedSince}` : ""}` : "Envío: activo";
  const last = i.last ? `Último evento: ${i.last.type} #${i.last.seq} (${i.last.status}) ${i.last.at}` : "Último evento: ninguno";
  return [head, pause, `Pendientes: ${i.pending}`, last].join("\n");
}

export function formatLista(requests: RequestRecord[]): string {
  if (requests.length === 0) return "Casey: sin pedidos";
  const lines = [...requests].reverse().map((r) => `${shortId(r.id)} ${r.status} ${r.text}`);
  return ["Casey: pedidos recientes", ...lines].join("\n");
}

export const WIDGET_MAX_LINES = 6;

export function widgetLines(requests: RequestRecord[], pendingIds: string[]): string[] | undefined {
  const lines = requests
    .filter((r) => pendingIds.includes(r.id))
    .slice(-WIDGET_MAX_LINES)
    .map((r) => `• ${shortId(r.id)} ${r.status} ${r.text}`);
  return lines.length > 0 ? lines : undefined;
}
