import { isPlayable, type BoardContent, type Media } from "./board";
import { normalizeAnswer } from "./answerMatch";

export interface BoardIssue {
  /** "error": there is nothing to play. "warn": worth a look before game night. "info": good to know. */
  level: "error" | "warn" | "info";
  message: string;
  /** Where to jump to in the editor. */
  at: { tab: number | "final"; c?: number; r?: number; field?: "name" | "clue" | "answer" };
}

const has = (s: string | null | undefined) => !!s && s.trim().length > 0;

/** Uploaded media on the board (`/media/<key>` URLs). Pasted outside links are not checked. */
export function uploadedMedia(content: BoardContent): string[] {
  const urls = new Set<string>();
  const add = (m: Media | null | undefined) => {
    if (m?.url.startsWith("/media/")) urls.add(m.url);
  };
  for (const round of content.rounds) {
    for (const cat of round.categories) {
      for (const q of cat.clues) {
        add(q.media);
        add(q.answerMedia);
      }
    }
  }
  add(content.final?.media);
  add(content.final?.answerMedia);
  return [...urls];
}

/** Pictures linked from other sites. Only a browser can tell whether they load. */
export function linkedImages(content: BoardContent): string[] {
  const all = content.rounds.flatMap((r) => r.categories.flatMap((c) => c.clues.flatMap((q) => [q.media, q.answerMedia])));
  return [...new Set([...all, content.final?.media, content.final?.answerMedia].flatMap((m) => (m?.type === "image" && !m.url.startsWith("/media/") ? [m.url] : [])))];
}

/**
 * Things that are not wrong but surprise a host during the game. Kept apart from `checkBoard`,
 * whose lines are shown as problems before a game.
 */
export function boardHints(content: BoardContent): BoardIssue[] {
  return content.rounds.flatMap((round, tab): BoardIssue[] => {
    const clues = round.categories.flatMap((c) => c.clues);
    if (!clues.some(isPlayable) || clues.some((q) => q.dailyDouble && isPlayable(q))) return [];
    return [{ level: "info", message: `${round.name || `Round ${tab + 1}`} has no Daily Double.`, at: { tab } }];
  });
}

const MEDIA_WORD: Record<Media["type"], string> = { image: "picture", audio: "sound clip", video: "video", youtube: "video" };

/**
 * Things worth fixing before game night, in board order. Blank cells are legal (they show
 * as empty on the board), so everything except "no clues at all" is a warning.
 * `missingMedia` lists uploaded media URLs the caller found to be gone, `deadLinks` pictures on
 * other sites that did not load.
 */
