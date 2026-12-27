import { gameNow } from "@/shared/clock";
import { nanoid } from "nanoid";
import { activePlayers } from "@/engine/reducer";
import { BOT_ID_PREFIX, BOT_NAMES } from "@/shared/lists";
import type { LiveGame } from "./live";

const BOT_GUESSES = ["What is... 42?", "Who is Beep Boop?", "What is electricity?", "I was told there would be no math", "What is a toaster?", "Who is my creator?"];

// ------------------------------------------------------------------- bots

/** The practice bots of one live game (split out of live.ts). */
export class Bots {
  constructor(private game: LiveGame) {}

  /** Things each bot has already decided to do, so a state change never double-books them. */
  private botPlans = new Set<string>();

  private bots() {
    return activePlayers(this.game.state).filter((p) => p.bot);
  }

  add(count: number, by: string): number {
    let added = 0;
    const taken = new Set(activePlayers(this.game.state).map((p) => p.name));
    for (let i = 0; i < count; i++) {
      const name = BOT_NAMES.find((n) => !taken.has(n)) ?? `Bot ${nanoid(3)}`;
      taken.add(name);
      const playerId = `${BOT_ID_PREFIX}${nanoid(8)}`;
      if (this.game.dispatch({ type: "player/join", playerId, name, signature: null, bot: true }, by).ok) added++;
    }
    return added;
  }

  remove(by: string): number {
    let n = 0;
    for (const b of this.bots()) if (this.game.dispatch({ type: "player/kick", playerId: b.id }, by).ok) n++;
    return n;
  }

  /** Practice bots: buzz with human-ish delays, write all-play and Final answers, place wagers. */
  drive() {
    const s = this.game.state;
    const bots = this.bots();
    if (!bots.length || s.paused) return;
    const plan = (key: string, minMs: number, maxMs: number, fn: () => void) => {
      if (this.botPlans.has(key)) return;
      this.botPlans.add(key);
      if (this.botPlans.size > 5000) this.botPlans.clear();
      this.game.later(`bot:${key}`, minMs + Math.random() * (maxMs - minMs), fn);
    };
    const c = s.clue;
    if (c && !c.dailyDouble && !c.allPlay && c.stage === "open") {
      for (const b of bots) {
        // Each bot decides once per opening of the buzzers; about 2 in 3 go for it.
        plan(`buzz:${c.id}:${c.attempted.length}:${b.id}`, 450, 3200, () => {
          const cur = this.game.state.clue;
          if (cur?.id === c.id && cur.stage === "open" && Math.random() < 0.67) void this.game.buzz(b.id);
        });
      }
    }
    if (c?.allPlay?.stage === "writing") {
      for (const b of bots) {
        plan(`allplay:${c.id}:${b.id}`, 2000, Math.max(2500, Math.min(9000, c.allPlay.endsAt - gameNow() - 500)), () => {
          this.game.dispatch({ type: "player/allPlayAnswer", playerId: b.id, drawing: null, typed: BOT_GUESSES[Math.floor(Math.random() * BOT_GUESSES.length)] }, `player:${b.id}`);
        });
      }
    }
    const f = s.final;
    if (f && ["category", "clue", "writing"].includes(f.stage)) {
      for (const b of bots) {
        const cid = s.settings.mode === "team" ? b.teamId : b.id;
        if (!cid || !f.eligible.includes(cid)) continue;
        if (f.wagers[cid] === undefined && s.settings.mode !== "team") {
          plan(`wager:${b.id}`, 1500, 5000, () => {
            const max = Math.max(0, this.game.state.scores[cid] ?? 0);
            this.game.dispatch({ type: "player/finalWager", playerId: b.id, amount: Math.round((Math.random() * max) / 50) * 50 }, `player:${b.id}`);
          });
        }
        if (f.stage === "writing" && s.settings.mode !== "team") {
          plan(`final:${b.id}`, 3000, 9000, () => {
            this.game.dispatch({ type: "player/finalAnswer", playerId: b.id, drawing: null, typed: BOT_GUESSES[Math.floor(Math.random() * BOT_GUESSES.length)] }, `player:${b.id}`);
          });
        }
      }
    }
  }
}
