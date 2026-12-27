import { z } from "zod";
import { NextResponse } from "next/server";
import { consumeMagicLink, createMagicLink, sendMail } from "@/server/auth";
import { env } from "@/server/env";
import { clientIp, err, startSession } from "@/server/session";
import { hit } from "@/server/rateLimit";
import { APP_NAME } from "@/shared/app";
import { safeNext } from "@/shared/safeNext";

const body = z.object({ email: z.string().email().max(200), next: z.string().max(2000).optional().catch(undefined) });

/** Request a sign-in link by email. */
export async function POST(req: Request) {
  if (!env.localAuth) return err("Passwords are switched off here. Press the sign-in button above instead.", 403);
  if (!hit(`magic:${clientIp(req)}`, 5, 10 * 60_000)) return err("Too many requests, try later", 429);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return err("Enter a valid email");
  const url = await createMagicLink(parsed.data.email, parsed.data.next);
  const sent = await sendMail(parsed.data.email, `Your ${APP_NAME} sign-in link`, `Sign in to ${APP_NAME}:\n\n${url}\n\nThis link expires in 15 minutes.`);
  // Without SMTP configured, the link is printed to the server log (see README). It only goes
  // back to the browser in development with MAGIC_LINK_DEV=true.
  return NextResponse.json({ ok: true, sent, devLink: !sent && env.magicLinkDev ? url : undefined });
}

/** Follow a sign-in link. */
export async function GET(req: Request) {
  if (!env.localAuth) return NextResponse.redirect(`${env.appUrl}/login`);
  const query = new URL(req.url).searchParams;
  const token = query.get("token") ?? "";
  // The address in the email can be edited by whoever holds it: check the destination again.
  const next = safeNext(query.get("next"));
  const user = await consumeMagicLink(token);
  if (!user) return NextResponse.redirect(`${env.appUrl}/login?error=link&next=${encodeURIComponent(next)}`);
  return startSession(NextResponse.redirect(`${env.appUrl}${next}`), user.id, true);
}
