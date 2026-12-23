/**
 * Read the detailed record of a game's buzzer races out of the event log, race by race.
 *
 *   npm run buzz:report -- V2PZW data/logs/events-2026-12-23.jsonl
 *   ./deploy/homelab/scripts/game-log.sh V2PZW timing | npm run -s buzz:report -- V2PZW
 *   npm run buzz:report -- V2PZW --clue c_ab12 logs/*.jsonl      one clue only
 *
 * What it prints, and the lines it reads, are described in src/server/buzzReport.ts and in
 * docs/BUZZER.md ("After a game: the detailed record").
 */
import { readFileSync } from "node:fs";
import { buzzReport } from "../src/server/buzzReport";

const args = process.argv.slice(2);
const only = args.includes("--clue") ? (args[args.indexOf("--clue") + 1] ?? null) : null;
const rest = args.filter((a, i) => a !== "--clue" && args[i - 1] !== "--clue");
const code = (rest[0] ?? "").toUpperCase();
if (!/^[A-Z0-9]{3,12}$/.test(code)) {
  console.error("usage: npm run buzz:report -- ROOM-CODE [--clue ID] [events.jsonl ...]   (reads stdin when no file is given)");
  process.exit(2);
}
const text = rest.length > 1 ? rest.slice(1).map((f) => readFileSync(f, "utf8")).join("\n") : readFileSync(0, "utf8");
process.stdout.write(buzzReport(text, code, only));
