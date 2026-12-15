/** `gs tail` (stub; implemented by T3). */
import type { GsContext } from "./cli.ts";

export async function runTail(ctx: GsContext, _args: string[]): Promise<number> {
  ctx.stderr("gs tail: not implemented\n");
  return 1;
}
