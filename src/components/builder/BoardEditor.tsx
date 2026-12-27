"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  DOUBLE_VALUES,
  SINGLE_VALUES,
  emptyClue,
  makeRound,
  newId,
  normalizeRound,
  type BoardContent,
  type Category,
  type Clue,
  type Round,
} from "@/shared/board";
import { ClueEditor } from "./ClueEditor";
import { MediaPicker, uploadFile } from "./MediaPicker";
import { PasteDialog } from "./PasteBoard";
import { DetailsDialog, ImportBoardButton, ImportCategoryDialog, ImportNotice, ShareDialog, VersionsDialog, type BoardMeta } from "./dialogs";
import { ChecklistDialog, DailyDoubleChip, GrowingText, PhoneRound, ThemeDialog, ToastBar, useDeadLinks, useMissingMedia, useNarrow, type Toast } from "./extras";
import { useAutosave, type SaveProblem, type SaveStatus } from "./useAutosave";
import { applyPaste, type PasteMode } from "@/shared/applyPaste";
import { boardHints, checkBoard, linkedImages, uploadedMedia, type BoardIssue } from "@/shared/boardCheck";
import { pickDailyDoubles, usualDailyDoubles } from "@/shared/dailyDoubles";
import { mergeBoard, type BoardDoc } from "@/shared/mergeBoard";
import type { ParsedBoard } from "@/shared/parseBoardText";
import { pasteCells, pastedCells, type PasteAt } from "@/shared/pasteCells";
import { themeVars } from "@/shared/theme";

export interface EditorBoard {
  id: string;
  title: string;
  description: string;
  tags: string[];
  folder: string;
  content: BoardContent;
  shareToken: string | null;
  shareMode: "VIEW" | "COPY";
  listed?: boolean;
  /** Content revision loaded from the server (absent in guest mode). */
  rev?: number;
}

export { GUEST_DRAFT_KEY } from "./useAutosave";

type Tab = number | "final";
type Drag = { type: "cat"; c: number } | { type: "clue"; c: number; r: number } | null;

const MAX_ROUNDS = 4;
const MAX_COLS = 12;
const MAX_UNDO = 50;

/** A change that can be taken back, with the board right before and right after it. */
interface UndoStep {
  label: string;
  before: BoardContent;
  after: BoardContent;
}

const hasFiles = (e: { dataTransfer: DataTransfer | null }) => !!e.dataTransfer?.types.includes("Files");

/** Narrowest a category column gets at 100% zoom, and the gap between columns. */
const COL_MIN = 170;
const COL_GAP = 6;
/** Board zoom: "fit" shrinks the grid until every category is on screen (down to FIT_FLOOR). */
type Zoom = "fit" | number;
const ZOOM_STEPS = [50, 60, 70, 80, 90, 100, 110, 125, 150];
const FIT_FLOOR = 0.6;
const ZOOM_KEY = "tp:editor-zoom";

/**
 * `guest`: no account. The board autosaves to this browser only, and anything
 * that needs the server (play, share, history, uploads) asks the person to sign in.
 */
