import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerCasey } from "../extensions/casey.ts";

const made: string[] = [];
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

function fakePi() {
  const events: string[] = [];
  const commands: string[] = [];
  const renderers: string[] = [];
  const pi = {
    on: (name: string) => void events.push(name),
    registerCommand: (name: string) => void commands.push(name),
    registerMessageRenderer: (name: string) => void renderers.push(name),
  };
  return { pi: pi as never, events, commands, renderers };
}
const agentDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), "casey-ext-"));
  made.push(d);
  return d;
};

test("S4: handlers and both commands are registered before the optional pi-tui import settles", () => {
  const f = fakePi();
  void registerCasey(f.pi, { agentDir: agentDir(), loadTui: () => new Promise(() => {}) });
  assert.deepEqual(f.commands.sort(), ["casey", "casey-nota"]);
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
  assert.deepEqual(f.commands.sort(), ["casey", "casey-nota"]);
  assert.deepEqual(f.renderers, []);
});

test("S4: the renderer is registered after the import resolves", async () => {
  const f = fakePi();
  await registerCasey(f.pi, { agentDir: agentDir() });
  assert.deepEqual(f.renderers, ["casey.nota"]);
});
