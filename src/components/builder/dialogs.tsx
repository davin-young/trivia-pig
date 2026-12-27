"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { BoardContent, Category } from "@/shared/board";

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 grid grid-cols-[minmax(0,1fr)] place-items-center bg-black/60 p-4 max-sm:p-2" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-label={title}
        className={`card flex max-h-[90dvh] w-full flex-col ${wide ? "max-w-3xl" : "max-w-lg"}`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-lg font-bold">{title}</h2>
          <button className="btn-ghost !px-3 !py-1 pointer-coarse:min-h-11" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

// --------------------------------------------------------------- details

export interface BoardMeta {
  title: string;
  description: string;
  tags: string[];
  folder: string;
}

export function DetailsDialog({ meta, onSave, onClose }: { meta: BoardMeta; onSave: (m: BoardMeta) => void; onClose: () => void }) {
  const [m, setM] = useState(meta);
  const [tags, setTags] = useState(meta.tags.join(", "));
  return (
    <Modal title="Board details" onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({ ...m, title: m.title.trim() || "Untitled board", tags: tags.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 20) });
          onClose();
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          Title
          <input className="input" value={m.title} maxLength={120} onChange={(e) => setM({ ...m, title: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Description
          <textarea className="input min-h-20" value={m.description} maxLength={1000} onChange={(e) => setM({ ...m, description: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Tags (comma separated)
          <input className="input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="history, kids, holiday" />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Folder
          <input className="input" value={m.folder} maxLength={80} onChange={(e) => setM({ ...m, folder: e.target.value })} placeholder="e.g. Office parties" />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary">Save</button>
        </div>
      </form>
    </Modal>
  );
}

// ----------------------------------------------------------------- share

export function ShareDialog({
  boardId,
  initial,
  onClose,
}: {
  boardId: string;
  initial: { token: string | null; mode: "VIEW" | "COPY"; listed?: boolean };
  onClose: () => void;
}) {
  const [listed, setListed] = useState(!!initial.token && !!initial.listed);
  const [mode, setMode] = useState<"VIEW" | "COPY" | "OFF">(initial.token ? initial.mode : "OFF");
  const [url, setUrl] = useState<string | null>(initial.token ? `${typeof window !== "undefined" ? window.location.origin : ""}/share/${initial.token}` : null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function apply(next: "VIEW" | "COPY" | "OFF", list?: boolean) {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/boards/${boardId}/share`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: next, listed: list }) });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setError(data.error ?? "Couldn't update sharing");
    setMode(next);
    setUrl(data.url ?? null);
    setListed(!!data.listed);
  }

  const options: { id: "OFF" | "VIEW" | "COPY"; label: string; hint: string }[] = [
    { id: "OFF", label: "Not shared", hint: "Only you (and co-hosts) can see this board." },
    { id: "VIEW", label: "View-only link", hint: "Anyone with the link can browse the clues and answers." },
    { id: "COPY", label: "View + make a copy", hint: "Signed-in hosts can copy it into their own boards." },
  ];
  return (
    <Modal title="Share board" onClose={onClose}>
      <div className="flex flex-col gap-2">
        {options.map((o) => (
          <button key={o.id} disabled={busy} onClick={() => apply(o.id)} className={`rounded-xl border p-3 text-left ${mode === o.id ? "border-gold bg-gold/10" : "border-line hover:bg-white/5"}`}>
            <div className="font-semibold">{o.label}</div>
            <div className="text-sm text-white/60">{o.hint}</div>
          </button>
        ))}
        {url && mode !== "OFF" && (
          <div className="mt-2 flex gap-2">
            <input className="input text-sm" readOnly value={url} onFocus={(e) => e.target.select()} />
            <button
              className="btn-primary"
              onClick={() => {
                void navigator.clipboard?.writeText(url).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                });
              }}
            >
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        )}
        {mode === "COPY" && (
          <label className="mt-1 flex cursor-pointer items-start gap-3 rounded-xl border border-line p-3">
            <input type="checkbox" className="mt-1 h-4 w-4" checked={listed} disabled={busy} onChange={(e) => apply("COPY", e.target.checked)} />
            <span>
              <span className="font-semibold">List in the public gallery</span>
              <span className="block text-sm text-white/60">
                Anyone can find this board at <a className="underline" href="/gallery" target="_blank" rel="noreferrer">/gallery</a>, with its title, description, tags and your name.
              </span>
            </span>
          </label>
        )}
        <p className="text-xs text-white/40">Sharing a board shows its answers. Don&apos;t share a board you&apos;re about to play with the same people.</p>
        {error && <p className="text-sm text-red-300">{error}</p>}
      </div>
    </Modal>
  );
}

// --------------------------------------------------------------- versions

interface VersionRow {
  id: string;
  title: string;
  label: string;
  createdAt: string;
}

export function VersionsDialog({ boardId, onClose, beforeRestore }: { boardId: string; onClose: () => void; beforeRestore: () => Promise<void> }) {
  const [versions, setVersions] = useState<VersionRow[] | null>(null);
  const [viewing, setViewing] = useState<{ id: string; title: string; content: BoardContent } | null>(null);
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    const res = await fetch(`/api/boards/${boardId}/versions`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return setError(data.error ?? "Couldn't load versions");
    setVersions(data.versions);
  }
  const loaded = useRef(false);
  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    void load();
  });

  async function view(id: string) {
    const res = await fetch(`/api/boards/${boardId}/versions/${id}`);
    const data = await res.json().catch(() => ({}));
    if (res.ok) setViewing({ id, title: data.title, content: data.content });
  }

  async function restore(id: string) {
    if (!confirm("Restore this version? Your current board is saved as a version first, so you can undo this.")) return;
    setBusy(true);
    await beforeRestore();
    const res = await fetch(`/api/boards/${boardId}/versions/${id}`, { method: "POST" });
    setBusy(false);
    if (!res.ok) return setError("Restore failed");
    window.location.reload();
  }

  return (
    <Modal title="Version history" onClose={onClose} wide>
      <form
        className="mb-3 flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          await beforeRestore();
          await fetch(`/api/boards/${boardId}/versions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label }) });
          setBusy(false);
          setLabel("");
          void load();
        }}
      >
        <input className="input" placeholder="Label (optional), e.g. Before party edits" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} />
        <button className="btn-primary shrink-0" disabled={busy}>
          Save version now
        </button>
      </form>
      <p className="mb-2 text-xs text-white/40">Versions are also saved automatically while you edit (at most every 10 minutes).</p>
      {error && <p className="text-sm text-red-300">{error}</p>}
      {!versions && <p className="text-white/50">Loading…</p>}
      {versions?.length === 0 && <p className="text-white/50">No versions yet.</p>}
      <div className="flex flex-col gap-1">
        {versions?.map((v) => (
          <div key={v.id} className={`rounded-lg border px-3 py-2 ${viewing?.id === v.id ? "border-gold" : "border-line"}`}>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-semibold">{new Date(v.createdAt).toLocaleString()}</span>
              {v.label && <span className="rounded bg-white/10 px-2 text-xs">{v.label}</span>}
              <span className="min-w-0 flex-1 truncate text-white/50">{v.title}</span>
              <button className="rounded border border-line px-2 py-1 text-xs hover:bg-white/10" onClick={() => (viewing?.id === v.id ? setViewing(null) : view(v.id))}>
                {viewing?.id === v.id ? "Hide" : "View"}
              </button>
              <button className="rounded border border-gold/50 px-2 py-1 text-xs text-gold hover:bg-gold/10" disabled={busy} onClick={() => restore(v.id)}>
                Restore
              </button>
            </div>
            {viewing?.id === v.id && <VersionSummary content={viewing.content} />}
          </div>
        ))}
      </div>
    </Modal>
  );
}

