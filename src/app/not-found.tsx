import type { Metadata } from "next";

export const metadata: Metadata = { title: "Page not found", robots: { index: false, follow: false } };

export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="card max-w-sm text-center">
        <div className="text-5xl" aria-hidden>
          🐷
        </div>
        <h1 className="my-2 text-xl font-bold">Nothing at this address</h1>
        <p className="mb-4 text-white/70">The link may be old or mistyped. If you are joining a game, enter the code from the big screen.</p>
        <div className="flex justify-center gap-2">
          {/* Plain links: this page rides along with every page, and next/link would add to each one's download. */}
          {/* eslint-disable @next/next/no-html-link-for-pages */}
          <a href="/join" className="btn-primary">
            Join a game
          </a>
          <a href="/" className="btn-ghost">
            Home
          </a>
          {/* eslint-enable @next/next/no-html-link-for-pages */}
        </div>
      </div>
    </main>
  );
}