export function BoardEditor({ board, guest = false }: { board: EditorBoard; guest?: boolean }) {
  const router = useRouter();
  const [content, setContent] = useState<BoardContent>(board.content);
  const [meta, setMeta] = useState<BoardMeta>({ title: board.title, description: board.description, tags: board.tags, folder: board.folder });
  const [tab, setTab] = useState<Tab>(board.content.rounds.length ? 0 : "final");
  const [editing, setEditing] = useState<{ c: number; r: number } | null>(null);
  const [dialog, setDialog] = useState<"paste" | "details" | "share" | "versions" | "theme" | "check" | "check-play" | "category" | null>(null);
  const narrow = useNarrow();
  const [phoneCat, setPhoneCat] = useState(0);
  const [toast, setToast] = useState<Toast | null>(null);
  const [drag, setDrag] = useState<Drag>(null);
  const [starting, setStarting] = useState(false);

  // ----------------------------------------------------------- board zoom
  const [zoom, setZoomState] = useState<Zoom>("fit");
  const [gridWrap, setGridWrap] = useState<HTMLDivElement | null>(null);
  const [avail, setAvail] = useState(0);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(ZOOM_KEY);
      if (saved && saved !== "fit" && ZOOM_STEPS.includes(Number(saved))) setZoomState(Number(saved));
    } catch {}
  }, []);

  useEffect(() => {
    if (!gridWrap) return;
    const measure = () => setAvail(gridWrap.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(gridWrap);
    return () => ro.disconnect();
  }, [gridWrap]);

  function setZoom(z: Zoom) {
    setZoomState(z);
    try {
      localStorage.setItem(ZOOM_KEY, String(z));
    } catch {}
  }

  // ------------------------------------------------------------- autosave
  const doc: BoardDoc = { ...meta, content };
  /** The board as it is now, also between a change and the next render. */
  const latest = useRef(doc);
  latest.current = doc;

  const show = useCallback((next: BoardContent) => {
    latest.current = { ...latest.current, content: next };
    setContent(next);
  }, []);

  const say = useCallback((text: string, extra: Partial<Toast> = {}) => setToast({ id: Date.now() + Math.random(), text, ...extra }), []);

  const save = useAutosave({
    boardId: board.id,
    initialRev: board.rev,
    guest,
    doc,
    latest,
    onReplace: (d) => {
      stayInPlace(latest.current.content, d.content);
      latest.current = d;
      setContent(d.content);
      setMeta({ title: d.title, description: d.description, tags: d.tags, folder: d.folder });
    },
    onMerged: () => say("Changes made somewhere else were added to this board."),
  });
  const { flush } = save;

  // ------------------------------------------------------- changes and undo
  /** An ordinary edit. Typing has the browser's own undo. */
  const mutate = useCallback(
    (fn: (d: BoardContent) => void) => {
      const d = structuredClone(latest.current.content);
      fn(d);
      show(d);
    },
    [show],
  );

  const undoSteps = useRef<UndoStep[]>([]);
  const redoStep = useRef<UndoStep | null>(null);

  function remember(step: UndoStep, note = "") {
    undoSteps.current = [...undoSteps.current, step].slice(-MAX_UNDO);
    redoStep.current = null;
    say(`${step.label}.${note}`, { action: { label: "Undo", run: undo } });
  }

  /** A change that moves or removes things: it can be undone, and says so. */
  function change(label: string, fn: (d: BoardContent) => void, note?: string) {
    const before = latest.current.content;
    mutate(fn);
    remember({ label, before, after: latest.current.content }, note);
  }

  /**
   * Take back the last step, and only that step: whatever was typed after it stays. When that is
   * not possible (it was typed into something the step added), the board goes back as a whole.
   */
  function undo() {
    const step = undoSteps.current.pop();
    if (!step) return;
    const now = latest.current;
    const m = mergeBoard({ ...now, content: step.after }, { ...now, content: step.before }, now);
    show(m.doc?.content ?? step.before);
    leaveMissingTab();
    redoStep.current = { label: step.label, before: latest.current.content, after: now.content };
    say(`Undone: ${step.label.charAt(0).toLowerCase()}${step.label.slice(1)}.`, { action: { label: "Redo", run: redo } });
  }

  function redo() {
    const step = redoStep.current;
    if (!step) return;
    const now = latest.current;
    const m = mergeBoard({ ...now, content: step.before }, { ...now, content: step.after }, now);
    show(m.doc?.content ?? step.after);
    leaveMissingTab();
    remember({ label: step.label, before: now.content, after: latest.current.content });
  }

  /** The round on screen may be gone after an undo or a merge. */
  function leaveMissingTab() {
    const n = latest.current.content.rounds.length;
    setTab((t) => (t === "final" ? t : n ? Math.min(t, n - 1) : "final"));
    setEditing(null);
  }

  /** Rounds and clues may have moved in the version that comes in. Stay on the same ones, not on the same places. */
  function stayInPlace(old: BoardContent, next: BoardContent) {
    if (typeof tab !== "number") return;
    const was = old.rounds[tab];
    const now = next.rounds.findIndex((r) => r.id === was?.id);
    setTab(now >= 0 ? now : next.rounds.length ? Math.min(tab, next.rounds.length - 1) : "final");
    const cats = next.rounds[now]?.categories ?? [];
    const shown = was?.categories[phoneCat]?.id;
    setPhoneCat(Math.max(0, cats.findIndex((c) => c.id === shown)));
    if (!editing) return;
    const id = was?.categories[editing.c]?.clues[editing.r]?.id;
    const c = cats.findIndex((k) => k.clues.some((q) => q.id === id));
    setEditing(c >= 0 ? { c, r: cats[c].clues.findIndex((q) => q.id === id) } : null);
  }

  const undoRef = useRef({ undo, redo });
  undoRef.current = { undo, redo };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "z" || !(e.metaKey || e.ctrlKey) || e.altKey) return;
      // In a text field this key takes back typing.
      if ((e.target as HTMLElement).closest?.("input, textarea, select, [contenteditable], [role=dialog]") || document.querySelector("[role=dialog]")) return;
      if (e.shiftKey ? !redoStep.current : !undoSteps.current.length) return;
      e.preventDefault();
      if (e.shiftKey) undoRef.current.redo();
      else undoRef.current.undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** Another version of the board came in whole: older steps no longer fit it. */
  function resolveConflict(side: "mine" | "theirs") {
    const before = latest.current.content;
    save.resolve(side);
    undoSteps.current = [];
    redoStep.current = null;
    leaveMissingTab();
    if (side === "theirs") remember({ label: "Took the other version", before, after: latest.current.content });
    else say("Kept your version. The other one is in History.");
  }

  function restoreDraft() {
    const before = latest.current.content;
    const also = save.restoreDraft();
    leaveMissingTab();
    remember({ label: "Your unsaved changes are back", before, after: latest.current.content }, also.length ? ` These had also changed since: ${also.join(", ")}.` : "");
  }

  const round = typeof tab === "number" ? content.rounds[tab] : null;

  const cols = round?.categories.length ?? 0;
  const naturalWidth = cols * COL_MIN + Math.max(0, cols - 1) * COL_GAP;
  // Leave a pixel spare so rounding never brings the scrollbar back.
  const fitScale = avail && naturalWidth ? Math.min(1, Math.max(FIT_FLOOR, Math.floor(((avail - 1) / naturalWidth) * 1000) / 1000)) : 1;
  const scale = zoom === "fit" ? fitScale : zoom / 100;
  const scalePct = Math.round(scale * 100);
  const zoomOut = [...ZOOM_STEPS].reverse().find((s) => s < scalePct);
  const zoomIn = ZOOM_STEPS.find((s) => s > scalePct);
  // Boards with many categories use the whole window instead of the usual 1400px column.
  const pageMax = Math.max(1400, cols * 230 + 32);

  const patchClue = (c: number, r: number, patch: Partial<Clue>) =>
    mutate((d) => {
      if (typeof tab !== "number") return;
      Object.assign(d.rounds[tab].categories[c].clues[r], patch);
    });

  const setCategoryName = (c: number, name: string) =>
    mutate((d) => {
      if (typeof tab === "number") d.rounds[tab].categories[c].name = name;
    });

  function addRound() {
    if (content.rounds.length >= MAX_ROUNDS) return;
    const kind = content.rounds.length === 0 ? "single" : "double";
    const cols = content.rounds.at(-1)?.categories.length ?? 6;
    const idx = content.rounds.length;
    change("Round added", (d) => {
      d.rounds.push(makeRound(kind, cols, kind === "single" ? SINGLE_VALUES : DOUBLE_VALUES, idx >= 2 ? `Round ${idx + 1}` : undefined));
    });
    setTab(idx);
  }

  async function removeRound(i: number) {
    const { id, name } = content.rounds[i];
    if (!confirm(`Delete ${name} and all its clues?`)) return;
    await save.beforeBigChange("Before deleting a round");
    change(`${name} deleted`, (d) => {
      d.rounds = d.rounds.filter((r) => r.id !== id);
    });
    setTab(latest.current.content.rounds.length ? Math.max(0, i - 1) : "final");
  }

  function setValues(text: string) {
    if (typeof tab !== "number" || !round) return;
    const values = text
      .split(/[,\s]+/)
      .map((v) => parseInt(v.replace(/[$]/g, ""), 10))
      .filter((v) => Number.isFinite(v) && v >= 0)
      .slice(0, 12);
    if (!values.length) return;
    if (values.join() === round.values.join()) return;
    const lost = round.categories.reduce((n, c) => n + c.clues.slice(values.length).filter((q) => q.text || q.answer || q.media).length, 0);
    change("Point values changed", (d) => {
      const r = d.rounds[tab as number];
      r.values = values;
      d.rounds[tab as number] = normalizeRound(r);
    }, lost ? ` ${lost} clue${lost === 1 ? " was" : "s were"} in the rows that went.` : "");
  }

  function addCategory() {
    if (typeof tab !== "number" || !round || round.categories.length >= MAX_COLS) return;
    change("Category added", (d) => {
      const r = d.rounds[tab as number];
      r.categories.push({ id: newId("k"), name: "", clues: r.values.map(() => emptyClue()) });
    });
  }

  /** A category copied from another board: its clues fill this round's rows top to bottom. */
  function addCopiedCategory(cat: Category) {
    if (typeof tab !== "number" || !round || round.categories.length >= MAX_COLS) return;
    change(`${cat.name || "Category"} added`, (d) => {
      const r = d.rounds[tab as number];
      r.categories.push({ ...cat, clues: r.values.map((_, i) => cat.clues[i] ?? emptyClue()) });
    });
    setDialog(null);
  }

  function removeCategory(c: number) {
    if (typeof tab !== "number" || !round) return;
    const cat = round.categories[c];
    if (round.categories.length <= 1) return;
    change(`${cat.name || "Category"} deleted`, (d) => {
      d.rounds[tab as number].categories.splice(c, 1);
    });
  }

  function moveCategory(from: number, to: number) {
    if (typeof tab !== "number" || !round || from === to || to < 0 || to >= round.categories.length) return;
    change("Category moved", (d) => {
      const cats = d.rounds[tab as number].categories;
      const [cat] = cats.splice(from, 1);
      cats.splice(to, 0, cat);
    });
  }

  function swapClues(a: { c: number; r: number }, b: { c: number; r: number }) {
    if (typeof tab !== "number" || (a.c === b.c && a.r === b.r)) return;
    change("Clues swapped", (d) => {
      const cats = d.rounds[tab as number].categories;
      const x = cats[a.c].clues[a.r];
      cats[a.c].clues[a.r] = cats[b.c].clues[b.r];
      cats[b.c].clues[b.r] = x;
    });
  }

  // ------------------------------------------------- pasting and dropping
  /** Clue ids with a picture on its way to the server. */
  const [uploading, setUploading] = useState<ReadonlySet<string>>(() => new Set());
  /** The clue a dragged file is over. */
  const [fileOver, setFileOver] = useState<string | null>(null);

  /** By clue id, because the clue may have moved by the time the upload is done. */
  async function attach(clueId: string, file: File) {
    if (guest) return say("Sign in to add pictures. This board comes with you.", { action: { label: "Sign in", run: () => void startGame() } });
    setUploading((s) => new Set(s).add(clueId));
    try {
      const media = await uploadFile(file);
      change(`${media.type === "image" ? "Picture" : media.type === "audio" ? "Sound" : "Video"} added`, (d) => {
        for (const q of d.rounds.flatMap((r) => r.categories.flatMap((c) => c.clues))) if (q.id === clueId) q.media = media;
      });
    } catch (err) {
      say((err as Error).message, { bad: true });
    } finally {
      setUploading((s) => new Set([...s].filter((x) => x !== clueId)));
    }
  }

  function fillFrom(at: PasteAt, rows: string[][]) {
    if (typeof tab !== "number") return;
    const { round: next, filled, left } = pasteCells(latest.current.content.rounds[tab], at, rows);
    if (!filled) return say("That does not fit here. Paste it further to the left or higher up.");
    const quoted = left.slice(0, 3).map((t) => `"${t.length > 40 ? `${t.slice(0, 40)}…` : t}"`).join(", ");
    change(`${filled} cell${filled === 1 ? "" : "s"} filled`, (d) => void (d.rounds[tab] = next), left.length ? ` ${left.length} did not fit: ${quoted}${left.length > 3 ? ", …" : ""}` : "");
  }

  function onPasteAt(e: React.ClipboardEvent, at: PasteAt) {
    if (typeof tab !== "number") return;
    const text = e.clipboardData.getData("text/plain");
    const rows = pastedCells(text, at.field);
    const file = [...e.clipboardData.files].find((f) => f.type.startsWith("image/"));
    // Spreadsheets add a picture of the copied cells; the text is what is meant.
    const fromSheet = !!rows || /<t[dr][\s>]/i.test(e.clipboardData.getData("text/html"));
    const clue = latest.current.content.rounds[tab].categories[at.c].clues[at.r];
    if (file && at.field === "clue" && !fromSheet) {
      e.preventDefault();
      void attach(clue.id, file);
      return;
    }
    if (rows) {
      e.preventDefault();
      fillFrom(at, rows);
      return;
    }
    // Several lines in a clue can be one clue, so they go in as they are, with an offer.
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (at.field === "clue" && lines.length > 1 && !clue.text.trim())
      say(`${lines.length} lines pasted into one clue.`, { action: { label: `Split into ${lines.length} cells`, run: () => fillFrom(at, lines.map((l) => [l])) } });
  }

  // A picture dropped next to a cell would otherwise open in this tab, in place of the editor.
  useEffect(() => {
    const guard = (e: DragEvent) => {
      if (e.defaultPrevented || !hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", guard);
    window.addEventListener("drop", guard);
    return () => {
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
    };
  }, []);

  /** From the paste window. The board may have changed while the last edit was being saved, so apply it to the newest. */
  async function applyParsed(parsed: ParsedBoard, mode: PasteMode) {
    if (mode !== "fill") await save.beforeBigChange("Before pasting a board");
    const next = applyPaste(latest.current.content, parsed, mode, typeof tab === "number" ? tab : -1).content;
    change(mode === "round" ? "Round replaced" : mode === "board" ? "Board replaced" : "Blank cells filled", (d) => Object.assign(d, next));
    leaveMissingTab();
    if (mode === "board" && next.rounds.length) setTab(0);
    setPhoneCat(0);
    setDialog(null);
  }

  // ------------------------------------------------------------ keyboard nav
  function focusField(r: number, c: number, f: 0 | 1) {
    const el = document.querySelector<HTMLElement>(`[data-nav="${r}-${c}-${f}"]`);
    el?.focus();
  }

  const focusName = (c: number) => document.querySelector<HTMLElement>(`[data-cat="${c}"]`)?.focus();

  /** On to the name of the next category, then the next round, then the final. */
  function nextCategory(c: number) {
    if (typeof tab !== "number" || !round) return;
    // Rendered at once and focused in the same tick, or a phone would close its keyboard.
    if (c + 1 < round.categories.length) {
      flushSync(() => setPhoneCat(c + 1));
      focusName(c + 1);
    } else if (tab + 1 < content.rounds.length) {
      flushSync(() => {
        setTab(tab + 1);
        setPhoneCat(0);
      });
      focusName(0);
    } else if (content.final) {
      flushSync(() => setTab("final"));
      document.querySelector<HTMLElement>("[data-final]")?.focus();
    }
  }

  function onNameKey(e: React.KeyboardEvent, c: number) {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    focusField(0, c, 0);
  }

  function onFieldKey(e: React.KeyboardEvent, r: number, c: number, f: 0 | 1) {
    if (!round || e.nativeEvent.isComposing) return;
    const rows = round.values.length;
    const cols = round.categories.length;
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      setEditing({ c, r });
      return;
    }
    // The order a category is written in: clue, answer, next clue, and then the next category.
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (f === 0) focusField(r, c, 1);
      else if (r + 1 < rows) focusField(r + 1, c, 0);
      else nextCategory(c);
      return;
    }
    if (e.altKey && e.key.startsWith("Arrow")) {
      e.preventDefault();
      if (e.key === "ArrowDown" && r + 1 < rows) focusField(r + 1, c, f);
      if (e.key === "ArrowUp") (r > 0 ? focusField(r - 1, c, f) : focusName(c));
      if (e.key === "ArrowRight" && c + 1 < cols) focusField(r, c + 1, f);
      if (e.key === "ArrowLeft" && c > 0) focusField(r, c - 1, f);
    }
  }

  // A new board starts at the first category name. Not on a phone, where that opens the keyboard.
  useEffect(() => {
    const c = board.content;
    const started = c.rounds.some((r) => r.categories.some((k) => k.name || k.clues.some((q) => q.text || q.answer || q.media)));
    if (!started && matchMedia("(min-width: 640px) and (pointer: fine)").matches) document.querySelector<HTMLElement>('[data-cat="0"]')?.focus();
  }, [board.content]);

  function stepEditor(delta: 1 | -1) {
    if (!editing || !round) return;
    const rows = round.values.length;
    const cols = round.categories.length;
    let idx = editing.c * rows + editing.r + delta;
    if (idx < 0) idx = cols * rows - 1;
    if (idx >= cols * rows) {
      setEditing(null);
      return;
    }
    setEditing({ c: Math.floor(idx / rows), r: idx % rows });
  }

  // ------------------------------------------------------------------ misc
  async function startGame(skipCheck = false) {
    if (!skipCheck && !guest && issues.length) return setDialog("check-play");
    setDialog(null);
    setStarting(true);
    await flush();
    if (guest) return router.push("/login?next=/try/claim");
    const res = await fetch("/api/games", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ boardId: board.id }) });
    const data = await res.json().catch(() => ({}));
    setStarting(false);
    if (!res.ok) return alert(data.error ?? "Couldn't start a game");
    router.push(`/host/${data.code}`);
  }

  const missingMedia = useMissingMedia(uploadedMedia(content));
  const deadLinks = useDeadLinks(linkedImages(content));
  const issues = checkBoard(content, { missingMedia, deadLinks });
  const hints = boardHints(content);

  function placeDailyDoubles() {
    const placed: string[] = [];
    change("Daily Doubles placed", (d) => {
      for (const { at } of hints) {
        const r = d.rounds[at.tab as number];
        const ids = pickDailyDoubles(r, usualDailyDoubles(r));
        for (const c of r.categories)
          c.clues.forEach((q, row) => {
            if (!ids.includes(q.id)) return;
            q.dailyDouble = true;
            placed.push(`${c.name || "untitled"} $${r.values[row]}`);
          });
      }
    });
    const step = undoSteps.current.at(-1);
    if (step) say(`Daily Doubles placed: ${placed.join(", ")}.`, { action: { label: "Undo", run: undo } });
  }

  /** Go to the cell (or field) an issue points at. */
  function jump(at: BoardIssue["at"]) {
    setDialog(null);
    setTab(at.tab);
    if (at.c !== undefined) setPhoneCat(at.c);
    setTimeout(() => {
      const sel = at.c === undefined ? null : at.field === "name" || at.r === undefined ? `[data-cat="${at.c}"]` : `[data-nav="${at.r}-${at.c}-${at.field === "answer" ? 1 : 0}"]`;
      const el = sel ? document.querySelector<HTMLElement>(sel) : null;
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
      el?.focus({ preventScroll: true });
    }, 60);
  }

  const filled = content.rounds.reduce((n, r) => n + r.categories.reduce((m, c) => m + c.clues.filter((q) => q.text.trim()).length, 0), 0);
  const total = content.rounds.reduce((n, r) => n + r.categories.length * r.values.length, 0);

  return (
    <div className="mx-auto flex flex-col gap-3 px-3 py-4 sm:px-4" style={{ maxWidth: pageMax }}>
      {/* toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <input
          className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 py-1 text-2xl font-bold outline-none hover:border-line focus:border-gold"
          value={meta.title}
          maxLength={120}
          aria-label="Board title"
          onChange={(e) => setMeta({ ...meta, title: e.target.value })}
          onBlur={() => !meta.title.trim() && setMeta({ ...meta, title: "Untitled board" })}
        />
        <SaveBadge status={save.status} problem={save.problem?.kind} guest={guest} />
      </div>
      {/* Work that is not safe yet stays in view, also with the page scrolled down to the last row. */}
      <div className="sticky top-1 z-20 flex flex-col gap-2 rounded-xl bg-panel empty:hidden sm:top-14">
        {save.status === "error" && save.problem && save.problem.kind !== "conflict" && <SaveTrouble problem={save.problem} onRetry={() => void flush()} />}
        {save.conflict && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-red-500/60 bg-red-600/15 p-3 text-sm" role="alert">
            <span className="min-w-0 flex-1 basis-72">
              {save.conflict.mergeable ? (
                <>
                  <b>Also changed somewhere else:</b> {save.conflict.what.join(", ")}. Which version should stay? All other changes, yours and theirs, are kept.
                </>
              ) : (
                <>
                  <b>This board was rearranged somewhere else</b> (another tab or a co-host) while you were rearranging it here, so one version has to go. The other one can be brought back.
                </>
              )}
            </span>
            <button className="btn-ghost !py-1.5 pointer-coarse:min-h-11" onClick={() => resolveConflict("theirs")}>{save.conflict.mergeable ? "Use the other one" : "Load the other version"}</button>
            <button className="btn-primary !py-1.5 pointer-coarse:min-h-11" onClick={() => resolveConflict("mine")}>Keep mine</button>
          </div>
        )}
        {save.draft && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-gold/50 bg-gold/10 p-3 text-sm" role="alert">
            <span className="min-w-0 flex-1 basis-72">
              <b>You have changes from {draftTime(save.draft.at)} that were not saved.</b> They are still in this browser.
            </span>
            <button className="btn-ghost !py-1.5 pointer-coarse:min-h-11" onClick={save.discardDraft}>Discard</button>
            <button className="btn-primary !py-1.5 pointer-coarse:min-h-11" onClick={restoreDraft}>Restore</button>
          </div>
        )}
      </div>
      <ImportNotice boardId={board.id} />
      {guest && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-gold/50 bg-gold/10 p-3 text-sm">
          <span className="min-w-0 flex-1">
            <b>You are trying the builder without an account.</b> This board is saved in this browser only. Sign in to keep it, add images, and host a game with it.
          </span>
          <button className="btn-primary !py-1.5" onClick={() => void startGame()}>Sign in to save & host</button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 text-sm no-scrollbar max-sm:-mx-3 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-3 [&>*]:shrink-0">
        <button className="btn-primary !py-2" onClick={() => void startGame()} disabled={starting}>
          {starting ? "Starting…" : guest ? "▶ Sign in to play" : "▶ Play"}
        </button>
        {!guest && (
          <button
            className="btn-ghost !py-2"
            onClick={async () => {
              await flush();
              window.open(`/boards/${board.id}/preview`, "_blank");
            }}
          >
            👁 Preview
          </button>
        )}
        <button
          className={`btn-ghost !py-2 ${issues.length ? (issues[0].level === "error" ? "!text-red-300" : "!text-amber-300") : "!text-green-400"}`}
          onClick={() => setDialog("check")}
          title={`${filled}/${total} clues filled`}
        >
          {issues.length ? `⚠ ${issues.length} to check` : `✓ Ready to play${hints.length ? " · 1 tip" : ""}`}
        </button>
        <button className="btn-ghost !py-2" onClick={() => setDialog("theme")}>
          🎨 Theme
        </button>
        <button className="btn-ghost !py-2" onClick={() => setDialog("details")}>
          ✎ Details
        </button>
        {!guest && (
          <button className="btn-ghost !py-2" onClick={() => setDialog("share")}>
            🔗 Share
          </button>
        )}
        {!guest && (
          <button className="btn-ghost !py-2" onClick={() => setDialog("versions")}>
            🕘 History
          </button>
        )}
        {round && !guest && (
          <button
            className="btn-ghost !py-2"
            onClick={() => setDialog("category")}
            disabled={round.categories.length >= MAX_COLS}
            title={round.categories.length >= MAX_COLS ? `A round holds at most ${MAX_COLS} categories` : "Copy a category from one of your boards or your team's"}
          >
            📥 Copy a category
          </button>
        )}
        <button className="btn-ghost !py-2" onClick={() => setDialog("paste")} title="From a spreadsheet, a document or an AI assistant">
          📋 Paste a board
        </button>
        {!guest && (
          <a className="btn-ghost !py-2" href={`/api/boards/${board.id}/export`}>
            ⬇ Export JSON
          </a>
        )}
        {!guest && <ImportBoardButton className="btn-ghost !py-2" label="⬆ Import as new" />}
        <span className="ml-auto text-white/55 max-sm:hidden">
          {filled}/{total} clues filled
        </span>
      </div>

      {/* round tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-line no-scrollbar max-sm:-mx-3 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:overflow-y-hidden max-sm:px-3 max-sm:pt-px [&>*]:shrink-0">
        {content.rounds.map((r, i) => (
          <button
            key={r.id}
            onClick={() => setTab(i)}
            className={`-mb-px rounded-t-lg border px-4 py-2 text-sm font-semibold ${tab === i ? "border-line border-b-[var(--ui-bg)] bg-ui-bg text-gold" : "border-transparent text-white/60 hover:text-white"}`}
          >
            {r.name || `Round ${i + 1}`}
          </button>
        ))}
        <button
          onClick={() => {
            if (!content.final) mutate((d) => void (d.final = { category: "", text: "", answer: "", media: null, answerMedia: null }));
            setTab("final");
          }}
          className={`-mb-px rounded-t-lg border px-4 py-2 text-sm font-semibold ${tab === "final" ? "border-line border-b-[var(--ui-bg)] bg-ui-bg text-gold" : "border-transparent text-white/60 hover:text-white"}`}
        >
          {content.final ? "Final Jeopardy" : "+ Final"}
        </button>
        {content.rounds.length < MAX_ROUNDS && (
          <button onClick={addRound} className="px-3 py-2 text-sm text-white/50 hover:text-white">
            + Round
          </button>
        )}
      </div>

      {round && typeof tab === "number" && (
        <>
          <RoundSettings
            key={round.id}
            narrow={narrow}
            round={round}
            onName={(name) => mutate((d) => void (d.rounds[tab].name = name))}
            onKind={(kind) => mutate((d) => void (d.rounds[tab].kind = kind))}
            onValues={setValues}
            onAddCategory={addCategory}
            onRemoveRound={() => void removeRound(tab)}
            canAddCategory={round.categories.length < MAX_COLS}
            zoomControl={
              <div className="ml-auto flex items-center gap-1 max-sm:hidden" role="group" aria-label="Board zoom">
                <button className="btn-ghost !px-2.5 !py-1.5" onClick={() => zoomOut && setZoom(zoomOut)} disabled={!zoomOut} title="Zoom out" aria-label="Zoom out">
                  −
                </button>
                <span className="w-11 text-center tabular-nums text-white/70" aria-live="polite">
                  {scalePct}%
                </span>
                <button className="btn-ghost !px-2.5 !py-1.5" onClick={() => zoomIn && setZoom(zoomIn)} disabled={!zoomIn} title="Zoom in" aria-label="Zoom in">
                  +
                </button>
                <button
                  className={`btn-ghost !py-1.5 ${zoom === "fit" ? "!text-gold" : ""}`}
                  onClick={() => setZoom("fit")}
                  aria-pressed={zoom === "fit"}
                  title="Shrink the board so every category fits on screen"
                >
                  Fit
                </button>
              </div>
            }
          />
          {narrow && (
            <div style={themeVars(content.theme)}>
              <PhoneRound
                round={round}
                cat={phoneCat}
                setCat={setPhoneCat}
                canAddCategory={round.categories.length < MAX_COLS}
                onAddCategory={addCategory}
                onName={setCategoryName}
                onMove={moveCategory}
                onRemove={removeCategory}
                onPatch={patchClue}
                onSwap={swapClues}
                onOpen={(c, r) => setEditing({ c, r })}
                onFieldKey={onFieldKey}
                onNameKey={onNameKey}
                onPasteAt={onPasteAt}
                uploading={uploading}
              />
            </div>
          )}
          <div ref={setGridWrap} className={`overflow-x-auto pb-2 ${narrow ? "hidden" : ""}`} style={themeVars(content.theme)}>
            {!narrow && <div
              className="grid gap-1.5"
              style={{ gridTemplateColumns: `repeat(${cols}, minmax(${COL_MIN}px, 1fr))`, minWidth: naturalWidth, zoom: scale }}
            >
              {round.categories.map((cat, c) => (
                <div
                  key={cat.id}
                  onDragOver={(e) => drag?.type === "cat" && e.preventDefault()}
                  onDrop={() => {
                    if (drag?.type === "cat") moveCategory(drag.c, c);
                    setDrag(null);
                  }}
                  className={`flex flex-col gap-1 rounded-lg bg-[var(--board)] p-1.5 ${drag?.type === "cat" && drag.c !== c ? "outline-2 outline-dashed outline-gold/50" : ""}`}
                >
                  <div className="flex items-center gap-1">
                    <span
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = "move";
                        setDrag({ type: "cat", c });
                      }}
                      onDragEnd={() => setDrag(null)}
                      className="grid h-8 w-6 cursor-grab place-items-center text-white/55 select-none active:cursor-grabbing"
                      title="Drag to reorder categories"
                    >
                      ⠿
                    </span>
                    <button className={iconBtn} title="Move left" aria-label={`Move ${cat.name || `category ${c + 1}`} left`} onClick={() => moveCategory(c, c - 1)} disabled={c === 0}>
                      ◀
                    </button>
                    <button className={iconBtn} title="Move right" aria-label={`Move ${cat.name || `category ${c + 1}`} right`} onClick={() => moveCategory(c, c + 1)} disabled={c === round.categories.length - 1}>
                      ▶
                    </button>
                    <button className={`${iconBtn} ml-auto hover:!text-red-300`} title="Delete category" aria-label={`Delete ${cat.name || `category ${c + 1}`}`} onClick={() => removeCategory(c)} disabled={round.categories.length <= 1}>
                      ✕
                    </button>
                  </div>
                </div>
              ))}
              {/* category names */}
              {round.categories.map((cat, c) => (
                <textarea
                  key={`n-${cat.id}`}
                  data-cat={c}
                  rows={2}
                  maxLength={200}
                  value={cat.name}
                  placeholder={`Category ${c + 1}`}
                  onChange={(e) => setCategoryName(c, e.target.value)}
                  onKeyDown={(e) => onNameKey(e, c)}
                  onPaste={(e) => onPasteAt(e, { c, r: 0, field: "name" })}
                  className="cat-text resize-none rounded-lg border border-transparent bg-[var(--board)] px-2 py-2 text-center text-sm text-white outline-none placeholder:text-white/50 focus:border-gold"
                />
              ))}
              {/* clue cells, row-major so Tab moves across a row */}
              {round.values.flatMap((value, r) =>
                round.categories.map((cat, c) => {
                  const q = cat.clues[r];
                  const isDropTarget = drag?.type === "clue" && !(drag.c === c && drag.r === r);
                  return (
                    <div
                      key={`${cat.id}-${r}`}
                      onDragOver={(e) => {
                        if (drag?.type === "clue") return e.preventDefault();
                        if (!hasFiles(e)) return;
                        e.preventDefault();
                        setFileOver(q.id);
                      }}
                      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setFileOver((id) => (id === q.id ? null : id))}
                      onDrop={(e) => {
                        setFileOver(null);
                        const file = e.dataTransfer.files[0];
                        if (file) {
                          e.preventDefault();
                          void attach(q.id, file);
                        } else if (drag?.type === "clue") swapClues({ c: drag.c, r: drag.r }, { c, r });
                        setDrag(null);
                      }}
                      className={`flex flex-col gap-1 rounded-lg border bg-panel p-1.5 ${q.dailyDouble ? "border-gold/70" : "border-line"} ${fileOver === q.id ? "outline-2 outline-gold" : isDropTarget ? "outline-2 outline-dashed outline-gold/50" : ""}`}
                    >
                      <div className="flex items-center gap-1 text-xs">
                        <span
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.effectAllowed = "move";
                            setDrag({ type: "clue", c, r });
                          }}
                          onDragEnd={() => setDrag(null)}
                          className="grid h-8 w-5 cursor-grab place-items-center text-white/55 select-none"
                          title="Drag onto another cell to swap"
                        >
                          ⠿
                        </span>
                        <span className="money text-sm">${value}</span>
                        <DailyDoubleChip on={q.dailyDouble} onToggle={() => patchClue(c, r, { dailyDouble: !q.dailyDouble })} where={`${cat.name || `Category ${c + 1}`} $${value}`} />
                        {(q.media || q.answerMedia) && <span title="Has media">🖼</span>}
                        {uploading.has(q.id) && <span className="text-white/70">Uploading…</span>}
                        <button tabIndex={-1} className={`${iconBtn} ml-auto`} onClick={() => setEditing({ c, r })} title="Open full editor (Ctrl+Enter)" aria-label={`Pictures, sound and Daily Double for ${cat.name || `Category ${c + 1}`} $${value}`}>
                          ⋯
                        </button>
                      </div>
                      <GrowingText
                        data-nav={`${r}-${c}-0`}
                        maxLength={2000}
                        value={q.text}
                        placeholder="Clue"
                        aria-label={`${cat.name || `Category ${c + 1}`} $${value} clue`}
                        onChange={(e) => patchClue(c, r, { text: e.target.value })}
                        onKeyDown={(e) => onFieldKey(e, r, c, 0)}
                        onPaste={(e) => onPasteAt(e, { c, r, field: "clue" })}
                        className="rounded border border-transparent bg-black/20 px-1.5 py-1 text-sm outline-none placeholder:text-white/25 focus:border-gold"
                      />
                      <input
                        data-nav={`${r}-${c}-1`}
                        maxLength={1000}
                        value={q.answer}
                        placeholder="Answer"
                        aria-label={`${cat.name || `Category ${c + 1}`} $${value} answer`}
                        onChange={(e) => patchClue(c, r, { answer: e.target.value })}
                        onKeyDown={(e) => onFieldKey(e, r, c, 1)}
                        onPaste={(e) => onPasteAt(e, { c, r, field: "answer" })}
                        className="rounded border border-transparent bg-black/20 px-1.5 py-1 text-sm text-gold outline-none placeholder:text-white/25 focus:border-gold"
                      />
                    </div>
                  );
                }),
              )}
            </div>}
          </div>
          <p className="text-xs text-white/55 max-sm:hidden">
            Enter goes clue, answer, next clue · Tab moves across · Alt+Arrows move around · Ctrl+Enter opens the full editor (pictures, sound) · paste cells from a spreadsheet, or drop a picture on a clue · drag ⠿ to reorder · changes save automatically
          </p>
        </>
      )}

      {tab === "final" && content.final && (
        <FinalEditor
          final={content.final}
          onChange={(patch) => mutate((d) => void (d.final = { ...d.final!, ...patch }))}
          onRemove={() => {
            change("Final Jeopardy removed", (d) => void (d.final = null));
            setTab(content.rounds.length ? 0 : "final");
          }}
        />
      )}
      {tab === "final" && !content.final && (
        <div className="card text-center text-white/60">
          This board has no rounds yet.{" "}
          <button className="text-gold underline" onClick={addRound}>
            Add a round
          </button>
        </div>
      )}

      {editing && round && round.categories[editing.c]?.clues[editing.r] && (
        <ClueEditor
          clue={round.categories[editing.c].clues[editing.r]}
          category={round.categories[editing.c].name}
          value={round.values[editing.r]}
          onChange={(patch) => patchClue(editing.c, editing.r, patch)}
          onClose={() => {
            const at = editing;
            setEditing(null);
            setTimeout(() => focusField(at.r, at.c, 0), 0);
          }}
          onNext={() => stepEditor(1)}
          onPrev={() => stepEditor(-1)}
        />
      )}
      {dialog === "paste" && <PasteDialog content={content} tab={tab} onClose={() => setDialog(null)} onApply={applyParsed} />}
      {dialog === "category" && round && <ImportCategoryDialog rows={round.values.length} onApply={addCopiedCategory} onClose={() => setDialog(null)} />}
      {dialog === "theme" && <ThemeDialog theme={content.theme} onChange={(t) => mutate((d) => void (d.theme = t))} onClose={() => setDialog(null)} />}
      {(dialog === "check" || dialog === "check-play") && (
        <ChecklistDialog issues={issues} hints={hints} onPlaceDailyDoubles={placeDailyDoubles} filled={filled} total={total} aboutToPlay={dialog === "check-play"} onJump={jump} onPlay={() => void startGame(true)} onClose={() => setDialog(null)} />
      )}
      {dialog === "details" && <DetailsDialog meta={meta} onSave={setMeta} onClose={() => setDialog(null)} />}
      {dialog === "share" && <ShareDialog boardId={board.id} initial={{ token: board.shareToken, mode: board.shareMode, listed: !!board.listed }} onClose={() => setDialog(null)} />}
      {dialog === "versions" && <VersionsDialog boardId={board.id} onClose={() => setDialog(null)} beforeRestore={flush} />}

      <ToastBar toast={toast} onClose={() => setToast(null)} />

      <div className="pt-4 text-sm">
        <Link href="/dashboard" className="text-white/50 hover:text-white">
          ← Back to boards
        </Link>
      </div>
    </div>
  );
}