export function checkBoard(content: BoardContent, opts: { missingMedia?: ReadonlySet<string>; deadLinks?: ReadonlySet<string> } = {}): BoardIssue[] {
  const out: BoardIssue[] = [];
  const lost = (m: Media | null | undefined, what: string, at: BoardIssue["at"]) => {
    if (m && opts.missingMedia?.has(m.url)) out.push({ level: "warn", message: `${what} ${MEDIA_WORD[m.type]} is missing. Upload it again.`, at });
    if (m && opts.deadLinks?.has(m.url)) out.push({ level: "warn", message: `${what} ${MEDIA_WORD[m.type]} does not load. Its link may be a web page, or gone.`, at });
  };
  /** Normalized answer -> where it was first used. */
  const answers = new Map<string, string>();
  const dupe = (answer: string, where: string, at: BoardIssue["at"]) => {
    const key = normalizeAnswer(answer);
    if (!key) return;
    const first = answers.get(key);
    if (first) out.push({ level: "warn", message: `${where} has the same answer as ${first} ("${answer.trim()}").`, at });
    else answers.set(key, where);
  };
  let playable = 0;
  content.rounds.forEach((round, tab) => {
    const label = round.name || `Round ${tab + 1}`;
    const inRound = round.categories.reduce((n, c) => n + c.clues.filter(isPlayable).length, 0);
    playable += inRound;
    if (!inRound) {
      out.push({ level: "warn", message: `${label} has no clues yet.`, at: { tab } });
      return;
    }
    round.categories.forEach((cat, c) => {
      const name = has(cat.name) ? cat.name.trim() : `Category ${c + 1}`;
      const used = cat.clues.filter((q) => isPlayable(q) || has(q.answer)).length;
      if (!used) {
        if (has(cat.name)) out.push({ level: "warn", message: `${label}: "${name}" has no clues.`, at: { tab, c, r: 0, field: "clue" } });
        else out.push({ level: "warn", message: `${label}: column ${c + 1} is empty. Fill it in or delete it.`, at: { tab, c, field: "name" } });
        return;
      }
      if (!has(cat.name)) out.push({ level: "warn", message: `${label}: column ${c + 1} has clues but no category name.`, at: { tab, c, field: "name" } });
      // One line per short category, not one per blank cell.
      const blank = cat.clues.flatMap((q, r) => (!isPlayable(q) && !has(q.answer) ? [r] : []));
      if (blank.length) {
        const which = blank.map((r) => `$${round.values[r] ?? "?"}`).join(", ");
        out.push({ level: "warn", message: `${label}: ${name} has ${cat.clues.length - blank.length} of ${cat.clues.length} clues (blank: ${which}).`, at: { tab, c, r: blank[0], field: "clue" } });
      }
      cat.clues.forEach((q, r) => {
        const where = `${label}: ${name} for $${round.values[r] ?? "?"}`;
        if (!isPlayable(q) && has(q.answer)) out.push({ level: "warn", message: `${where} has an answer but no clue.`, at: { tab, c, r, field: "clue" } });
        else if (isPlayable(q) && !has(q.answer) && !q.answerMedia) out.push({ level: "warn", message: `${where} has no answer for the host.`, at: { tab, c, r, field: "answer" } });
        lost(q.media, `${where}: the`, { tab, c, r, field: "clue" });
        lost(q.answerMedia, `${where}: the answer`, { tab, c, r, field: "answer" });
        if (isPlayable(q)) dupe(q.answer, where, { tab, c, r, field: "answer" });
      });
    });
    const dd = round.categories.reduce((n, c) => n + c.clues.filter((q) => q.dailyDouble && !isPlayable(q)).length, 0);
    if (dd) out.push({ level: "warn", message: `${label}: ${dd} Daily Double${dd > 1 ? "s are" : " is"} on a blank cell and will never come up.`, at: { tab } });
  });
  const f = content.final;
  if (f) {
    const any = has(f.category) || has(f.text) || has(f.answer) || !!f.media;
    if (!any) out.push({ level: "warn", message: "The final round is empty. Fill it in or remove it.", at: { tab: "final" } });
    else {
      if (!has(f.text) && !f.media) out.push({ level: "warn", message: "The final round has no clue.", at: { tab: "final" } });
      if (!has(f.category)) out.push({ level: "warn", message: "The final round has no category (players see it while they wager).", at: { tab: "final" } });
      if (!has(f.answer) && !f.answerMedia) out.push({ level: "warn", message: "The final round has no answer for the host.", at: { tab: "final" } });
      lost(f.media, "The final round's", { tab: "final" });
      lost(f.answerMedia, "The final round's answer", { tab: "final" });
      dupe(f.answer, "The final round", { tab: "final" });
    }
  }
  if (!playable) out.unshift({ level: "error", message: "There are no clues on this board yet, so there is nothing to play.", at: { tab: content.rounds.length ? 0 : "final" } });
  return out;
}

/** Issue messages for stored board content, for "before you start" notices. Unreadable content gives none. */
export function boardProblems(content: unknown, opts: { missingMedia?: ReadonlySet<string> } = {}): string[] {
  try {
    return checkBoard(content as BoardContent, opts).map((i) => i.message);
  } catch {
    return [];
  }
}
