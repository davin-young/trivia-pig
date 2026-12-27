"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { boardContentSchema } from "@/shared/board";
import { mergeBoard, type BoardDoc } from "@/shared/mergeBoard";

/** Where a guest's board lives until they sign in. */
export const GUEST_DRAFT_KEY = "tp:guest-board";

export type SaveStatus = "saved" | "dirty" | "saving" | "error";

/**
 * Why the last save failed.
 * offline / server: tried again by itself. signedout: tried again when the person comes back to
 * this tab. conflict: waits for a choice. blocked: only another edit or a click can help.
 */
export type SaveProblem = "offline" | "server" | "signedout" | "conflict" | "blocked";

class SaveError extends Error {
  constructor(
    readonly problem: SaveProblem,
    message: string,
  ) {
    super(message);
  }
}

/** The board changed on the server in a way that could not be merged without asking. */
export interface Conflict {
  theirs: BoardDoc;
  rev: number;
  /** What both sides changed, in words. */
  what: string[];
  /** False when rounds or categories were rearranged on both sides: then it is one board or the other. */
  mergeable: boolean;
}

/** Work that never reached the server, kept in this browser. */
export interface UnsavedDraft {
  key: string;
  at: number;
  doc: BoardDoc;
  base: BoardDoc | null;
}

const RETRY_SECONDS = [2, 5, 10, 15];
/** Bar Wi-Fi can hang for minutes without failing. */
const SAVE_TIMEOUT_MS = 20_000;
const DRAFT_MAX_AGE_MS = 30 * 86400_000;
const draftPrefix = (boardId: string) => `tp:unsaved:${boardId}:`;

/** What a save sends. A title being retyped is empty for a moment; the server keeps the old one then. */
const saveBody = (baseRev: number | undefined, snapshot: string | undefined, d: BoardDoc) => JSON.stringify({ ...d, title: d.title.trim() || undefined, baseRev, snapshot });

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function readDoc(raw: unknown): BoardDoc | null {
  const d = raw as Partial<BoardDoc> | null;
  const content = boardContentSchema.safeParse(d?.content);
  if (!d || !content.success) return null;
  return {
    title: typeof d.title === "string" ? d.title : "",
    description: typeof d.description === "string" ? d.description : "",
    tags: Array.isArray(d.tags) ? d.tags.filter((t): t is string => typeof t === "string") : [],
    folder: typeof d.folder === "string" ? d.folder : "",
    content: content.data,
  };
}

/** Drafts left in this browser for a board, newest first. Ones that hold nothing new are removed. */
function readDrafts(boardId: string, current: BoardDoc): UnsavedDraft[] {
  const out: UnsavedDraft[] = [];
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((k): k is string => !!k?.startsWith(draftPrefix(boardId)));
    for (const key of keys) {
      let draft: UnsavedDraft | null = null;
      try {
        const raw = JSON.parse(localStorage.getItem(key) ?? "null") as { at?: number; doc?: unknown; base?: unknown } | null;
        const doc = readDoc(raw?.doc);
        if (doc && typeof raw?.at === "number" && Date.now() - raw.at < DRAFT_MAX_AGE_MS) draft = { key, at: raw.at, doc, base: readDoc(raw.base) };
      } catch {}
      // Merging it into the board as it is now would change nothing: that save did arrive.
      const merged = draft && mergeBoard(draft.base ?? current, draft.doc, current);
      if (!draft || (merged?.doc && !merged.conflicts.length && JSON.stringify(readDoc(merged.doc)) === JSON.stringify(readDoc(current)))) localStorage.removeItem(key);
      else out.push(draft);
    }
  } catch {}
  return out.sort((a, b) => b.at - a.at);
}

/**
 * Saves the board shortly after every change, keeps trying when the connection drops, keeps a copy
 * in this browser until the server has it, and merges changes made elsewhere.
 *
 * `latest` always holds the board as it is on screen; `doc` is the same thing as rendered.
 */
