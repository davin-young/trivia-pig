import { contestants, formatScore } from "@/components/game";
import type { GameView } from "@/engine/views";

/** Who is in front, in words that suit a person and a team: "Winner: Reds, $1,400", "Tied at $400: Ann and Bob". */
export function leaderLine(view: GameView, over: boolean): string {
  const list = contestants(view);
  if (!list.length) return "";
  const top = Math.max(...list.map((x) => view.scores[x.id] ?? 0));
  const names = list.filter((x) => (view.scores[x.id] ?? 0) === top).map((x) => x.name);
  if (names.length === 1) return `${over ? "Winner" : "In front"}: ${names[0]}, ${formatScore(top)}`;
  return `Tied at ${formatScore(top)}: ${names.length > 3 ? `${names.length} ${view.settings.mode === "team" ? "teams" : "players"}` : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`}`;
}

/** "played tonight" or "played Dec 12": a board this room may know the answers to. */
export function playedWhen(at: string, now = Date.now()): string {
  const d = new Date(at);
  if (now - d.getTime() < 12 * 3600_000) return "played tonight";
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return `played ${d.toLocaleDateString([], { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) })}`;
}