function VersionSummary({ content }: { content: BoardContent }) {
  return (
    <div className="mt-2 flex flex-col gap-2 text-xs text-white/70">
      {content.rounds.map((r) => (
        <div key={r.id}>
          <div className="font-semibold text-white">{r.name}</div>
          <ul className="ml-4 list-disc">
            {r.categories.map((c) => (
              <li key={c.id}>
                {c.name || "(untitled)"}: {c.clues.filter((q) => q.text.trim()).length}/{c.clues.length} clues
              </li>
            ))}
          </ul>
        </div>
      ))}
      {content.final && (
        <div>
          <span className="font-semibold text-white">Final:</span> {content.final.category} — {content.final.text}
        </div>
      )}
    </div>
  );
}

// ----------------------------------------------------------------- import

interface ImportNotes {
  id: string;
  guessed: string[];
  skipped: string[];
  skippedCount: number;
}
const IMPORT_NOTES_KEY = "tp:import-notes";

/** After an import: hand what was guessed or left out to the editor page that opens next. */
export function rememberImportNotes(data: Partial<ImportNotes>) {
  if (!data.id || (!data.guessed?.length && !data.skipped?.length)) return;
  try {
    sessionStorage.setItem(IMPORT_NOTES_KEY, JSON.stringify(data));
  } catch {}
}

