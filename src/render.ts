/**
 * Optional TUI card for `casey.note` messages (and the legacy `casey.nota`). `@earendil-works/pi-tui` is an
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

/** Word-wraps plain text to `width` columns (long words are split); keeps explicit newlines. */
function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (let word of para.split(/\s+/).filter(Boolean)) {
      while (word.length > width) {
        if (line) out.push(line), (line = "");
        out.push(word.slice(0, width));
        word = word.slice(width);
      }
      if (!line) line = word;
      else if (line.length + 1 + word.length <= width) line += ` ${word}`;
      else out.push(line), (line = word);
    }
    out.push(line);
  }
  return out;
}

/** Builds the renderer; the component it returns is a colored Box, or undefined when it cannot draw. */
export function createNoteRenderer(tui: TuiModule) {
  return (message: object | null, options: { outputPad?: number } | undefined, theme: ThemeLike): { render(width: number): string[] } | undefined => {
    try {
      if (!message) return undefined;
      let body = plain((message as { content?: unknown }).content).trim();
      if (body.startsWith(PREFIX)) body = body.slice(PREFIX.length).trim();
      const box = new tui.Box(options?.outputPad ?? 1, 1, (t) => theme.bg("customMessageBg", t));
      const bar = theme.fg("accent", "┃");
      const pad = options?.outputPad ?? 1;
      box.addChild({
        invalidate() {},
        render(width: number): string[] {
          const inner = Math.max(8, width - 2 * pad - 2);
          return [`${bar} ${theme.fg("accent", "Casey")}`, ...wrap(body, inner).map((l) => `${bar} ${l}`)];
        },
      });
      return box as unknown as { render(width: number): string[] };
    } catch {
      return undefined;
    }
  };
}
