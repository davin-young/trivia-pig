import { z } from "zod";
import { cookies } from "next/headers";
import { Prisma } from "@prisma/client";
import { SESSION_COOKIE, sendMail } from "@/server/auth";
import { changePassword } from "@/server/account";
import { prisma } from "@/server/db";
import { env } from "@/server/env";
import { hit } from "@/server/rateLimit";
import { apiUser, err, json } from "@/server/session";
import { APP_NAME } from "@/shared/app";

const body = z
  .object({
    // Shown to other people (shared boards, invitations): one tidy line, without control
    // characters or the marks that turn the text around them backwards.
    name: z
      .string()
      .max(200)
      .transform((s) => s.replace(/[\p{Cc}\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, " ").replace(/\s+/g, " ").trim())
      .pipe(z.string().min(1, "Enter a name").max(80, "That name is too long"))
      .optional(),
    password: z
      .object({
        current: z.string().max(200).optional(),
        next: z.string().min(8, "Password must be at least 8 characters").max(200),
      })
      .strict()
      .optional(),
    resetDefaults: z.literal(true).optional(),
  })
  .strict();

/** Change your own account: the name others see, your password, or your saved game settings. */
export async function PATCH(req: Request) {
  const user = await apiUser();
  if (user instanceof Response) return user;
  if (!hit(`me:${user.id}`, 30, 10 * 60_000)) return err("Too many changes, try again in a few minutes", 429);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return err(parsed.error.issues[0]?.message ?? "Invalid change");
  const { name, password, resetDefaults } = parsed.data;
  // The password first: if it is refused, nothing else changes either.
  if (password) {
    const token = (await cookies()).get(SESSION_COOKIE)?.value ?? "";
    const r = await changePassword(user, token, password.current || undefined, password.next);
    if (!r.ok) return err(r.error, r.status);
    void sendMail(user.email, `Your ${APP_NAME} password was changed`, `The password of your ${APP_NAME} account was just changed, and other devices were signed out.\n\nIf that was not you, get a sign-in link at ${env.appUrl}/login and set a new one under Account.`).catch((e) => console.error("[mail] password notice failed", e instanceof Error ? e.message : e));
  }
  if (name !== undefined || resetDefaults) {
    await prisma.user.update({ where: { id: user.id }, data: { ...(name !== undefined ? { name } : {}), ...(resetDefaults ? { gameDefaults: Prisma.DbNull } : {}) } });
  }
  return json({ ok: true });
}
