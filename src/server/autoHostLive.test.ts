import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeRound, type BoardContent } from "@/shared/board";
import { GameHistory } from "@/engine/history";
import { DEFAULT_SETTINGS } from "@/engine/types";
import { LiveGame, type GameManager } from "./live";

vi.mock("./db", () => ({ prisma: {} }));

function liveGame(settings = {}) {
  const r1 = makeRound("single", 2, [100, 200]);
  r1.categories.forEach((c, ci) => c.clues.forEach((q, qi) => ((q.text = `clue ${ci} ${qi}`), (q.answer = `ans ${ci}${qi}`))));
  const board: BoardContent = { rounds: [r1], final: null };
  const history = new GameHistory({ board, settings: { ...DEFAULT_SETTINGS, ...settings } });
  const game = new LiveGame("g1", "ABCDE", "owner", null, "Test", history, { scheduleEvict() {} } as unknown as GameManager);
  (game as unknown as { scheduleSave: () => void }).scheduleSave = () => {};
  return { game, board };
}

describe("auto-host on a live game", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("closes a revealed clue by itself, even after a settings change", () => {
    const { game, board } = liveGame({ autoHost: true, judging: "vote", startCountdownSec: 0 });
    game.dispatch({ type: "player/join", playerId: "a", name: "Ann", signature: null }, "player:a");
    game.dispatch({ type: "player/join", playerId: "b", name: "Bob", signature: null }, "player:b");
    game.dispatch({ type: "game/start", dailyDoubles: {} }, "host:u");
    game.dispatch({ type: "clue/open", clueId: board.rounds[0].categories[0].clues[0].id }, "host:u");
    game.dispatch({ type: "buzzers/unlock" }, "host:u");
    game.dispatch({ type: "player/buzz", playerId: "a" }, "player:a");
    expect(game.state.vote).toBeTruthy();
    (game as unknown as { onlinePlayers: () => Set<string> }).onlinePlayers = () => new Set(["a", "b"]);
    game.dispatch({ type: "player/vote", playerId: "b", correct: true }, "player:b");
    vi.advanceTimersByTime(1_000);
    expect(game.state.clue?.stage).toBe("revealed");
    game.dispatch({ type: "settings/update", settings: { judging: "host" } }, "host:u");
    vi.advanceTimersByTime(6_000);
    expect(game.state.phase).toBe("board");
  });
});
