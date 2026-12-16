/**
 * casey-pi entry point: wires pi session events to Casey. Logic lives in
 * src/plugin.ts; this file only reads config and registers handlers.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { loadConfig, resolveAgentDir } from "../src/config.ts";
import { createLogger } from "../src/log.ts";
import { createCasey } from "../src/plugin.ts";
import { createNoteRenderer, loadTui } from "../src/render.ts";

export interface RegisterOptions {
  agentDir?: string;
  loadTui?: typeof loadTui;
}

export default async function casey(pi: ExtensionAPI): Promise<void> {
  await registerCasey(pi);
}

/** Registers everything synchronously, then the optional TUI renderer once pi-tui resolves. */
export async function registerCasey(pi: ExtensionAPI, opts: RegisterOptions = {}): Promise<void> {
  const agentDir = opts.agentDir ?? resolveAgentDir();
  const baseDir = join(agentDir, "casey");
  const log = createLogger(baseDir);
  const loaded = loadConfig({ agentDir });
  for (const issue of loaded.issues) log.warn("config issue", { issue });
  log.info("loaded", { enabled: loaded.config.enabled, sendable: loaded.sendable, dryRun: loaded.config.dryRun });

  const handlers = createCasey({ loaded, baseDir, log });

  pi.on("session_start", (event, ctx) => handlers.sessionStart(event, ctx));
  pi.on("agent_start", (event, ctx) => handlers.agentStart(event, ctx));
  pi.on("agent_end", (event, ctx) => handlers.agentEnd(event, ctx));
  pi.on("agent_before_settle", (event, ctx) => handlers.agentBeforeSettle(event, ctx));
  pi.on("agent_settled", (event, ctx) => handlers.agentSettled(event, ctx));
  pi.on("ui_prompt_start", (event, ctx) => handlers.uiPromptStart(event, ctx));
  pi.on("ui_prompt_end", (event, ctx) => handlers.uiPromptEnd(event, ctx));
  pi.on("input", (event, ctx) => handlers.input(event, ctx));
  pi.registerCommand("casey", {
    description: "Pide ayuda a Casey: /casey <texto> (envía el pedido con contexto redactado) | estado | lista | pausar | reanudar",
    getArgumentCompletions: (prefix) => handlers.completions(prefix),
    handler: async (args, ctx) => handlers.command(args, ctx),
  });
  pi.registerCommand("casey-nota", {
    description: "Deja una nota de Casey en el chat sin turno del agente: /casey-nota <texto>",
    handler: async (args, ctx) => handlers.caseyNota(args, ctx, (m, o) => pi.sendMessage(m, o)),
  });
  pi.on("session_shutdown", (event, ctx) => handlers.sessionShutdown(event, ctx));

  // Optional TUI card for notes; registered last and skipped when pi-tui is unavailable (never fatal).
  try {
    const tui = await (opts.loadTui ?? loadTui)();
    if (tui) pi.registerMessageRenderer("casey.nota", createNoteRenderer(tui) as Parameters<typeof pi.registerMessageRenderer>[1]);
  } catch (err) {
    log.warn("note renderer skipped", { error: (err as Error).message });
  }
}
