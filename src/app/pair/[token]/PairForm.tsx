"use client";

import { useEffect, useRef, useState } from "react";

/** Sends itself as soon as the page runs, so scanning the QR still takes no tap. Without scripts the button does it. */
export function PairForm({ token }: { token: string }) {
  const form = useRef<HTMLFormElement>(null);
  // The link works once: a second send would land on "expired" although the first one worked.
  const sent = useRef(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!sent.current) form.current?.requestSubmit();
  }, []);
  return (
    <form
      ref={form}
      method="post"
      action="/api/pair"
      onSubmit={(e) => {
        if (sent.current) return e.preventDefault();
        sent.current = true;
        setBusy(true);
      }}
    >
      <input type="hidden" name="token" value={token} />
      <button className="btn-primary w-full py-3 text-lg" aria-disabled={busy}>
        {busy ? "Opening…" : "Open the host controls"}
      </button>
    </form>
  );
}