/** Icon buttons on the grid: small to look at, a full square to hit. */
const iconBtn = "grid h-8 w-8 shrink-0 place-items-center rounded text-xs text-white/50 hover:bg-white/10 hover:text-white disabled:opacity-30 pointer-coarse:h-11 pointer-coarse:w-11";

function draftTime(at: number): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

function SaveBadge({ status, problem, guest }: { status: SaveStatus; problem?: SaveProblem; guest?: boolean }) {
  const map: Record<SaveStatus, [string, string]> = {
    saved: [guest ? "✓ Saved in this browser" : "✓ Saved", "text-green-400"],
    dirty: ["Editing…", "text-white/50"],
    saving: ["Saving…", "text-white/60"],
    error: [problem === "offline" ? "⚠ Offline" : "⚠ Not saved", "text-red-300"],
  };
  const [label, cls] = map[status];
  return (
    <span className={`text-sm ${cls}`} aria-live="polite">
      {label}
    </span>
  );
}

/** Why the board is not saved, and what happens next, in words. */
function SaveTrouble({ problem, onRetry }: { problem: { kind: SaveProblem; message: string; kept: boolean }; onRetry: () => void }) {
  const kept = problem.kept ? "Your changes are kept on this device" : "Keep this page open";
  const text = {
    offline: `No connection. ${kept}, and will be saved when it is back.`,
    server: `The server could not save just now. ${kept}, and it will try again by itself.`,
    signedout: `You are signed out, so nothing is being saved. ${kept}. Sign in on the new tab, then come back here.`,
    conflict: "",
    blocked: `${problem.message}. ${kept}.`,
  }[problem.kind];
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-400/50 bg-amber-500/10 px-3 py-2 text-sm" role="alert">
      <span className="min-w-0 flex-1 basis-60">{text}</span>
      {problem.kind === "signedout" && (
        <a className="btn-primary !py-1.5 pointer-coarse:min-h-11" href="/login?next=/dashboard" target="_blank" rel="noopener">
          Sign in
        </a>
      )}
      <button className="btn-ghost !py-1.5 pointer-coarse:min-h-11" onClick={onRetry}>
        Try now
      </button>
    </div>
  );
}

