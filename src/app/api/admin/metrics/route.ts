import { metrics } from "@/server/metrics";
import { apiUser, err, json } from "@/server/session";

/**
 * Timing and size figures for the whole server, since it started (see server/metrics.ts for
 * what each series is). Admins only.
 *
 *   GET    /api/admin/metrics            everything
 *   GET    /api/admin/metrics?prefix=wire.out.   one family
 *   DELETE /api/admin/metrics            start counting afresh (before a test, say)
 */
async function admin() {
  const user = await apiUser();
  if (user instanceof Response) return user;
  return user.isAdmin ? user : err("Not found", 404);
}

export async function GET(req: Request) {
  const me = await admin();
  if (me instanceof Response) return me;
  const prefix = new URL(req.url).searchParams.get("prefix") ?? "";
  return json({ since: new Date(metrics.since).toISOString(), uptimeSec: Math.round(process.uptime()), series: metrics.snapshot(prefix.slice(0, 60)) });
}

export async function DELETE() {
  const me = await admin();
  if (me instanceof Response) return me;
  metrics.reset();
  return json({ ok: true });
}
