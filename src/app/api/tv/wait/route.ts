import { z } from "zod";
import { hit } from "@/server/rateLimit";
import { clientIp, err, json } from "@/server/session";
import { tvLinks } from "@/server/tvLinks";

const body = z.object({ key: z.string().min(1).max(100) });

/** The waiting screen asks, every couple of seconds, whether a host has picked a game for it. */
export async function POST(req: Request) {
  // Room for several TVs behind one address, each asking 30 times a minute.
  if (!hit(`tv-wait:${clientIp(req)}`, 300, 60_000)) return err("Slow down a little and try again", 429);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return err("Bad request");
  return json(tvLinks().ask(parsed.data.key));
}