function RoundSettings({
  round,
  onName,
  onKind,
  onValues,
  onAddCategory,
  onRemoveRound,
  canAddCategory,
  zoomControl,
  narrow,
}: {
  /** On a phone these are folded away: the clues matter more. */
  narrow: boolean;
  zoomControl?: React.ReactNode;
  round: Round;
  onName: (s: string) => void;
  onKind: (k: Round["kind"]) => void;
  onValues: (s: string) => void;
  onAddCategory: () => void;
  onRemoveRound: () => void;
  canAddCategory: boolean;
}) {
  const [values, setValuesText] = useState(round.values.join(", "));
  useEffect(() => setValuesText(round.values.join(", ")), [round.values]);
  const preset = round.kind === "double" ? DOUBLE_VALUES : SINGLE_VALUES;
  const fields = (
    <div className={`flex flex-wrap items-end gap-3 text-sm max-sm:grid max-sm:grid-cols-2 max-sm:gap-2 ${narrow ? "pt-2" : "rounded-xl border border-line bg-panel p-3"}`}>
      <label className="flex flex-col gap-1">
        <span className="text-white/60">Round name</span>
        <input className="input !w-48 !py-1.5 max-sm:!w-full" value={round.name} maxLength={80} onChange={(e) => onName(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-white/60">Type</span>
        <select className="input !w-36 !py-1.5 max-sm:!w-full" value={round.kind} onChange={(e) => onKind(e.target.value as Round["kind"])}>
          <option value="single">Single</option>
          <option value="double">Double</option>
        </select>
      </label>
      <label className="flex min-w-56 flex-1 flex-col gap-1 max-sm:col-span-2 max-sm:min-w-0">
        <span className="text-white/60">Point values (one per row)</span>
        <input
          className="input !py-1.5"
          value={values}
          onChange={(e) => setValuesText(e.target.value)}
          onBlur={() => onValues(values)}
          onKeyDown={(e) => e.key === "Enter" && onValues(values)}
          placeholder={preset.join(", ")}
        />
      </label>
      <button className="btn-ghost !py-1.5" onClick={() => onValues(preset.join(","))} title="Reset to standard values">
        Standard
      </button>
      <button className="btn-ghost !py-1.5" onClick={onAddCategory} disabled={!canAddCategory}>
        + Category
      </button>
      <button className="btn-ghost !py-1.5 text-red-300" onClick={onRemoveRound}>
        Delete round
      </button>
      {zoomControl}
    </div>
  );
  if (!narrow) return fields;
  return (
    <details className="rounded-xl border border-line bg-panel px-3 text-sm open:pb-3">
      <summary className="flex min-h-11 cursor-pointer items-center gap-2">
        <span aria-hidden>⚙</span>
        <span className="min-w-0 truncate">
          Round settings: {round.name}, ${round.values[0]} to ${round.values.at(-1)}
        </span>
      </summary>
      {fields}
    </details>
  );
}

function FinalEditor({
  final,
  onChange,
  onRemove,
}: {
  final: NonNullable<BoardContent["final"]>;
  onChange: (p: Partial<NonNullable<BoardContent["final"]>>) => void;
  onRemove: () => void;
}) {
  return (
    <div className="grid gap-4 rounded-xl border border-line bg-panel p-4 md:grid-cols-2">
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-sm text-white/70">Category (shown first, while players wager)</span>
          <input data-final className="input cat-text text-lg" maxLength={200} value={final.category} onChange={(e) => onChange({ category: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-sm text-white/70">Clue</span>
          <textarea className="input min-h-28 text-lg" maxLength={2000} value={final.text} onChange={(e) => onChange({ text: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-sm text-white/70">Answer</span>
          <input className="input text-lg text-gold" maxLength={1000} value={final.answer} onChange={(e) => onChange({ answer: e.target.value })} />
        </label>
        <button className="self-start text-sm text-red-300 underline" onClick={onRemove}>
          Remove Final Jeopardy
        </button>
      </div>
      <div className="flex flex-col gap-4">
        <MediaPicker label="Clue media" value={final.media} onChange={(m) => onChange({ media: m })} />
        <MediaPicker label="Answer media" value={final.answerMedia} onChange={(m) => onChange({ answerMedia: m })} />
      </div>
    </div>
  );
}
