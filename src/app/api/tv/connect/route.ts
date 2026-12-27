import { z } from "zod";
import { gameForUser } from "@/server/gameAccess";
import { hit } from "@/server/rateLimit";
import { apiUser, err, json } from "@/server/session";
import { normaliseTvCode, tvLinks } from "@/server/tvLinks";

const body = z.object({ code: z.string().min(1).max(20), gameId: z.string().min(1).max(40) });

/** A signed-in host shows one of their running games on the TV with this code. */
export async function POST(req: Request) {
  const user = await apiUser();
  if (user instanceof Response) return user;
  // Few enough that nobody can try codes until they hit a stranger's TV.
  if (!hit(`tv-connect:${user.id}`, 20, 10 * 60_000)) return err("Too many tries, wait a few minutes", 429);
  const parsed = body.safeParse(await req.json().catch(() => null));
  const code = parsed.success ? normaliseTvCode(parsed.data.code) : null;
  if (!parsed.success || !code) return err("That is not a TV code");
  const found = await gameForUser(parsed.data.gameId, user);
  if (!found) return err("Game not found", 404);
  if (found.game.status === "FINISHED") return err("That game is over", 409);
  if (!tvLinks().connect(code, found.game.code)) return err("That TV code has expired. Use the one on the TV now.", 410);
  return json({ ok: true });
}
