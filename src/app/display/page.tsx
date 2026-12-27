import Link from "next/link";
import { CodeEntry } from "@/components/CodeEntry";

export const metadata = {
  title: "Open the big screen",
  description: "Show a trivia game on a TV or projector: enter the game code, then cast or plug in this screen. No sign-in needed.",
  alternates: { canonical: "/display" },
};

export default function DisplayEntry() {
  return (
    // On a laptop or a TV everything here grows with the screen: it is read from across the room.
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="card w-full max-w-sm lg:w-[min(92vw,76vmin)] lg:max-w-none lg:p-[4vmin]">
        <h1 className="mb-1 text-2xl font-bold lg:text-[5vmin] lg:leading-tight">Open the big screen</h1>
        <p className="mb-4 text-sm text-white/60 lg:mb-[3vmin] lg:text-[2.4vmin] lg:leading-snug">Enter the game code, then cast this tab or plug the computer into the TV. No sign-in needed.</p>
        <div className="lg:[&_button]:text-[3.4vmin] lg:[&_input]:text-[9vmin]">
          <CodeEntry target="/display" cta="Open display" />
        </div>
        <p className="mt-4 text-center text-sm text-white/60 lg:mt-[3vmin] lg:text-[2.2vmin]">
          No code yet? <Link href="/dashboard" className="underline underline-offset-2 hover:text-white">Start a game</Link>
          {" · "}
          <Link href="/join" className="underline underline-offset-2 hover:text-white">Join as a player</Link>
        </p>
      </div>
    </main>
  );
}
