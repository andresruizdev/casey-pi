/**
 * Optional TUI card for `casey.nota` messages. `@earendil-works/pi-tui` is an
 * optional peer: it is imported dynamically and everything here is skipped when
 * it is missing (RPC/Desktop and print mode never draw it).
 */

export interface TuiModule {
  Box: new (padX: number, padY: number, bg?: (t: string) => string) => { addChild(c: unknown): void };
  Text: new (text: string, padX: number, padY: number) => unknown;
}

interface ThemeLike {
  fg(color: string, text: string): string;
  bg(color: string, text: string): string;
}

const PREFIX = "[Casey]";

export async function loadTui(specifier = "@earendil-works/pi-tui"): Promise<TuiModule | null> {
  try {
    const m = (await import(specifier)) as Partial<TuiModule>;
    return typeof m.Box === "function" && typeof m.Text === "function" ? (m as TuiModule) : null;
  } catch {
    return null;
  }
}

function plain(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((p: { text?: unknown }) => (typeof p?.text === "string" ? p.text : "")).join(" ");
  }
  return "";
}

/** Builds the renderer; the component it returns is a colored Box, or undefined when it cannot draw. */
export function createNoteRenderer(tui: TuiModule) {
  return (message: object | null, options: { outputPad?: number } | undefined, theme: ThemeLike): { render(width: number): string[] } | undefined => {
    try {
      if (!message) return undefined;
      let body = plain((message as { content?: unknown }).content).trim();
      if (body.startsWith(PREFIX)) body = body.slice(PREFIX.length).trim();
      const box = new tui.Box(options?.outputPad ?? 1, 1, (t) => theme.bg("customMessageBg", t));
      box.addChild(new tui.Text(`${theme.fg("accent", "┃ Casey")}\n${theme.fg("accent", "┃")} ${body}`, 0, 0));
      return box as unknown as { render(width: number): string[] };
    } catch {
      return undefined;
    }
  };
}
