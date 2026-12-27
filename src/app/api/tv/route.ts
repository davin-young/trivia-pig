import { env } from "@/server/env";
import { hit } from "@/server/rateLimit";
import { clientIp, err, json } from "@/server/session";
import { tvLinks } from "@/server/tvLinks";

/** A big screen with no game yet asks for a TV code to show. Nobody is signed in on a TV. */
export async function POST(req: Request) {
  if (!hit(`tv-new:${clientIp(req)}`, 30, 10 * 60_000)) return err("Too many TV codes from here, try again in a few minutes", 429);
  const link = tvLinks().create();
  if (!link) return err("Too many TVs are waiting right now, use the game code", 503);
  return json({ ...link, url: `${env.appUrl}/tv/${link.code}` });
}