export function useAutosave({
  boardId,
  initialRev,
  guest,
  doc,
  latest,
  onReplace,
  onMerged,
}: {
  boardId: string;
  initialRev: number | undefined;
  guest: boolean;
  doc: BoardDoc;
  latest: React.RefObject<BoardDoc>;
  /** Put this board on screen (it has changes from elsewhere). Must also set `latest`. */
  onReplace: (doc: BoardDoc) => void;
  /** Changes from another tab or person were added without a question. */
  onMerged: () => void;
}) {
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [problem, setProblem] = useState<{ kind: SaveProblem; message: string; kept: boolean } | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [draft, setDraft] = useState<UnsavedDraft | null>(null);

  /** The board as the server last had it, and its revision. */
  const base = useRef<BoardDoc>(doc);
  const rev = useRef(initialRev);
  /** The last board that needs no new save: loaded, already queued, or merged in by us. */
  const handled = useRef<BoardDoc>(doc);
  const dirty = useRef(false);
  const inFlight = useRef(false);
  const gone = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tries = useRef(0);
  const lastProblem = useRef<SaveProblem | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());
  /** Label for a version to keep before the next save. */
  const snapshot = useRef<string | undefined>(undefined);
  const draftKey = useRef("");
  const callbacks = useRef({ onReplace, onMerged });
  callbacks.current = { onReplace, onMerged };

  const keepDraft = useCallback((): boolean => {
    if (guest) return false;
    draftKey.current ||= draftPrefix(boardId) + Math.random().toString(36).slice(2, 10);
    try {
      localStorage.setItem(draftKey.current, JSON.stringify({ at: Date.now(), doc: latest.current, base: base.current }));
      return true;
    } catch {
      return false; // storage full or switched off
    }
  }, [boardId, guest, latest]);

  const dropDraft = useCallback(() => {
    if (!draftKey.current) return;
    try {
      localStorage.removeItem(draftKey.current);
    } catch {}
  }, []);

  const replace = useCallback((d: BoardDoc) => {
    handled.current = d;
    callbacks.current.onReplace(d);
  }, []);

  /** One save, including merging and saving again when the board changed elsewhere. */
  const save = useCallback(async () => {
    let merged = false;
    for (let attempt = 0; ; attempt++) {
      const sent = latest.current;
      const label = snapshot.current;
      const res = await fetch(`/api/boards/${boardId}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: saveBody(rev.current, label, sent),
        signal: AbortSignal.timeout(SAVE_TIMEOUT_MS),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; conflict?: boolean; rev?: number };
      if (res.ok) {
        if (typeof data.rev === "number") rev.current = data.rev;
        base.current = sent;
        if (snapshot.current === label) snapshot.current = undefined;
        if (merged) callbacks.current.onMerged();
        return;
      }
      const message = data.error ?? `Save failed (${res.status})`;
      if (res.status === 401) throw new SaveError("signedout", message);
      if (res.status >= 500 || res.status === 429) throw new SaveError("server", message);
      if (res.status !== 409 || !data.conflict) throw new SaveError("blocked", message);
      if (attempt >= 4) throw new SaveError("server", message);

      const now = await fetch(`/api/boards/${boardId}`, { cache: "no-store", signal: AbortSignal.timeout(SAVE_TIMEOUT_MS) });
      if (!now.ok) throw new SaveError(now.status === 401 ? "signedout" : "server", message);
      const raw = (await now.json()) as Record<string, unknown>;
      const theirs = readDoc(raw);
      if (!theirs) throw new SaveError("blocked", message);
      const m = mergeBoard(base.current, latest.current, theirs);
      if (!m.doc || m.conflicts.length) {
        setConflict({ theirs, rev: Number(raw.rev), what: m.conflicts, mergeable: !!m.doc });
        throw new SaveError("conflict", message);
      }
      base.current = theirs;
      rev.current = Number(raw.rev);
      replace(m.doc);
      merged = true;
    }
  }, [boardId, latest, replace]);

  const flush = useCallback((): Promise<void> => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!dirty.current) return chain.current;
    chain.current = chain.current.then(async () => {
      if (!dirty.current) return;
      dirty.current = false;
      inFlight.current = true;
      setStatus("saving");
      try {
        if (guest) localStorage.setItem(GUEST_DRAFT_KEY, JSON.stringify(latest.current));
        else await save();
        tries.current = 0;
        lastProblem.current = null;
        setProblem(null);
        setConflict(null);
        // Typed while this save was on its way: the copy here is still the only one.
        if (!dirty.current) dropDraft();
        setStatus(dirty.current ? "dirty" : "saved");
      } catch (e) {
        dirty.current = true;
        const kind: SaveProblem = e instanceof SaveError ? e.problem : guest ? "blocked" : "offline";
        lastProblem.current = kind;
        if (kind !== "conflict") setConflict(null);
        setProblem({ kind, message: guest ? "This browser has no room left to keep the board" : (e as Error).message, kept: keepDraft() });
        setStatus("error");
        if ((kind === "offline" || kind === "server") && !gone.current) {
          const s = RETRY_SECONDS[Math.min(tries.current++, RETRY_SECONDS.length - 1)];
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => void flush(), s * 1000);
        }
      } finally {
        inFlight.current = false;
      }
    });
    return chain.current;
  }, [guest, latest, save, keepDraft, dropDraft]);

  // Every change on screen is saved 0.8 s after the last one.
  useEffect(() => {
    const h = handled.current;
    if (doc.content === h.content && doc.title === h.title && doc.description === h.description && doc.tags === h.tags && doc.folder === h.folder) return;
    handled.current = doc;
    dirty.current = true;
    // While a save keeps failing, the badge should go on saying so.
    setStatus((s) => (s === "error" ? s : "dirty"));
    if (lastProblem.current) keepDraft();
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 800);
  }, [doc, flush, keepDraft]);

  // The network is back, or the person is (perhaps from signing in on another tab).
  useEffect(() => {
    if (guest) return;
    const again = () => {
      const p = lastProblem.current;
      if (!dirty.current || document.visibilityState !== "visible" || !p || p === "conflict" || p === "blocked") return;
      tries.current = 0;
      void flush();
    };
    window.addEventListener("online", again);
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("online", again);
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [guest, flush]);

  // Leaving by a link inside the site: no browser event fires, so save here.
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      if (!dirty.current && !inFlight.current) return;
      keepDraft();
      void flush();
    };
  }, [flush, keepDraft]);

  // Closing the tab or leaving the site.
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!dirty.current && !inFlight.current) return;
      if (guest) {
        try {
          localStorage.setItem(GUEST_DRAFT_KEY, JSON.stringify(latest.current));
        } catch {}
        return;
      }
      keepDraft();
      // Best effort save; also ask the browser to confirm leaving.
      if (dirty.current)
        void fetch(`/api/boards/${boardId}`, { method: "PUT", headers: { "content-type": "application/json" }, body: saveBody(rev.current, snapshot.current, latest.current), keepalive: true }).catch(() => {});
      e.preventDefault();
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [boardId, guest, latest, keepDraft]);

  // Work left behind by an earlier visit.
  useEffect(() => {
    if (!guest) setDraft(readDrafts(boardId, base.current)[0] ?? null);
  }, [boardId, guest]);

  const discardDraft = useCallback(() => {
    setDraft((d) => {
      if (!d) return null;
      try {
        localStorage.removeItem(d.key);
      } catch {}
      return readDrafts(boardId, base.current)[0] ?? null;
    });
  }, [boardId]);

  /**
   * Put the kept work back: merged into the board as it is now, or in its place when that is not
   * possible. Returns what both sides had changed (the kept work won), so the editor can say so.
   */
  const restoreDraft = useCallback((): string[] => {
    if (!draft) return [];
    const m = mergeBoard(draft.base ?? latest.current, draft.doc, latest.current);
    dropDraft();
    draftKey.current = draft.key; // removed once the server has it
    snapshot.current = "Before unsaved changes were put back";
    setDraft(readDrafts(boardId, base.current).find((d) => d.key !== draft.key) ?? null);
    callbacks.current.onReplace(m.doc ?? draft.doc);
    return m.conflicts;
  }, [boardId, draft, latest, dropDraft]);

  /**
   * Settle a conflict. With "mine" or "theirs", only what both sides changed goes one way, and
   * everything else from both is kept. A board that could not be merged is taken whole.
   */
  const resolve = useCallback(
    (side: "mine" | "theirs") => {
      if (!conflict) return;
      const { theirs } = conflict;
      const m = mergeBoard(base.current, latest.current, theirs, side);
      base.current = theirs;
      rev.current = conflict.rev;
      setConflict(null);
      setProblem(null);
      lastProblem.current = null;
      if (side === "mine") snapshot.current = "Before it was overwritten";
      const next = m.doc ?? (side === "mine" ? latest.current : theirs);
      if (next !== latest.current) replace(next);
      dirty.current = next !== theirs;
      if (dirty.current) void flush();
      else {
        dropDraft();
        setStatus("saved");
      }
    },
    [conflict, latest, flush, replace, dropDraft],
  );

  /**
   * Before something that replaces a lot of work: save what is typed so far, and have the server
   * keep that as a version when the next save arrives. Never holds the person up for long.
   */
  const beforeBigChange = useCallback(
    async (label: string) => {
      if (guest) return;
      if (dirty.current || inFlight.current) await Promise.race([flush(), wait(2500)]);
      snapshot.current = label;
    },
    [guest, flush],
  );

  return { status, problem, conflict, draft, flush, resolve, restoreDraft, discardDraft, beforeBigChange };
}
