import Link from "next/link";
import { requireUser } from "@/server/session";
import { CodeEntry } from "@/components/CodeEntry";

export const metadata = { title: "Connect a TV" };
export const dynamic = "force-dynamic";

/** Type the code a TV shows, when its QR cannot be scanned. */
export default async function ConnectTvEntry() {
  await requireUser("/tv");
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="card w-full max-w-sm">
        <h1 className="mb-1 text-2xl font-bold">📺 Connect a TV</h1>
        <p className="mb-4 text-sm text-white/70">
          On the TV&apos;s browser open <b className="text-white">/display</b> on this site. Scan its QR code with this device, or type the TV code it shows.
        </p>
        <CodeEntry target="/tv" cta="Next" />
        <p className="mt-4 text-center text-sm text-white/60">
          <Link href="/dashboard" className="inline-block py-2 underline underline-offset-2 hover:text-white">Back to my boards</Link>
        </p>
      </div>
    </main>
  );
}
