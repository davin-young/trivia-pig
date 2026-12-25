import type { Prisma } from "@prisma/client";
import { beforeStart } from "@/engine/reducer";
import type { GameState } from "@/engine/types";
import { prisma } from "./db";
import { recordResults } from "./playerResults";
import { keepBuzzSummary } from "./buzzSummaryStore";
import { logEvent } from "./log";
import { BUZZ_SUMMARY_AFTER_MS } from "./liveConstants";
import { summarize } from "./liveTypes";
import type { LiveGame } from "./live";

// ------------------------------------------------------------- persistence

/** Saves one live game to the database, and its players' results when it ends (split out of live.ts). */
export class GameSaver {
  private saveTimer: NodeJS.Timeout | null = null;
  private saving: Promise<void> = Promise.resolve();
  dirty = false;
  saveFailures = 0;
  private disposed = false;

  constructor(private game: LiveGame) {}

  schedule(delayMs = 300) {
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.game.flush();
    }, delayMs);
  }

  /** True while the latest state has not reached the database. */
  get unsaved() {
    return this.dirty || this.saveFailures > 0;
  }

  flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.dirty) return this.saving;
    this.dirty = false;
    const s = this.game.state;
    const status = beforeStart(s) ? "LOBBY" : s.phase === "finished" ? "FINISHED" : "ACTIVE";
    const data = {
      actions: this.game.history.log as unknown as Prisma.InputJsonValue,
      state: summarize(s) as unknown as Prisma.InputJsonValue,
      status,
      finishedAt: s.phase === "finished" ? new Date(s.finishedAt ?? Date.now()) : null,
    } as const;
    this.saving = this.saving
      .then(() => prisma.game.update({ where: { id: this.game.id }, data }))
      .then(() => {
        if (this.saveFailures) console.log(`[game ${this.game.code}] save recovered after ${this.saveFailures} failed attempt(s)`);
        const wasFailing = this.saveFailures >= 2;
        this.saveFailures = 0;
        if (wasFailing) this.game.broadcastPresence();
        this.syncResults(s);
      })
      .catch((err) => {
        // Database hiccup: keep the game running from memory and keep retrying
        // (1s, 2s, 4s ... capped at 15s) until the write lands.
        this.saveFailures++;
        console.error("[game %s] save failed (attempt %d)", this.game.code, this.saveFailures, err instanceof Error ? err.message : err);
        logEvent("game.saveFailed", { game: this.game.code, attempt: this.saveFailures, error: err instanceof Error ? err.message : String(err) });
        this.dirty = true;
        // Tell the host once it is clearly not a blip, so they are not surprised later.
        if (this.saveFailures === 2) this.game.broadcastPresence();
        if (!this.disposed) this.game.scheduleSave(Math.min(15_000, 1000 * 2 ** Math.min(this.saveFailures - 1, 4)));
      });
    return this.saving;
  }

  /** The end (its time) whose buzzer summary has been asked for; an undone end asks again. */
  private summaryFor: number | null | undefined = undefined;

  /** null until the first save: a game loaded after a restart may have results to take back. */
  private resultsSaved: boolean | null = null;

  /**
   * Saved players get their result when the game ends, and lose it again if the end is
   * undone. A failure here never disturbs the game: it is logged and retried on the next save.
   */
  private syncResults(s: GameState) {
    const finished = s.phase === "finished";
    if (!finished && this.resultsSaved === false) return;
    if (finished && this.summaryFor !== s.finishedAt) {
      // A little after the end, so the last race's held log lines and the screens' own records are in.
      this.summaryFor = s.finishedAt;
      this.game.later("buzzSummary", BUZZ_SUMMARY_AFTER_MS, () => void keepBuzzSummary(this.game.id));
    }
    recordResults(this.game.id, this.game.title, s).then(
      () => (this.resultsSaved = finished),
      (err) => console.error("[game %s] could not save player results", this.game.code, err instanceof Error ? err.message : err),
    );
  }

  /** The game is being unloaded: no more saves are planned. */
  dispose() {
    this.disposed = true;
    if (this.saveTimer) clearTimeout(this.saveTimer);
  }
}
