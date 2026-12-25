"use client";

import { CrashScreen } from "@/components/CrashScreen";

/** Shown in place of any page whose code throws while drawing. See CrashScreen. */
export default function PageError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <CrashScreen {...props} />;
}