/** "This is how your file was read", once, on the first look at an imported board. */
export function ImportNotice({ boardId }: { boardId: string }) {
  const [notes, setNotes] = useState<ImportNotes | null>(null);
  useEffect(() => {
    try {
      const n = JSON.parse(sessionStorage.getItem(IMPORT_NOTES_KEY) ?? "null") as ImportNotes | null;
      if (n?.id === boardId) setNotes(n);
    } catch {}
  }, [boardId]);
  if (!notes) return null;
  return (
    <div className="flex flex-wrap items-start gap-2 rounded-xl border border-amber-400/50 bg-amber-500/10 p-3 text-sm" role="status">
      <div className="min-w-0 flex-1 basis-72">
        <b>Check how your file was read.</b>
        <ul className="mt-1 list-disc pl-5 text-white/85">
          {notes.guessed.map((g) => (
            <li key={g}>{g}</li>
          ))}
          {notes.skippedCount > 0 && (
            <li>
              {notes.skippedCount} piece{notes.skippedCount === 1 ? "" : "s"} of text had no place on the board:
              <ul className="max-h-32 overflow-y-auto pl-3 text-white/70">
                {notes.skipped.map((s, i) => (
                  <li key={i} className="break-words">{s}</li>
                ))}
              </ul>
            </li>
          )}
        </ul>
      </div>
      <button
        className="btn-ghost !py-1.5 pointer-coarse:min-h-11"
        onClick={() => {
          sessionStorage.removeItem(IMPORT_NOTES_KEY);
          setNotes(null);
        }}
      >
        OK
      </button>
    </div>
  );
}

/** "Import CSV/JSON as a new board" button; navigates to the new board's editor. */
export function ImportBoardButton({ className, label = "Import CSV / JSON" }: { className?: string; label?: string }) {
  const router = useRouter();
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <button type="button" className={className ?? "btn-ghost"} disabled={busy} onClick={() => ref.current?.click()}>
        {busy ? "Importing…" : label}
      </button>
      <input
        ref={ref}
        type="file"
        accept=".csv,.tsv,.txt,.json,text/csv,application/json"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setBusy(true);
          const fd = new FormData();
          fd.append("file", file);
          const res = await fetch("/api/boards/import", { method: "POST", body: fd });
          const data = await res.json().catch(() => ({}));
          setBusy(false);
          if (!res.ok) return alert(data.error ?? "Import failed");
          rememberImportNotes(data);
          router.push(`/boards/${data.id}/edit`);
        }}
      />
    </>
  );
}

// ------------------------------------------------------- category from another board

type Source = { boardId: string; title: string; owner: string; mine: boolean; categories: { id: string; name: string; round: string; clues: number }[] };
type SourceClue = { id: string; text: string; answer: string; media?: { type: string; url: string } | null };

/**
 * Pick a category from any board you can see (yours, your team's, or as an admin anyone's),
 * choose which clues to bring, and get a copy with its pictures moved into your own uploads.
 */
