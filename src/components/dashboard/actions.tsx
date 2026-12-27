"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { TEMPLATES } from "@/shared/board";
import { BoardCheckNotice } from "@/components/builder/BoardCheckNotice";
import { Dialog } from "./Dialog";

export async function call(url: string, method: string, body?: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  if (!res) return { ok: false, data: { error: "Can't reach the server. Check your connection and try again." } };
  // The sign-in ran out while the page was open: sign in, and come back to where this was.
  if (res.status === 401) window.location.href = `${window.location.origin}/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, data };
}

/** Button that runs an API call (with optional confirm) and refreshes the page. */
export function ActionButton({
  url,
  method = "POST",
  body,
  confirmText,
  children,
  className = "btn-ghost !px-3 !py-1.5 text-sm",
  onDone,
}: {
  url: string;
  method?: string;
  body?: unknown;
  confirmText?: string;
  children: React.ReactNode;
  className?: string;
  onDone?: (data: Record<string, unknown>) => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={busy}
        onClick={async () => {
          if (confirmText && !confirm(confirmText)) return;
          setBusy(true);
          setError(null);
          const r = await call(url, method, body);
          setBusy(false);
          if (!r.ok) return setError(errorText(r.data.error));
          if (onDone) onDone(r.data);
          else router.refresh();
        }}
      >
        {children}
      </button>
      <ErrorLine text={error} />
    </>
  );
}

function errorText(e: unknown): string {
  return typeof e === "string" ? e : "Something went wrong. Try again.";
}

/** A line of its own under the row of buttons it belongs to. */
function ErrorLine({ text }: { text: string | null }) {
  return text ? <span role="alert" className="order-last basis-full text-sm text-red-300">{text}</span> : null;
}

/**
 * Open the big screen in a new tab. Browsers only allow that inside the click, before the game
 * has a code, so the tab opens empty and is sent on (or closed again) when the answer is in.
 */
function displayTab(): (code: string | null) => void {
  const tab = window.open("about:blank", "_blank");
  if (tab) {
    try {
      tab.document.title = "Opening the big screen…";
      tab.document.body.style.background = "#060b2e";
      tab.opener = null;
    } catch {}
  }
  return (code) => (code ? tab?.location.replace(`${window.location.origin}/display/${code}`) : tab?.close());
}

/** Make the game, then go straight to its host controls (and open the big screen beside them, if asked). */
function useStart() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async (url: string, body: unknown, display: boolean) => {
    const show = display ? displayTab() : null;
    setBusy(true);
    setError(null);
    const r = await call(url, "POST", body);
    if (!r.ok) {
      show?.(null);
      setBusy(false);
      return setError(errorText(r.data.error));
    }
    const code = String(r.data.code);
    show?.(code);
    // Still busy until the host page is there, so a second tap cannot make a second game.
    router.push(`/host/${code}`);
  };
  return { start, busy, error };
}

const DISPLAY_KEY = "tp.openDisplay";

/** "Also open the big screen": remembered on this device. A phone or tablet is seldom the big screen, so there it starts off. */
function useOpenDisplay(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      const saved = localStorage.getItem(DISPLAY_KEY);
      if (saved) return saved === "1";
    } catch {}
    return !window.matchMedia("(pointer: coarse)").matches;
  });
  return [
    on,
    (next) => {
      setOn(next);
      try {
        localStorage.setItem(DISPLAY_KEY, next ? "1" : "0");
      } catch {}
    },
  ];
}

function DisplayChoice({ on, set }: { on: boolean; set: (on: boolean) => void }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
      <input type="checkbox" className="h-5 w-5" checked={on} onChange={(e) => set(e.target.checked)} />
      Also open the big screen in a new tab
    </label>
  );
}

/** What the server knows when the dialog opens (GET /api/games/start). */
interface StartInfo {
  defaults: { teams: boolean; everyone: boolean } | null;
  last: { id: string; finishedAt: string; teams: boolean; everyone: boolean; quick: boolean; teamCount: number; special: string[] } | null;
  rooms: { id: string; code: string; title: string; people: number; playing: boolean }[];
}

/** Start a game from a board, or with `rematchOf` the next game for the people of that one. */
export function StartGameButton({
  boardId,
  problems = [],
  rematchOf,
  label = "▶ Start game",
}: {
  boardId: string;
  /** From the board check; shown before starting, never blocks. */
  problems?: string[];
  rematchOf?: string;
  label?: string;
}) {
  const [asking, setAsking] = useState(false);
  const [info, setInfo] = useState<StartInfo | null>(null);
  const [choosing, setChoosing] = useState(false);
  const close = () => {
    setInfo(null);
    setChoosing(false);
  };
  return (
    <>
      <button
        type="button"
        className="btn-primary !px-3 !py-1.5 text-sm"
        disabled={asking}
        onClick={async () => {
          if (rematchOf) return setChoosing(true);
          setAsking(true);
          // Asked now and not when the page loaded: people may have joined, or left, since. A slow
          // answer does not hold up the start; the dialog then only offers a new room.
          const late = new Promise<null>((done) => setTimeout(() => done(null), 2000));
          const r = await Promise.race([call(`/api/games/start?board=${encodeURIComponent(boardId)}`, "GET"), late]);
          setAsking(false);
          setInfo(r?.ok ? (r.data as unknown as StartInfo) : { defaults: null, last: null, rooms: [] });
        }}
      >
        {label}
      </button>
      {info && <StartDialog boardId={boardId} info={info} onClose={close} warning={<BoardCheckNotice problems={problems} boardId={boardId} />} />}
      {rematchOf && choosing && <RematchDialog gameId={rematchOf} board={{ boardId }} onClose={close} warning={<BoardCheckNotice problems={problems} boardId={boardId} />} />}
    </>
  );
}

interface GameKind {
  teams: boolean;
  everyone: boolean;
  quick: boolean;
}
const KIND_KEY = "tp.gameKind";

function KindChoice({ on, title, hint, onClick }: { on: boolean; title: string; hint: string; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={`flex-1 rounded-xl border p-3 text-left ${on ? "border-gold bg-gold/10" : "border-line"}`}>
      <div className={`font-semibold ${on ? "text-gold" : ""}`}>{title}</div>
      <div className="text-xs text-white/60">{hint}</div>
    </button>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Dec 19: 4 teams, buzz in, full board, same settings. Also on: streamer mode." */
function lastTimeLine(last: NonNullable<StartInfo["last"]>): string {
  const day = new Date(last.finishedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const who = last.teams ? (last.teamCount ? plural(last.teamCount, "team") : "teams") : "individuals";
  const special = last.special.length ? ` Also on: ${last.special.join(", ")}.` : "";
  return `${day}: ${who}, ${last.everyone ? "everyone answers" : "buzz in"}, ${last.quick ? "quick game" : "full board"}, same settings. New sign-in for players.${special}`;
}

/** Pick how to play before the game is made. Everything here can still be changed in the lobby, except the length. */
function StartDialog({ boardId, info, onClose, warning }: { boardId: string; info: StartInfo; onClose: () => void; warning?: React.ReactNode }) {
  const { start, busy, error } = useStart();
  const { last, rooms } = info;
  const [separate, setSeparate] = useState(rooms.length === 0);
  const [display, setDisplay] = useOpenDisplay();
  const [touched, setTouched] = useState(false);
  const [kind, setKind] = useState<GameKind>(() => {
    let saved: Partial<GameKind> | null = null;
    try {
      saved = JSON.parse(localStorage.getItem(KIND_KEY) ?? "null") as Partial<GameKind> | null;
    } catch {}
    // The defaults the host saved hold on every device; what this browser started last is only a guess.
    const from = info.defaults ?? saved;
    return { teams: !!from?.teams, everyone: !!from?.everyone, quick: !!saved?.quick };
  });
  const set = (patch: Partial<GameKind>) => {
    setTouched(true);
    setKind((k) => ({ ...k, ...patch }));
  };

  if (!separate) {
    const idle = !rooms[0].playing;
    return (
      <Dialog label="Move your room to this board?" onClose={onClose} locked={busy}>
        <div className="flex flex-col gap-4">
          <h2 className="text-xl font-bold">You have a room with people in it</h2>
          {warning}
          {rooms.map((r, i) => (
            <button
              key={r.id}
              type="button"
              data-main={i === 0 && idle ? "" : undefined}
              disabled={busy}
              className={`${i === 0 && idle ? "btn-primary" : "btn-ghost"} !block w-full py-3 text-left`}
              // The screens in that room follow by themselves, so no second big screen is opened.
              onClick={() => start(`/api/games/${r.id}/rematch`, { boardId }, false)}
            >
              <span className="block text-lg">
                {r.playing ? "End their game and move" : "Move"} the {plural(r.people, "person", "people")} in {r.code} to this board
              </span>
              <span className="block text-sm font-normal opacity-80">
                {r.playing ? `They are playing “${r.title}” now. ` : `They are in “${r.title}”. `}
                Phones and the big screen follow by themselves. Same teams and settings, scores start at $0.
              </span>
            </button>
          ))}
          <ErrorLine text={error} />
          <div className="flex gap-2">
            <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
            <button type="button" data-main={idle ? undefined : ""} className={`${idle ? "btn-ghost" : "btn-primary"} flex-1`} disabled={busy} onClick={() => setSeparate(true)}>
              Start a separate room
            </button>
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog key="kind" label="How do you want to play?" onClose={onClose} locked={busy}>
      <div className="flex flex-col gap-4">
        <h2 className="text-xl font-bold">How do you want to play?</h2>
        {warning}
        {last && (
          <>
            <button
              type="button"
              data-main=""
              disabled={busy}
              className={`${touched ? "btn-ghost" : "btn-primary"} !block w-full py-3 text-left`}
              onClick={() => start("/api/games", { boardId, like: last.id }, display)}
            >
              <span className="block text-lg">🔁 Same as last time</span>
              <span className="block text-sm font-normal opacity-80">{lastTimeLine(last)}</span>
            </button>
            <div className="flex items-center gap-3 text-sm text-white/60 before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">or choose</div>
          </>
        )}
        <div>
          <div className="mb-1 text-sm text-white/70">Who scores</div>
          <div className="flex gap-2">
            <KindChoice on={!kind.teams} title="Individuals" hint="Everyone for themselves" onClick={() => set({ teams: false })} />
            <KindChoice on={kind.teams} title="Teams" hint="Phones join a team and share a score" onClick={() => set({ teams: true })} />
          </div>
        </div>
        <div>
          <div className="mb-1 text-sm text-white/70">Clues</div>
          <div className="flex gap-2">
            <KindChoice on={!kind.everyone} title="Buzz in" hint="First to buzz answers out loud" onClick={() => set({ everyone: false })} />
            <KindChoice on={kind.everyone} title="Everyone answers" hint="All write an answer. Good for big or remote groups" onClick={() => set({ everyone: true })} />
          </div>
        </div>
        <div>
          <div className="mb-1 text-sm text-white/70">Length</div>
          <div className="flex gap-2">
            <KindChoice on={!kind.quick} title="Full board" hint="Every round" onClick={() => set({ quick: false })} />
            <KindChoice on={kind.quick} title="Quick game" hint="About 15 minutes: first round, three rows, then the final" onClick={() => set({ quick: true })} />
          </div>
        </div>
        <DisplayChoice on={display} set={setDisplay} />
        <ErrorLine text={error} />
        <div className="flex gap-2">
          <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button
            type="button"
            data-main={last ? undefined : ""}
            className={`${last && !touched ? "btn-ghost" : "btn-primary"} flex-1 py-3`}
            disabled={busy}
            onClick={() => {
              try {
                localStorage.setItem(KIND_KEY, JSON.stringify(kind));
              } catch {}
              void start("/api/games", { boardId, quick: kind.quick, settings: { mode: kind.teams ? "team" : "solo", everyoneAnswers: kind.everyone } }, display);
            }}
          >
            {busy ? "Starting…" : "▶ Start game"}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/** Longer ago than this, the people who played have gone home. */
const SAME_NIGHT_MS = 3 * 3600_000;

interface RematchInfo {
  /** Null while that game is still going. */
  finishedAt: string | null;
  players: number;
  teams: number;
  /** Phones still connected to it. */
  people: number;
}

/** The next game for the people of a finished one: everyone who played, or only its teams and settings. */
export function RematchDialog({ gameId, board, onClose, warning }: { gameId: string; board: { boardId: string } | { sameBoard: true }; onClose: () => void; warning?: React.ReactNode }) {
  const { start, busy, error } = useStart();
  const [info, setInfo] = useState<RematchInfo | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [picked, setPicked] = useState<"keep" | "drop" | null>(null);
  const [display, setDisplay] = useOpenDisplay();
  useEffect(() => {
    let live = true;
    void call(`/api/games/start?rematch=${encodeURIComponent(gameId)}`, "GET").then((r) => {
      if (!live) return;
      if (r.ok) setInfo(r.data.rematch as RematchInfo);
      else setFailed(errorText(r.data.error));
    });
    return () => {
      live = false;
    };
  }, [gameId]);
  const here = (info?.people ?? 0) > 0;
  const [openedAt] = useState(() => Date.now());
  const longAgo = !!info?.finishedAt && openedAt - new Date(info.finishedAt).getTime() > SAME_NIGHT_MS;
  const players = picked ?? (longAgo && !here ? "drop" : "keep");
  return (
    <Dialog label="Who is coming along?" onClose={onClose} locked={busy}>
      <div className="flex min-h-56 flex-col gap-4">
        <h2 className="text-xl font-bold">Who is coming along?</h2>
        {warning}
        {info && (
          <>
            <div className="flex gap-2">
              <KindChoice
                on={players === "keep"}
                title="Everyone who played"
                hint={here ? `${plural(info.people, "phone")} still connected: they follow by themselves` : `${plural(info.players, "player")} from that game. Best right after it`}
                onClick={() => setPicked("keep")}
              />
              <KindChoice
                on={players === "drop"}
                title={info.teams ? "Same teams, new sign-in" : "New players"}
                hint={`${info.teams ? `${plural(info.teams, "team")}, no players yet.` : "An empty room, same settings."} Best for another night`}
                onClick={() => setPicked("drop")}
              />
            </div>
            <p className="text-sm text-white/70">
              The settings of that game come along too, and scores start at $0.
              {info.finishedAt === null && " That game is still going: this ends it."}
            </p>
            {!here && <DisplayChoice on={display} set={setDisplay} />}
          </>
        )}
        <ErrorLine text={failed ?? error} />
        <div className="mt-auto flex gap-2">
          <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" data-main="" className="btn-primary flex-1 py-3" disabled={busy || !info} onClick={() => start(`/api/games/${gameId}/rematch`, { ...board, players }, display && !here)}>
            {busy ? "Starting…" : "🔁 Start the rematch"}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/** Reads anything pasted into a board. Its reader is only fetched when somebody pastes. */
const PasteBoardBox = dynamic(() => import("@/components/builder/PasteBoard").then((m) => m.PasteBoardBox), { ssr: false, loading: () => <p className="p-3 text-sm text-white/60">Opening…</p> });

/** "New board" picker: templates, a paste, or import from a file. Enter makes the first template, the usual one. */
export function NewBoardButton() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [pasting, setPasting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function create(template: string) {
    setBusy(true);
    const r = await call("/api/boards", "POST", { title: title.trim() || "Untitled board", template });
    setBusy(false);
    if (!r.ok) return setMsg(String(r.data.error ?? "Couldn't create board"));
    router.push(`/boards/${r.data.id}/edit`);
  }

  async function importFile(file: File) {
    if (file.size > 2_000_000) return setMsg("That file is too large (2 MB max)");
    setBusy(true);
    const text = await file.text();
    const r = await call("/api/boards/import", "POST", { text, filename: file.name, title: title.trim() || undefined });
    setBusy(false);
    if (!r.ok) return setMsg(String(r.data.error ?? "Import failed"));
    // What the reader guessed or left out is shown in the editor. Fetched now, it is part of the editor.
    await import("@/components/builder/dialogs").then((m) => m.rememberImportNotes(r.data)).catch(() => {});
    router.push(`/boards/${r.data.id}/edit`);
  }

  return (
    <>
      <button className="btn-primary" onClick={() => (setPasting(false), setMsg(null), setOpen(true))}>＋ New board</button>
      {open && (
        <Dialog label="New board" onClose={() => setOpen(false)} locked={busy} keepOnOutsideClick={pasting || !!title.trim()} className="max-w-lg">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy && !pasting) void create(TEMPLATES[0].id);
            }}
          >
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="text-xl font-bold">New board</h2>
              <button type="button" className="btn-ghost min-h-11 !px-3 !py-1 text-sm" disabled={busy} onClick={() => setOpen(false)}>Close</button>
            </div>
            <input className="input mb-3" data-main="" aria-label="Board title" placeholder="Board title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} enterKeyHint="go" />
            <div className={pasting ? "hidden" : "grid gap-2"}>
              <button type="button" disabled={busy} onClick={() => setPasting(true)} className="rounded-xl border border-gold/60 bg-panel-2 p-3 text-left hover:border-gold">
                <div className="font-semibold">📋 Paste your questions</div>
                <div className="text-sm text-white/60">From a spreadsheet, a document or an AI chat. All rounds and the final at once.</div>
              </button>
              {TEMPLATES.map((t) => (
                <button type="button" key={t.id} disabled={busy} onClick={() => create(t.id)} className="rounded-xl border border-line bg-panel-2 p-3 text-left hover:border-gold">
                  <div className="font-semibold">{t.name}</div>
                  <div className="text-sm text-white/60">{t.description}</div>
                </button>
              ))}
              <button type="button" disabled={busy} onClick={() => fileRef.current?.click()} className="rounded-xl border border-dashed border-line p-3 text-left hover:border-gold">
                <div className="font-semibold">📥 Import from file</div>
                <div className="text-sm text-white/60">A board exported as JSON, or a table as CSV, TSV or text (round, category, value, clue, answer).</div>
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".json,.csv,.tsv,.txt,application/json,text/csv,text/tab-separated-values,text/plain"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void importFile(f);
                  e.target.value = "";
                }}
              />
            </div>
            {msg && <div role="alert" className="mt-3 rounded-lg bg-red-600/20 p-2 text-sm text-red-300">{msg}</div>}
          </form>
          {pasting && (
            <>
              <PasteBoardBox title={title} autoFocus />
              <button type="button" className="mt-2 min-h-11 text-sm text-white/70 underline underline-offset-2 hover:text-white" onClick={() => setPasting(false)}>Back to templates</button>
            </>
          )}
        </Dialog>
      )}
    </>
  );
}

/** "Draft with AI": only shown when the server has an Anthropic API key configured. */
export function AiDraftButton() {
  const router = useRouter();
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [form, setForm] = useState({ topic: "", audience: "", difficulty: "medium", rounds: 2, categories: 6, cluesPerCategory: 5, final: true });

  useEffect(() => {
    let live = true;
    void call("/api/boards/generate", "GET").then((r) => live && setEnabled(r.ok && r.data.enabled === true));
    return () => {
      live = false;
    };
  }, []);
  if (!enabled) return null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const r = await call("/api/boards/generate", "POST", { ...form, audience: form.audience.trim() || undefined });
    setBusy(false);
    if (!r.ok) return setMsg(String(r.data.error ?? "Couldn't create a draft"));
    router.push(`/boards/${r.data.id}/edit`);
  }
  const num = (key: "rounds" | "categories" | "cluesPerCategory", label: string, options: number[]) => (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-white/60">{label}</span>
      <select className="input" value={form[key]} onChange={(e) => setForm({ ...form, [key]: Number(e.target.value) })}>
        {options.map((o) => (
          <option key={o} value={o}>{o}</option>
        ))}
      </select>
    </label>
  );

  return (
    <>
      <button className="btn-ghost" onClick={() => setOpen(true)}>✨ Draft with AI</button>
      {open && (
        <Dialog label="Draft a board with AI" onClose={() => setOpen(false)} locked={busy} keepOnOutsideClick={!!(form.topic.trim() || form.audience.trim())} className="max-w-lg">
          <form className="flex flex-col gap-3" onSubmit={submit}>
            <h2 className="text-xl font-bold">✨ Draft a board with AI</h2>
            <p className="text-sm text-white/60">Describe a topic and get a full board of categories, clues and answers to edit. AI can get facts wrong, so check each clue before game night.</p>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-white/60">Topic</span>
              <textarea className="input min-h-20" required minLength={2} maxLength={300} data-main="" placeholder="e.g. 90s movies, our company history, Colorado geography" value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-white/60">Who is playing? (optional)</span>
              <input className="input" maxLength={200} placeholder="e.g. coworkers, family with kids 10+, trivia regulars" value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })} />
            </label>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-white/60">Difficulty</span>
                <select className="input" value={form.difficulty} onChange={(e) => setForm({ ...form, difficulty: e.target.value })}>
                  <option value="easy">Easy</option>
                  <option value="medium">Medium</option>
                  <option value="hard">Hard</option>
                </select>
              </label>
              {num("rounds", "Rounds", [1, 2])}
              {num("categories", "Categories", [3, 4, 5, 6])}
              {num("cluesPerCategory", "Clues each", [3, 4, 5])}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="h-4 w-4" checked={form.final} onChange={(e) => setForm({ ...form, final: e.target.checked })} />
              Include Final Jeopardy
            </label>
            {msg && <div className="rounded-lg bg-red-600/20 p-2 text-sm text-red-300">{msg}</div>}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-ghost" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
              <button className="btn-primary" disabled={busy || form.topic.trim().length < 2}>{busy ? "Writing clues… (up to a minute)" : "Create draft"}</button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}

export function CopyButton({ text, label = "Copy link" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn-ghost !px-3 !py-1.5 text-sm"
      onClick={() => navigator.clipboard?.writeText(text).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })}
    >
      {copied ? "Copied!" : label}
    </button>
  );
}

/** Copy someone else's board into your own account and open the copy in the editor. */
export function CopyToMineButton({ boardId, className = "btn-ghost !px-3 !py-1.5 text-sm" }: { boardId: string; className?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          const r = await call(`/api/boards/${boardId}/duplicate`, "POST");
          setBusy(false);
          if (!r.ok || typeof r.data.id !== "string") return setError(errorText(r.data.error));
          router.push(`/boards/${r.data.id}/edit`);
        }}
      >
        {busy ? "Copying…" : "Copy to mine"}
      </button>
      <ErrorLine text={error} />
    </>
  );
}
