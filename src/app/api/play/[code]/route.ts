import { getManager } from "@/server/live";
import { hit } from "@/server/rateLimit";
import { clientIp, err, json } from "@/server/session";

export const dynamic = "force-dynamic";

/** Is the game with this room code still being played? (The Home Screen app asks before taking a player back in.) */
export async function GET(req: Request, ctx: { params: Promise<{ code: string }> }) {
  if (!hit(`play-live:${clientIp(req)}`, 30, 60_000)) return err("Slow down a little and try again", 429);
  const code = (await ctx.params).code;
  if (!/^[A-Za-z0-9]{3,12}$/.test(code)) return json({ live: false });
  const game = await getManager().findByCode(code);
  const cached = game && getManager().cached(game.id);
  return json({ live: !!game && game.status !== "FINISHED" && cached?.state.phase !== "finished" });
}
