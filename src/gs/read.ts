/** `gs read` (stub; implemented by T2). */
import type { GsContext } from "./cli.ts";

export async function runRead(ctx: GsContext, _args: string[]): Promise<number> {
  ctx.stderr("gs read: not implemented\n");
  return 1;
}
