import Link from "next/link";

/** "This board has 3 problems: …" before a game, with a way to the editor. Never blocks anything. */
export function BoardCheckNotice({ problems, boardId, note, className = "" }: { problems: string[]; boardId?: string | null; note?: string; className?: string }) {
  if (!problems.length) return null;
  const shown = problems.slice(0, 3);
  const more = problems.length - shown.length;
  return (
    <div className={`rounded-xl border border-amber-400/50 bg-amber-500/10 p-3 text-sm ${className}`} role="status">
      <div className="font-semibold text-amber-200">
        ⚠ This board has {problems.length} problem{problems.length > 1 ? "s" : ""}:
      </div>
      <ul className="mt-1 list-disc pl-5 text-white/80">
        {shown.map((p, i) => (
          <li key={i}>{p}</li>
        ))}
        {more > 0 && <li className="list-none text-white/50">…and {more} more.</li>}
      </ul>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        {boardId && (
          <Link href={`/boards/${boardId}/edit`} className="font-semibold text-gold underline">
            Fix in the editor
          </Link>
        )}
        {note && <span className="text-xs text-white/50">{note}</span>}
      </div>
    </div>
  );
}
