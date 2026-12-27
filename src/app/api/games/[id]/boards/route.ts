import { json } from "@/server/session";
import { nextGameRequest } from "@/server/hostRequest";
import { boardsForNext } from "@/server/boards";

/**
 * Boards this room could play next, for the "change board" pickers on the host screen: ones never
 * played first, then the longest ago. Titles only. A device paired with this game may ask too.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const found = await nextGameRequest((await ctx.params).id);
  if (found instanceof Response) return found;
  const { game, who, user } = found;
  return json({ boards: await boardsForNext(user, who.grantUntil ? game.ownerId : null) });
}
