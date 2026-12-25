"use client";

import "./globals.css";
import { CrashScreen } from "@/components/CrashScreen";

/** Shown when the layout around every page throws, so it has to draw the whole document. */
export default function GlobalError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body>
        <CrashScreen {...props} />
      </body>
    </html>
  );
}
