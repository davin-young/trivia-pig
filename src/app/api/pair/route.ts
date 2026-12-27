import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { pairing } from "@/server/pairingStore";
import { grantCookieName, GRANT_TTL_MS } from "@/server/pairing";
import { clientIp, cookieOptions, err } from "@/server/session";
import { hit } from "@/server/rateLimit";

/** A path on whatever address the person is using: the cookie set here belongs to that address. */
const go = (path: string) => new NextResponse(null, { status: 303, headers: { location: path, "cache-control": "no-store" } });

/** Sent by the page behind the host's QR: swap the one-time token for a game-scoped host cookie. */
export async function POST(req: Request) {
  if (!hit(`pair:${clientIp(req)}`, 60, 60_000)) return err("Too many tries, wait a minute", 429);
  const form = await req.formData().catch(() => null);
  const token = form?.get("token");
  const result = typeof token === "string" ? await pairing.redeem(token) : null;
  if (!result) return go("/pair-expired");
  const game = await prisma.game.findUnique({ where: { id: result.gameId }, select: { code: true } });
  if (!game) return go("/pair-expired");
  const res = go(`/host/${game.code}`);
  res.cookies.set(grantCookieName(game.code), result.grantToken, cookieOptions(GRANT_TTL_MS / 1000));
  return res;
}
