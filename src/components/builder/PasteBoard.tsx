"use client";

import { useDeferredValue, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { BoardContent } from "@/shared/board";
import { applyPaste, roundHasWork, boardHasWork, type PasteMode } from "@/shared/applyPaste";
import { countBoard, parseBoardText, namedAfter, swapCluesAndAnswers, type ParsedBoard, type ParseOptions } from "@/shared/parseBoardText";
import { Modal } from "./dialogs";

const FILE_TYPES = ".csv,.tsv,.txt,.md,.json,text/csv,text/plain,application/json";
const MAX_FILE = 2_000_000;

/** Reads the pasted text while it is typed. The last good reading is never shown for newer text. */
function useParsed(text: string, rows: number | undefined) {
  const [oneRound, setOneRound] = useState(false);
  const [swapped, setSwapped] = useState(false);
  const late = useDeferredValue(text);
  const read = useMemo((): { parsed: ParsedBoard | null; error: string | null } => {
    if (!late.trim()) return { parsed: null, error: null };
    const opts: ParseOptions = { oneRound, rows };
    try {
      const parsed = parseBoardText(late, opts);
      return { parsed: swapped ? { ...parsed, content: swapCluesAndAnswers(parsed.content) } : parsed, error: null };
    } catch (e) {
      return { parsed: null, error: (e as Error).message };
    }
  }, [late, oneRound, swapped, rows]);
  return { ...read, busy: late !== text, oneRound, setOneRound, swapped, setSwapped };
}

type Reading = ReturnType<typeof useParsed>;

/** The box to paste into. Also takes a file, picked or dropped. */
function PasteInput({ text, setText, autoFocus, placeholder }: { text: string; setText: (s: string) => void; autoFocus?: boolean; placeholder?: string }) {
  const file = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function read(f: File | undefined) {
    if (!f) return;
    setError(null);
    if (f.size > MAX_FILE) return setError("That file is too large (2 MB at most).");
    const t = await f.text();
    // Excel and Word files are not text; their first bytes give them away.
    if (/^PK\u0003|\u0000/.test(t.slice(0, 2000))) return setError("That file is not text. Open it, select the cells or lines, copy them, and paste them here.");
    setText(t);
  }
  return (
    <div className="flex flex-col gap-2">
      <textarea
        className={`input min-h-36 font-mono text-sm ${over ? "!border-gold" : ""}`}
        autoFocus={autoFocus}
        spellCheck={false}
        aria-label="Paste a board here"
        placeholder={placeholder ?? "Paste cells from a spreadsheet, lines from a document, or an AI assistant's reply"}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          setOver(false);
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          void read(e.dataTransfer.files[0]);
        }}
      />
      <div className="flex flex-wrap items-center gap-2 text-sm text-white/60">
        <button type="button" className="btn-ghost !px-3 !py-1.5 text-sm pointer-coarse:min-h-11" onClick={() => file.current?.click()}>
          Choose a file
        </button>
        <span>CSV, text or JSON</span>
        {text && (
          <button type="button" className="ml-auto px-2 py-1 underline underline-offset-2 hover:text-white pointer-coarse:min-h-11" onClick={() => setText("")}>
            Clear
          </button>
        )}
      </div>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      <input
        ref={file}
        type="file"
        accept={FILE_TYPES}
        className="hidden"
        onChange={(e) => {
          void read(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
    </div>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What was understood, cell by cell, and everything that was guessed or left out. */
function PastePreview({ reading, skipped }: { reading: Reading; skipped: string[] }) {
  const { parsed, oneRound, setOneRound, swapped, setSwapped } = reading;
  if (!parsed) return null;
  const { content, guessed } = parsed;
  const count = countBoard(content);
  const clean = !skipped.length && !guessed.length && !count.noAnswer;
  return (
    <div className="flex flex-col gap-3">
      <p className={`text-sm font-semibold ${clean ? "text-green-300" : "text-amber-300"}`} role="status">
        {clean ? "✓ " : "⚠ "}
        {plural(content.rounds.length, "round")}, {plural(count.clues, "clue")}, {plural(count.answers, "answer")}, {content.final ? "final found" : "no final"}
        {count.noAnswer > 0 && `. ${plural(count.noAnswer, "clue has", "clues have")} no answer`}
      </p>
      {(guessed.length > 0 || skipped.length > 0) && (
        <div className="rounded-xl border border-amber-400/50 bg-amber-500/10 p-3 text-sm">
          {guessed.length > 0 && (
            <ul className="list-disc pl-5 text-white/85">
              {guessed.map((g) => (
                <li key={g}>{g}</li>
              ))}
            </ul>
          )}
          {skipped.length > 0 && (
            <>
              <div className={`font-semibold text-amber-200 ${guessed.length ? "mt-2" : ""}`}>Left out ({skipped.length}):</div>
              <ul className="mt-1 max-h-32 list-disc overflow-y-auto pl-5 text-white/85">
                {skipped.slice(0, 60).map((s, i) => (
                  <li key={i} className="break-words">{s.length > 200 ? `${s.slice(0, 200)}…` : s}</li>
                ))}
                {skipped.length > 60 && <li className="list-none text-white/60">and {skipped.length - 60} more</li>}
              </ul>
            </>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-white/80">
        <label className="flex cursor-pointer items-center gap-2 pointer-coarse:min-h-11">
          <input type="checkbox" className="h-4 w-4" checked={swapped} onChange={(e) => setSwapped(e.target.checked)} />
          Swap clues and answers
        </label>
        {(parsed.splitRounds || oneRound) && (
          <label className="flex cursor-pointer items-center gap-2 pointer-coarse:min-h-11">
            <input type="checkbox" className="h-4 w-4" checked={oneRound} onChange={(e) => setOneRound(e.target.checked)} />
            Keep it as one round
          </label>
        )}
      </div>
      {content.rounds.map((r) => (
        <div key={r.id}>
          <div className="mb-1 text-sm font-semibold">{r.name}</div>
          <div className="max-h-80 overflow-auto rounded-lg border border-line" tabIndex={0} role="region" aria-label={`${r.name} as it was read`}>
            <table className="w-full border-collapse text-left text-xs" style={{ minWidth: r.categories.length * 120 + 48 }}>
              <thead>
                <tr>
                  <th className="sticky top-0 bg-panel-2 p-1.5" />
                  {r.categories.map((c) => (
                    <th key={c.id} className="sticky top-0 border-l border-line bg-panel-2 p-1.5 align-top font-semibold">
                      {c.name || <span className="font-normal text-amber-300">no name</span>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {r.values.map((v, row) => (
                  <tr key={row} className="border-t border-line">
                    <th className="money p-1.5 align-top text-sm">${v}</th>
                    {r.categories.map((c) => {
                      const q = c.clues[row];
                      const has = q.text || q.answer || q.media;
                      return (
                        <td key={c.id} className="border-l border-line p-1.5 align-top">
                          {q.dailyDouble && <span className="mr-1 rounded bg-gold px-1 text-[10px] font-bold text-black">DD</span>}
                          <span className="line-clamp-3">{q.text || (q.media ? "(picture or sound)" : "")}</span>
                          {q.answer ? <span className="line-clamp-2 text-gold">{q.answer}</span> : has && <span className="text-amber-300">no answer</span>}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
      {content.final && (
        <div className="rounded-lg border border-line p-2 text-sm">
          <span className="font-semibold">Final: {content.final.category || <span className="font-normal text-amber-300">no category</span>}</span>
          <div>{content.final.text || <span className="text-amber-300">no clue</span>}</div>
          <div className="text-gold">{content.final.answer || <span className="text-amber-300">no answer</span>}</div>
        </div>
      )}
    </div>
  );
}

/** The editor's "Paste a board": shows what was read, then replaces a round, the board, or fills gaps. */
export function PasteDialog({ content, tab, onApply, onClose }: { content: BoardContent; tab: number | "final"; onApply: (parsed: ParsedBoard, mode: PasteMode) => Promise<void>; onClose: () => void }) {
  const round = typeof tab === "number" ? content.rounds[tab] : undefined;
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<PasteMode | null>(null);
  const [applying, setApplying] = useState(false);
  const reading = useParsed(text, round?.values.length);
  const { parsed, error, busy } = reading;

  const canRound = !!round && (parsed?.content.rounds.length ?? 0) <= 1;
  const mode: PasteMode = picked && (picked !== "round" || canRound) ? picked : canRound ? "round" : "board";
  const at = typeof tab === "number" ? tab : -1;
  const result = useMemo(() => (parsed ? applyPaste(content, parsed, mode, at) : null), [content, parsed, mode, at]);

  const modes: { id: PasteMode; label: string; hint: string; hidden?: boolean }[] = [
    { id: "round", label: `Replace ${round?.name || "this round"}`, hint: "The other rounds stay as they are.", hidden: !canRound },
    { id: "board", label: "Replace the whole board", hint: "All rounds, and the final if the paste has one." },
    { id: "fill", label: "Fill only blank cells", hint: "Nothing you have written is changed." },
  ];
  const wipes = mode === "round" ? !!round && roundHasWork(round) : mode === "board" && boardHasWork(content);

  return (
    <Modal title="Paste a board" onClose={onClose} wide>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-white/60">Paste rows or a grid from a spreadsheet, a numbered list from a document, or an AI assistant&apos;s reply. All rounds and the final are read at once. Nothing changes until you press the button.</p>
        <PasteInput text={text} setText={setText} autoFocus />
        {error && !busy && <p role="alert" className="text-sm text-red-300">{error}</p>}
        <PastePreview reading={reading} skipped={[...(parsed?.skipped ?? []), ...(result?.skipped ?? [])]} />
        {parsed && (
          <fieldset className="flex min-w-0 flex-col gap-1.5">
            <legend className="mb-1 text-sm font-semibold">What should it do?</legend>
            {modes
              .filter((m) => !m.hidden)
              .map((m) => (
                <label key={m.id} className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border px-3 py-2 text-sm ${mode === m.id ? "border-gold bg-gold/10" : "border-line"}`}>
                  <input type="radio" name="paste-mode" className="h-4 w-4" checked={mode === m.id} onChange={() => setPicked(m.id)} />
                  <span>
                    <span className="font-semibold">{m.label}</span> <span className="text-white/60">{m.hint}</span>
                  </span>
                </label>
              ))}
          </fieldset>
        )}
        <div className="sticky bottom-0 flex flex-wrap items-center justify-end gap-2 bg-panel pt-2">
          {wipes && parsed && <span className="mr-auto text-xs text-white/60">What is there now can be brought back with Undo.</span>}
          <button className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={!parsed || busy || applying} onClick={() => parsed && (setApplying(true), void onApply(parsed, mode))}>
            {applying ? "Working…" : mode === "round" ? "Replace round" : mode === "board" ? "Replace board" : "Fill blank cells"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export interface NewBoardDoc {
  title: string;
  description: string;
  tags: string[];
  content: BoardContent;
}

/**
 * Paste (or pick a file) and get a new board. Self-contained: by default it creates the board for
 * the signed-in host and opens the editor. `onUse` does something else with it instead.
 */
export function PasteBoardBox({ title, onUse, useLabel = "Create board", placeholder, autoFocus }: { title?: string; onUse?: (doc: NewBoardDoc) => void; useLabel?: string; placeholder?: string; autoFocus?: boolean }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const reading = useParsed(text, undefined);
  const { parsed, error, busy } = reading;

  async function create() {
    if (!parsed) return;
    const doc: NewBoardDoc = {
      title: (title?.trim() || parsed.title?.trim() || namedAfter(parsed.content)).slice(0, 120),
      description: (parsed.description ?? "").slice(0, 1000),
      tags: (parsed.tags ?? []).slice(0, 20).map((t) => t.slice(0, 30)),
      content: parsed.content,
    };
    if (onUse) return onUse(doc);
    setSaving(true);
    setMsg(null);
    try {
      const r = await fetch("/api/boards", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(doc) });
      const data = (await r.json().catch(() => ({}))) as { id?: string; error?: string };
      if (r.ok && data.id) return router.push(`/boards/${data.id}/edit`);
      setMsg(r.status === 401 ? "You are signed out. Sign in on another tab, then press the button again." : (data.error ?? "That did not work. Try again."));
    } catch {
      setMsg("Could not reach the server. Check your connection and try again.");
    }
    setSaving(false);
  }

  return (
    <div className="flex flex-col gap-3">
      <PasteInput text={text} setText={setText} placeholder={placeholder} autoFocus={autoFocus} />
      {error && !busy && <p role="alert" className="rounded-lg bg-red-600/20 p-3 text-sm text-red-200">{error}</p>}
      <PastePreview reading={reading} skipped={parsed?.skipped ?? []} />
      {msg && <p role="alert" className="rounded-lg bg-red-600/20 p-3 text-sm text-red-200">{msg}</p>}
      <button type="button" className="btn-primary self-start" disabled={!parsed || busy || saving} onClick={() => void create()}>
        {saving ? "Creating…" : useLabel}
      </button>
    </div>
  );
}
