import { z } from "zod";
import { deviceOf, logEvent } from "@/server/log";
import { hit } from "@/server/rateLimit";
import { clientIp } from "@/server/session";

const body = z.object({
  kind: z.string().regex(/^[a-z][a-z.]{1,30}$/),
  path: z.string().max(120).optional(),
  data: z.record(z.string().max(30), z.union([z.string().max(300), z.number(), z.boolean(), z.null()])).optional(),
});

/**
 * Phones and screens report their own trouble here (a page that had to reload itself, a
 * connection that dropped and how long it was gone, a script error), so the event log shows
 * what a player's device went through and not only what the server saw. Anyone can post, so
 * it is rate limited, small, and only ever written to the log.
 */
export async function POST(req: Request) {
  if (!hit(`client-log:${clientIp(req)}`, 60, 60_000)) return new Response(null, { status: 429 });
  const text = await req.text().catch(() => "");
  if (text.length > 4000) return new Response(null, { status: 413 });
  let raw: unknown = null;
  try {
    raw = JSON.parse(text);
  } catch {}
  const parsed = body.safeParse(raw);
  if (!parsed.success || Object.keys(parsed.data.data ?? {}).length > 16) return new Response(null, { status: 400 });
  const { kind, path, data } = parsed.data;
  logEvent(`client.${kind}`, { path, ip: clientIp(req), device: deviceOf(req.headers.get("user-agent") ?? undefined), data });
  return new Response(null, { status: 204 });
}
