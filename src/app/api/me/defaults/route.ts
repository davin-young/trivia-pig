import type { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { apiUser, err, json } from "@/server/session";
import { settingsPatchSchema, settingsSchema } from "@/engine/types";

/** Save game settings as this host's defaults for new games. */
export async function PUT(req: Request) {
  const user = await apiUser();
  if (user instanceof Response) return user;
  const parsed = settingsSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return err("Those settings could not be saved. Reload the page and try again.");
  await prisma.user.update({ where: { id: user.id }, data: { gameDefaults: parsed.data as unknown as Prisma.InputJsonValue } });
  return json({ ok: true });
}

/** Change some of this host's defaults for new games and leave the rest as they are. */
export async function PATCH(req: Request) {
  const user = await apiUser();
  if (user instanceof Response) return user;
  const parsed = settingsPatchSchema.omit({ sound: true }).strict().safeParse(await req.json().catch(() => null));
  if (!parsed.success) return err("Those settings could not be saved. Reload the page and try again.");
  const saved = user.gameDefaults && typeof user.gameDefaults === "object" && !Array.isArray(user.gameDefaults) ? user.gameDefaults : {};
  await prisma.user.update({ where: { id: user.id }, data: { gameDefaults: { ...saved, ...parsed.data } as unknown as Prisma.InputJsonValue } });
  return json({ ok: true });
}
