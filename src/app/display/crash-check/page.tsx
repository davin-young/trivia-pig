import { notFound } from "next/navigation";
import { Boom } from "./Boom";

export const dynamic = "force-dynamic";

/**
 * A page that breaks on purpose, so the crash screen (components/CrashScreen.tsx) can be
 * checked in a real browser: scripts/browser-check.ts opens it. It only exists on a server
 * started with CRASH_CHECK=1 (CI does); everywhere else this address is "not found".
 * It sits under /display so it counts as a game page and recovers on its own.
 */
export default async function CrashCheck({ searchParams }: { searchParams: Promise<{ mode?: string }> }) {
  if (process.env.CRASH_CHECK !== "1") notFound();
  const { mode } = await searchParams;
  return <Boom always={mode === "always"} />;
}
