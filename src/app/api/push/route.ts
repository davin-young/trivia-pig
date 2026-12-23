import { env } from "@/server/env";
import { json } from "@/server/session";

export const dynamic = "force-dynamic";

/** The public key phones subscribe to lock-screen alerts with (null: alerts are not set up). */
export async function GET() {
  return json({ key: env.pushEnabled ? env.vapidPublicKey : null });
}
