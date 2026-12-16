import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerCasey } from "../extensions/casey.ts";

const made: string[] = [];
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

function fakePi() {
  const events: string[] = [];
  const commands: string[] = [];
  const renderers: string[] = [];
  const options = new Map<string, { description?: string; handler: (args: string, ctx: unknown) => unknown; getArgumentCompletions?: (p: string) => unknown }>();
  const sentMessages: unknown[][] = [];
  const pi = {
    sendMessage: (...a: unknown[]) => void sentMessages.push(a),
    on: (name: string) => void events.push(name),
    registerCommand: (name: string, o: never) => {
      commands.push(name);
      options.set(name, o);
    },
    registerMessageRenderer: (name: string) => void renderers.push(name),
  };
  return { pi: pi as never, events, commands, renderers, options, sentMessages };
}
const agentDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), "casey-ext-"));
  made.push(d);
  return d;
};

test("S4: handlers and both commands are registered before the optional pi-tui import settles", () => {
  const f = fakePi();
  void registerCasey(f.pi, { agentDir: agentDir(), loadTui: () => new Promise(() => {}) });
  assert.deepEqual(f.commands.sort(), ["casey", "casey-nota", "casey-note"]);
  assert.ok(f.events.includes("session_start") && f.events.includes("session_shutdown") && f.events.includes("input"));
  assert.deepEqual(f.renderers, []);
});

test("S4: a failing pi-tui import still leaves everything registered, without renderer", async () => {
  const f = fakePi();
  await registerCasey(f.pi, {
    agentDir: agentDir(),
    loadTui: async () => {
      throw new Error("boom");
    },
  });
  assert.deepEqual(f.commands.sort(), ["casey", "casey-nota", "casey-note"]);
  assert.deepEqual(f.renderers, []);
});

test("S4: the renderer is registered after the import resolves", async () => {
  const f = fakePi();
  await registerCasey(f.pi, { agentDir: agentDir() });
  assert.deepEqual(f.renderers, ["casey.note", "casey.nota"]);
});

test("S2/S4: /casey-nota alias still posts a note with the new casey.note type and is described as deprecated, not a keyword list", async () => {
  const f = fakePi();
  await registerCasey(f.pi, { agentDir: agentDir(), loadTui: async () => null });
  const alias = f.options.get("casey-nota")!;
  const note = f.options.get("casey-note")!;
  await alias.handler("hola", { hasUI: false });
  await note.handler("hola", { hasUI: false });
  assert.deepEqual(f.sentMessages[0], f.sentMessages[1]);
  assert.deepEqual(f.sentMessages[0], [{ customType: "casey.note", content: "[Casey] hola", display: true }, { triggerTurn: false }]);
  assert.match(note.description!, /\/casey-note <text>/);
  assert.doesNotMatch(note.description!, /nota|texto/i);
});

test("S2/S3: the /casey description lists only English keywords", async () => {
  const f = fakePi();
  await registerCasey(f.pi, { agentDir: agentDir(), loadTui: async () => null });
  const d = f.options.get("casey")!.description!;
  assert.match(d, /status \| list \| pause \| resume/);
  assert.doesNotMatch(d, /estado|lista|pausar|reanudar|texto/i);
  const values = (f.options.get("casey")!.getArgumentCompletions!("") as { value: string }[]).map((i) => i.value);
  assert.deepEqual(values, ["status", "list", "pause", "resume"]);
});

test("deprecated Spanish aliases log one casey.log line per use; English names log none", async () => {
  const f = fakePi();
  const dir = agentDir();
  await registerCasey(f.pi, { agentDir: dir, loadTui: async () => null });
  const ctx = { hasUI: false, cwd: "/w", sessionManager: { getSessionId: () => "s1", getSessionFile: () => undefined, getSessionName: () => undefined } };
  const readAliases = () => {
    let text = "";
    try {
      text = readFileSync(join(dir, "casey", "casey.log"), "utf8");
    } catch {
      return [];
    }
    return text.trim().split("\n").map((l) => JSON.parse(l)).filter((j) => j.msg === "deprecated alias used").map((j) => j.alias);
  };
  await f.options.get("casey-note")!.handler("hola", ctx);
  await f.options.get("casey")!.handler("status", ctx);
  assert.deepEqual(readAliases(), []);
  await f.options.get("casey-nota")!.handler("hola", ctx);
  await f.options.get("casey")!.handler("estado", ctx);
  await f.options.get("casey")!.handler("  Pausar ", ctx);
  await f.options.get("casey")!.handler("estado del build?", ctx);
  assert.deepEqual(readAliases(), ["/casey-nota", "/casey estado", "/casey pausar"]);
});