export function ImportCategoryDialog({ rows, onApply, onClose }: { rows: number; onApply: (c: Category) => void; onClose: () => void }) {
  const [sources, setSources] = useState<Source[] | null>(null);
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<{ boardId: string; categoryId: string; name: string; clues: SourceClue[] } | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/categories")
      .then((r) => r.json())
      .then((d) => setSources(d.sources ?? []))
      .catch(() => setError("Could not load your boards"));
  }, []);

  async function open(boardId: string, categoryId: string) {
    setError(null);
    const d = await fetch(`/api/boards/${boardId}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const cat = (d?.content as BoardContent | undefined)?.rounds.flatMap((r) => r.categories).find((c) => c.id === categoryId);
    if (!cat) return setError("That board could not be opened");
    const clues = cat.clues.filter((c) => c.text || c.answer || c.media);
    setPick({ boardId, categoryId, name: cat.name, clues });
    setChosen(clues.slice(0, rows).map((c) => c.id));
  }

  function toggle(id: string) {
    setChosen((list) => (list.includes(id) ? list.filter((x) => x !== id) : list.length >= rows ? list : [...list, id]));
  }

  async function add() {
    if (!pick) return;
    setBusy(true);
    setError(null);
    const res = await fetch("/api/categories/copy", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ boardId: pick.boardId, categoryId: pick.categoryId, clueIds: chosen }),
    });
    const d = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setError(d.error ?? "Copy failed");
    onApply(d.category as Category);
  }

  const term = q.trim().toLowerCase();
  const shown = (sources ?? [])
    .map((s) => {
      const boardHit = !term || s.title.toLowerCase().includes(term) || s.owner.toLowerCase().includes(term);
      return { ...s, categories: boardHit ? s.categories : s.categories.filter((c) => c.name.toLowerCase().includes(term)) };
    })
    .filter((s) => s.categories.length);

  return (
    <Modal title={pick ? `Add “${pick.name || "untitled"}”` : "Add a category from another board"} onClose={onClose} wide>
      {error && <div className="mb-2 rounded bg-red-900/40 px-3 py-2 text-sm text-red-200">{error}</div>}
      {!pick ? (
        <div className="flex flex-col gap-3">
          <input className="input" autoFocus placeholder="Search boards, owners or categories" value={q} onChange={(e) => setQ(e.target.value)} />
          {!sources && !error && <div className="text-sm text-white/60">Loading…</div>}
          {sources && !shown.length && <div className="text-sm text-white/60">No categories match.</div>}
          {shown.map((s) => (
            <div key={s.boardId}>
              <div className="mb-1 text-sm font-semibold">
                {s.title} <span className="font-normal text-white/50">· {s.mine ? "yours" : s.owner}</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {s.categories.map((c) => (
                  <button key={c.id} className="btn-ghost !px-3 !py-1.5 text-sm" onClick={() => void open(s.boardId, c.id)} title={`${c.round} · ${c.clues} clues`}>
                    {c.name || "untitled"} <span className="text-white/40">({c.clues})</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-white/70">
            Pick up to {rows} clues. They fill the rows top to bottom in the order you tick them. Pictures are copied into your own uploads.
          </p>
          <div className="flex flex-col gap-1.5">
            {pick.clues.map((c) => {
              const n = chosen.indexOf(c.id);
              return (
                <label key={c.id} className={`flex cursor-pointer items-center gap-3 rounded-lg border p-2 text-sm ${n >= 0 ? "border-gold bg-gold/10" : "border-line"}`}>
                  <input type="checkbox" checked={n >= 0} onChange={() => toggle(c.id)} disabled={n < 0 && chosen.length >= rows} />
                  <span className="w-6 text-center font-bold text-gold">{n >= 0 ? n + 1 : ""}</span>
                  {c.media?.type === "image" && <img src={c.media.url} alt="" className="h-10 w-14 rounded object-cover" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{c.text || (c.media ? `(${c.media.type})` : "—")}</span>
                    <span className="block truncate text-white/50">{c.answer}</span>
                  </span>
                </label>
              );
            })}
          </div>
          <div className="flex justify-between gap-2">
            <button className="btn-ghost" onClick={() => setPick(null)}>← Back</button>
            <button className="btn-primary" disabled={busy || !chosen.length} onClick={() => void add()}>
              {busy ? "Copying…" : `Add category (${chosen.length} clue${chosen.length === 1 ? "" : "s"})`}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
