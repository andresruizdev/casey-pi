import { test } from "node:test";
import assert from "node:assert/strict";
import { createNoteRenderer, loadTui } from "../src/render.ts";

const theme = {
  fg: (c: string, t: string) => `<${c}>${t}</${c}>`,
  bg: (_c: string, t: string) => t,
  bold: (t: string) => t,
};

test("S4: note renderer builds a bordered Casey card with the note text", async () => {
  const tui = await loadTui();
  assert.ok(tui, "pi-tui is a dev dependency");
  const render = createNoteRenderer(tui!);
  const comp = render({ role: "custom", customType: "casey.nota", content: "[Casey] revisa el build", display: true, timestamp: 0 }, { expanded: false, outputPad: 1 } as never, theme as never);
  assert.ok(comp);
  const out = comp!.render(60).join("\n");
  assert.match(out, /Casey/);
  assert.match(out, /revisa el build/);
  assert.doesNotMatch(out, /\[Casey\] \[Casey\]/);
});

test("S4: renderer never throws on odd content", async () => {
  const tui = (await loadTui())!;
  const render = createNoteRenderer(tui);
  assert.doesNotThrow(() => render({ role: "custom", customType: "casey.nota", content: [{ type: "text", text: "x" }] as never, display: true, timestamp: 0 }, {} as never, theme as never));
  assert.equal(render(null as never, {} as never, theme as never), undefined);
});

test("S4: loadTui resolves null for a missing module instead of throwing", async () => {
  assert.equal(await loadTui("@earendil-works/does-not-exist"), null);
});

test("S4: wrapped lines of the note keep the bar and fit the width", async () => {
  const tui = (await loadTui())!;
  const render = createNoteRenderer(tui);
  const long = "uno dos tres cuatro cinco seis siete ocho nueve diez once doce";
  const comp = render({ role: "custom", customType: "casey.nota", content: `[Casey] ${long}`, display: true, timestamp: 0 }, { outputPad: 1 } as never, theme as never)!;
  const lines = comp.render(24).filter((l) => l.trim() !== "");
  assert.ok(lines.length > 3, "the body wrapped");
  for (const l of lines) assert.match(l, /<accent>┃<\/accent>/);
  assert.equal(lines.map((l) => l.replace(/<[^>]+>/g, "")).join(" ").includes("doce"), true);
});
