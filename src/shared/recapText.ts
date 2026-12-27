/** File name for a game's results picture. */
export function recapImageName(title: string): string {
  const safe = title.replace(/[^\p{L}\p{N}_ -]/gu, "").trim().replace(/\s+/g, "-").slice(0, 60);
  return `${safe || "trivia"}-results.png`;
}

/** The message sent along with a results link: who won what. */
export function winLine(standings: { name: string; score: number }[], title: string, site: string): string {
  const top = Math.max(...standings.map((s) => s.score));
  const winners = standings.filter((s) => s.score === top).map((s) => s.name);
  if (!winners.length) return `${title} on ${site}`;
  if (winners.length === 1) return `${winners[0]} won ${title} on ${site}.`;
  const who = winners.length <= 3 ? winners.join(" & ") : `${winners.length} players`;
  return `${who} tied in ${title} on ${site}.`;
}
