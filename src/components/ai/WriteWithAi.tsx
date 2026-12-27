"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PasteBoardBox, type NewBoardDoc } from "@/components/builder/PasteBoard";
import { GUEST_DRAFT_KEY } from "@/components/builder/useAutosave";
import type { BoardContent } from "@/shared/board";
import { aiPrompt, notesPrompt } from "@/shared/simpleBoard";
import { CopyBlock } from "./AiConnect";

/** The prompt to copy, with the host's topic or notes already in it. */
export function PromptBuilder() {
  const [own, setOwn] = useState(false);
  const [topic, setTopic] = useState("");
  const [notes, setNotes] = useState("");
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2" role="group" aria-label="What should the assistant do?">
        {[
          { mine: false, label: "Write new questions" },
          { mine: true, label: "Use my own notes" },
        ].map((o) => (
          <button
            key={o.label}
            type="button"
            aria-pressed={own === o.mine}
            onClick={() => setOwn(o.mine)}
            className={`min-h-11 rounded-xl border px-4 text-sm font-semibold ${own === o.mine ? "border-gold bg-gold/10 text-gold" : "border-line hover:border-white/50"}`}
          >
            {o.label}
          </button>
        ))}
      </div>
      {own ? (
        <label className="flex flex-col gap-1">
          <span>Your questions and answers, in any order or layout</span>
          <textarea className="input min-h-32" value={notes} maxLength={60_000} onChange={(e) => setNotes(e.target.value)} placeholder={"Pig facts\nWhat is a baby pig called? piglet"} />
          <span className="text-xs text-white/60">The assistant is told to add nothing of its own, and to leave an answer empty when your notes do not have it.</span>
        </label>
      ) : (
        <label className="flex flex-col gap-1">
          <span>What should it be about?</span>
          <input className="input" value={topic} maxLength={300} onChange={(e) => setTopic(e.target.value)} placeholder="90s movies, your family, the office" />
        </label>
      )}
      <CopyBlock label="Prompt" text={own ? notesPrompt(notes) : aiPrompt(topic.trim() || undefined)} tall />
    </div>
  );
}

const hasWork = (c: BoardContent | undefined) => !!c && (!!c.final?.text || c.rounds.some((r) => r.categories.some((k) => k.name || k.clues.some((q) => q.text || q.answer))));

/** The assistant's reply becomes a board: in the account, or for a guest in this browser. */
export function PasteReply({ guest }: { guest: boolean }) {
  const router = useRouter();
  const [msg, setMsg] = useState<string | null>(null);

  function keepHere(doc: NewBoardDoc) {
    try {
      const old = JSON.parse(localStorage.getItem(GUEST_DRAFT_KEY) ?? "null") as { title?: string; content?: BoardContent } | null;
      if (hasWork(old?.content) && !confirm(`You already have a board in this browser${old?.title ? `, "${old.title}"` : ""}. Replace it with this one?`)) return;
    } catch {}
    try {
      localStorage.setItem(GUEST_DRAFT_KEY, JSON.stringify({ ...doc, folder: "" }));
    } catch {
      return setMsg("This browser has no room to keep the board. Sign in to save it.");
    }
    router.push("/try");
  }

  return (
    <>
      <PasteBoardBox placeholder="Paste the assistant's reply here" onUse={guest ? keepHere : undefined} useLabel={guest ? "Open in the editor" : "Create board"} />
      {guest && <p>No account needed: the board is kept in this browser until you sign in.</p>}
      {msg && <p role="alert" className="text-red-300">{msg}</p>}
    </>
  );
}
