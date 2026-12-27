import { prisma } from "@/server/db";
import { apiUser, err, json } from "@/server/session";
import { hit } from "@/server/rateLimit";
import { randomToken } from "@/server/crypto";
import { env } from "@/server/env";

/** Share this host's season standings: makes the public link, or gives back the one there is. */
export async function POST() {
  const user = await apiUser();
  if (user instanceof Response) return user;
  if (!hit(`season:${user.id}`, 30, 10 * 60_000)) return err("Slow down a little and try again", 429);
  // Only when there is none, so two clicks at once cannot leave the first link dead.
  await prisma.user.updateMany({ where: { id: user.id, seasonToken: null }, data: { seasonToken: randomToken(16) } });
  const { seasonToken } = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { seasonToken: true } });
  return json({ url: `${env.appUrl}/season/${seasonToken}` });
}

/** Stop sharing. The old link is dead for good: sharing again makes a new one. */
export async function DELETE() {
  const user = await apiUser();
  if (user instanceof Response) return user;
  await prisma.user.update({ where: { id: user.id }, data: { seasonToken: null } });
  return json({ ok: true });
}
