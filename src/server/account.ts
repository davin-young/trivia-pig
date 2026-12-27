import type { User } from "@prisma/client";
import { hashPassword, verifyPassword } from "./auth";
import { sha256 } from "./crypto";
import { prisma } from "./db";
import { env } from "./env";
import { hit } from "./rateLimit";

/** How long a sign-in by email link counts as proof that the account is yours, in place of the old password. */
export const FRESH_LINK_MS = 15 * 60_000;

/** "none": the password lives elsewhere (single sign-on), or passwords are off on this server. */
export type PasswordRule = "none" | "askCurrent" | "free";

/** What this account must show before it may set a new password from this session. */
export function passwordRule(user: Pick<User, "passwordHash" | "oidcSub">, session: { viaEmail: boolean; createdAt: Date } | null, now = Date.now()): PasswordRule {
  if (!env.localAuth || user.oidcSub) return "none";
  if (!user.passwordHash) return "free";
  const fresh = !!session?.viaEmail && now - session.createdAt.getTime() < FRESH_LINK_MS;
  return fresh ? "free" : "askCurrent";
}

export async function passwordRuleFor(user: User, sessionToken: string | undefined): Promise<PasswordRule> {
  const session = sessionToken ? await prisma.session.findUnique({ where: { tokenHash: sha256(sessionToken) }, select: { viaEmail: true, createdAt: true } }) : null;
  return passwordRule(user, session);
}

export type PasswordChange = { ok: true } | { ok: false; status: number; error: string };

/**
 * Set a new password and sign every other device out: whoever knew the old one, or sits at a
 * forgotten browser, loses access. The device making the change stays signed in.
 */
export async function changePassword(user: User, sessionToken: string, current: string | undefined, next: string): Promise<PasswordChange> {
  const rule = await passwordRuleFor(user, sessionToken);
  if (rule === "none") return { ok: false, status: 403, error: "This account signs in without a password here" };
  if (rule === "askCurrent") {
    if (!current) return { ok: false, status: 400, error: "Enter your current password" };
    // Its own limit, per account: a borrowed session must not be a place to guess the password.
    if (!hit(`password:${user.id}`, 10, 15 * 60_000)) return { ok: false, status: 429, error: "Too many attempts, try again later" };
    if (!(await verifyPassword(current, user.passwordHash!))) return { ok: false, status: 403, error: "That is not your current password" };
  }
  const passwordHash = await hashPassword(next);
  await prisma.$transaction([
    prisma.user.update({ where: { id: user.id }, data: { passwordHash } }),
    prisma.session.deleteMany({ where: { userId: user.id, tokenHash: { not: sha256(sessionToken) } } }),
    // The proof was for this one change.
    prisma.session.updateMany({ where: { tokenHash: sha256(sessionToken) }, data: { viaEmail: false } }),
  ]);
  return { ok: true };
}
