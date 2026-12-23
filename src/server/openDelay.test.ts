import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeRound, type BoardContent } from "@/shared/board";
import { GameHistory } from "@/engine/history";
import { DEFAULT_SETTINGS } from "@/engine/types";
import { LiveGame, OPEN_DELAY_MAX_MS, OPEN_DELAY_MIN_MS, type GameManager } from "./live";

vi.mock("./db", () => ({ prisma: {} }));

function clueUp(settings = {}) {
  const r1 = makeRound("single", 2, [100, 200]);
  r1.categories.forEach((c, ci) => c.clues.forEach((q, qi) => ((q.text = `clue ${ci} ${qi}`), (q.answer = `ans ${ci}${qi}`))));
  const board: BoardContent = { rounds: [r1], final: null };
  const history = new GameHistory({ board, settings: { ...DEFAULT_SETTINGS, ...settings } });
  const game = new LiveGame("g1", "ABCDE", "owner", null, "Test", history, { scheduleEvict() {} } as unknown as GameManager);
  (game as unknown as { scheduleSave: () => void }).scheduleSave = () => {};
  game.dispatch({ type: "player/join", playerId: "a", name: "Ann", signature: null }, "player:a");
  game.dispatch({ type: "game/start", dailyDoubles: {} }, "host:u");
  game.dispatch({ type: "clue/open", clueId: board.rounds[0].categories[0].clues[0].id }, "host:u");
  return game;
}

describe("the random wait before buzzers open", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([
    [0, OPEN_DELAY_MIN_MS],
    [0.5, 650],
    [0.999999, OPEN_DELAY_MAX_MS],
  ])("random %d opens after about %d ms", async (random, ms) => {
    vi.spyOn(Math, "random").mockReturnValue(random);
    const game = clueUp();
    const opened = game.openBuzzers("host:u");
    vi.advanceTimersByTime(ms - 2);
    expect(game.state.clue?.stage).toBe("reading");
    vi.advanceTimersByTime(3);
    expect(game.state.clue?.stage).toBe("open");
    expect(await opened).toBe(true);
  });

  it("a second press does not restart the wait or open twice", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const game = clueUp();
    void game.openBuzzers("host:u");
    vi.advanceTimersByTime(200);
    void game.openBuzzers("host:u");
    vi.advanceTimersByTime(101);
    expect(game.state.clue?.stage).toBe("open");
    vi.advanceTimersByTime(2_000);
    expect(game.history.log.filter((e) => e.action.type === "buzzers/unlock")).toHaveLength(1);
  });

  it("does nothing if the clue was closed or the game paused during the wait", async () => {
    const closed = clueUp();
    const a = closed.openBuzzers("host:u");
    closed.dispatch({ type: "clue/close" }, "host:u");
    const paused = clueUp();
    const b = paused.openBuzzers("host:u");
    paused.dispatch({ type: "game/pause", paused: true }, "host:u");
    vi.advanceTimersByTime(OPEN_DELAY_MAX_MS + 1);
    expect(closed.state.phase).toBe("board");
    expect(paused.state.clue?.stage).toBe("reading");
    expect(await Promise.all([a, b])).toEqual([true, true]);
  });

  it("is turned down at once when there is no clue to open", async () => {
    const game = clueUp();
    game.dispatch({ type: "clue/close" }, "host:u");
    expect(await game.openBuzzers("host:u")).toBe(false);
  });
});
