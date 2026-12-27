import Link from "next/link";
import { headers } from "next/headers";
import { CodeEntry } from "@/components/CodeEntry";
import { currentUser } from "@/server/session";
import { openGamesFor } from "@/server/openGames";
import { ConnectTv } from "./ConnectTv";

export const metadata = {
  title: "Open the big screen",
  description: "Show a trivia game on a TV or projector: enter the game code, then cast or plug in this screen. No sign-in needed.",
  alternates: { canonical: "/display" },
};
export const dynamic = "force-dynamic";

/** Browsers built into TVs: a focused text box there opens a keyboard over half the screen, and over the QR. */
const TV_BROWSER = /SmartTV|Smart-TV|Tizen|Web0S|WebOS|BRAVIA|CrKey|\bAFT[A-Z]|GoogleTV|Android TV|HbbTV|NetCast/i;

export default async function DisplayEntry() {
  const user = await currentUser();
  // The host is often signed in on the laptop at the TV already: then their game is one click away.
  const games = user ? await openGamesFor(user.id) : [];
  const onTv = TV_BROWSER.test((await headers()).get("user-agent") ?? "");
  return (
    // On a laptop or a TV everything here grows with the screen: it is read from across the room.
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="flex w-full max-w-sm flex-col items-center gap-10 sm:max-w-5xl lg:flex-row lg:justify-center lg:gap-20">
        <div className="card w-full max-w-sm lg:w-[min(44vw,70vmin)] lg:max-w-none lg:p-[3.4vmin]">
          <h1 className="mb-1 text-2xl font-bold lg:text-[4.4vmin] lg:leading-tight">Open the big screen</h1>
          {games.length > 0 && (
            <div className="my-3 flex flex-col gap-2 border-b border-line pb-4">
              {games.map((g, i) => (
                <a key={g.id} href={`/display/${g.code}`} className={`${i === 0 ? "btn-primary" : "btn-ghost"} min-h-12 !justify-between`}>
                  <span className="min-w-0">
                    <span className="block truncate">Open {g.boardTitle}</span>
                    {g.ownerName && <span className="block truncate text-xs font-normal opacity-70">{g.ownerName}’s game</span>}
                  </span>
                  <span className="tracking-widest">{g.code}</span>
                </a>
              ))}
            </div>
          )}
          <p className="mb-4 text-sm text-white/60 lg:text-[2.2vmin] lg:leading-snug">{games.length > 0 ? "Or enter another" : "Enter the"} game code, then cast this tab or plug the computer into the TV. No sign-in needed.</p>
          <div className="lg:[&_button]:text-[3vmin] lg:[&_input]:text-[7vmin]">
            <CodeEntry target="/display" cta="Open display" focus={!onTv && games.length === 0} />
          </div>
          <p className="mt-4 text-center text-sm text-white/60 lg:text-[2vmin]">
            No code yet? <Link href="/dashboard" className="underline underline-offset-2 hover:text-white">Start a game</Link>
            {" · "}
            <Link href="/join" className="underline underline-offset-2 hover:text-white">Join as a player</Link>
          </p>
        </div>
        <ConnectTv />
      </div>
    </main>
  );
}
