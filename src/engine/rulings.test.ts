import { describe, expect, it } from "vitest";
import { makeRound, type BoardContent } from "@/shared/board";
import { GameHistory, historyItems, historyLines } from "./history";
import { replay } from "./reducer";
import { DEFAULT_SETTINGS, type GameAction, type RulingFix, type Settings } from "./types";

/** Three players on a two-by-two board, with the steps by the host unless said otherwise. */
function game(settings: Partial<Settings> = {}, dailyDoubles: string[] = []) {
  const round = makeRound("single", 2, [100, 200]);
  round.categories.forEach((c, ci) => ((c.name = ["Rivers", "Pigs"][ci]), c.clues.forEach((q, qi) => ((q.text = `clue ${ci} ${qi}`), (q.answer = `answer ${ci}-${qi}`)))));
  const board: BoardContent = { rounds: [round], final: { category: "F", text: "final clue", answer: "final answer" } };
  const g = new GameHistory({ board, settings: { ...DEFAULT_SETTINGS, ...settings } });
  let t = 10_000;
  const host = (action: GameAction, at = (t += 10)) => {
    const r = g.dispatch(action, "host:u", at);
    if (!r.ok) throw new Error(`refused: ${action.type}`);
    return r.entry!.seq;
  };
  for (const [id, name] of [["a", "Ann"], ["b", "Bob"], ["c", "Cy"]]) g.dispatch({ type: "player/join", playerId: id, name, signature: null }, `player:${id}`, (t += 10));
  const clue = (cat: number, row: number) => round.categories[cat].clues[row].id;
  host({ type: "game/start", dailyDoubles: { 0: dailyDoubles.map((x) => clue(Number(x[0]), Number(x[1]))) } });
  const buzz = (id: string) => g.dispatch({ type: "player/buzz", playerId: id }, `player:${id}`, (t += 10));
  const fix = (seq: number, to: RulingFix) => {
    const r = historyLines(g.log, g.state).find((l) => l.entry.seq === seq)?.ruling;
    return !!r && g.dispatch({ type: "ruling/fix", seq, to, contestantId: r.contestantId, clueId: r.clueId, kind: r.kind, amount: r.amount }, "host:u", (t += 10)).ok;
  };
  const label = (seq: number) => historyLines(g.log, g.state).find((l) => l.entry.seq === seq)!.label;
  /** Whatever is done must come out the same from the log alone. */
  const same = () => expect(replay(g.setup, g.log)).toMatchObject({ scores: g.state.scores, scoreEvents: g.state.scoreEvents });
  return { g, host, buzz, clue, fix, label, same, now: () => t };
}

/** Ann is ruled wrong on Rivers $100 and Bob steals it. */
function stolen() {
  const x = game();
  x.host({ type: "clue/open", clueId: x.clue(0, 0) });
  x.host({ type: "buzzers/unlock" });
  x.buzz("a");
  const wrong = x.host({ type: "clue/judge", correct: false, playerId: "a" });
  x.buzz("b");
  const right = x.host({ type: "clue/judge", correct: true, playerId: "b" });
  x.host({ type: "clue/close" });
  return { ...x, wrong, right };
}

describe("undoing an old ruling", () => {
  it("leaves the next player's points with the next player", () => {
    const { g, wrong } = stolen();
    expect(g.state.scores).toMatchObject({ a: -100, b: 100 });
    g.setUndone(wrong, true);
    expect(g.state.scores).toMatchObject({ a: 0, b: 100 });
  });
});

describe("changing an old ruling", () => {
  it("moves only that player's points, and can be changed again", () => {
    const { g, fix, wrong, same } = stolen();
    expect(fix(wrong, "right")).toBe(true);
    expect(g.state.scores).toMatchObject({ a: 100, b: 100 });
    expect(g.state.scoreEvents[0]).toMatchObject({ kind: "correct", delta: 100 });
    same();
    expect(fix(wrong, "none")).toBe(true);
    expect(g.state.scores).toMatchObject({ a: 0, b: 100 });
    expect(fix(wrong, "wrong")).toBe(true);
    expect(g.state.scores).toMatchObject({ a: -100, b: 100 });
    expect(fix(wrong, "wrong")).toBe(false); // already so
    same();
  });

  it("is a step like any other: undo takes it back, and undoing the ruling takes it along", () => {
    const { g, fix, wrong } = stolen();
    fix(wrong, "right");
    expect(g.undoLast()?.action.type).toBe("ruling/fix");
    expect(g.state.scores.a).toBe(-100);
    fix(wrong, "right");
    g.setUndone(wrong, true);
    expect(g.state.scores.a).toBe(0);
    // The clue was never opened after all: no points come from nowhere.
    g.setUndone(wrong, false);
    fix(wrong, "right");
    g.setUndone(g.log.find((e) => e.action.type === "clue/open")!.seq, true);
    expect(g.state.scores).toMatchObject({ a: 0, b: 0 });
  });

  it("gives a Daily Double its wager back both ways", () => {
    const { g, host, clue, fix, label, same } = game({}, ["00"]);
    host({ type: "clue/open", clueId: clue(0, 0) });
    host({ type: "dd/wager", amount: 150, contestantId: "a" });
    const seq = host({ type: "clue/judge", correct: false });
    expect(fix(seq, "right")).toBe(false); // the clue is still up: undo it there
    host({ type: "clue/close" });
    fix(seq, "none");
    expect(g.state.scores.a).toBe(0);
    fix(seq, "right");
    expect(g.state.scores.a).toBe(150);
    expect(g.state.scoreEvents[0].kind).toBe("dd-correct");
    expect(label(seq)).toBe("Rivers $100, Daily Double: Ann right, +$150");
    same();
  });

  it("pays an all-play answer that was ruled wrong, and charges nothing for the reverse", () => {
    const { g, host, clue, fix, same } = game();
    host({ type: "clue/open", clueId: clue(1, 1), allPlay: true });
    host({ type: "allPlay/close" });
    const ann = host({ type: "allPlay/judge", contestantId: "a", correct: false });
    const bob = host({ type: "allPlay/judge", contestantId: "b", correct: true });
    host({ type: "allPlay/judge", contestantId: "c", correct: true });
    const cy = host({ type: "allPlay/judge", contestantId: "c", correct: false });
    host({ type: "clue/close" });
    fix(ann, "right");
    fix(bob, "wrong");
    expect(g.state.scores).toMatchObject({ a: 200, b: 0, c: 0 });
    expect(fix(cy, "right")).toBe(false); // ruled on twice: only undo is offered
    same();
    g.setUndone(ann, true);
    expect(g.state.scores.a).toBe(0);
  });

  it("turns a Final wager round, ruling included", () => {
    const { g, host, fix, same } = game({ finalAnyWager: true });
    host({ type: "final/start" });
    host({ type: "final/hostWager", contestantId: "a", amount: 300 });
    host({ type: "final/startTimer" });
    host({ type: "final/close" });
    host({ type: "final/revealAll" });
    host({ type: "final/judge", contestantId: "a", correct: false });
    const seq = host({ type: "final/showWager", contestantId: "a" });
    host({ type: "game/end" });
    expect(fix(seq, "none")).toBe(false);
    expect(fix(seq, "right")).toBe(true);
    expect(g.state.scores.a).toBe(300);
    expect(g.state.final?.revealed.a.judged).toBe(true);
    same();
  });
});

describe("the history list", () => {
  it("says which clue, who and how much, also for a log that never wrote down who", () => {
    const { g, wrong, right, label } = stolen();
    expect(label(wrong)).toBe("Rivers $100: Ann wrong, −$100");
    expect(label(right)).toBe("Rivers $100: Bob right, +$100");
    const old = g.log.map((e) => (e.action.type === "clue/judge" ? { ...e, action: { type: "clue/judge" as const, correct: e.action.correct } } : e));
    const before = new GameHistory(g.setup, old);
    expect(before.state.scores).toEqual(g.state.scores);
    expect(historyLines(before.log, before.state).map((l) => l.label)).toContain("Rivers $100: Bob right, +$100");
    expect(historyItems(g.log, g.state).filter((h) => h.points).map((h) => h.label)).toEqual(["Rivers $100: Ann wrong, −$100", "Rivers $100: Bob right, +$100"]);
    expect(historyItems(g.log, g.state).find((h) => h.seq === wrong)?.ruling).toEqual({ now: "wrong", can: ["right", "none"] });
  });

  it("keeps the rulings of a long game when the other old steps are dropped", () => {
    const { g, host, wrong } = stolen();
    for (let i = 0; i < 400; i++) host({ type: "game/pause", paused: i % 2 === 0 });
    const items = historyItems(g.log, g.state);
    expect(items.some((h) => h.seq === wrong)).toBe(true);
    expect(items).toHaveLength(302);
  });
});

describe("undo last", () => {
  it("never throws out the people carried over from the last game", () => {
    const { g } = game();
    const lobby = new GameHistory(g.setup, [
      { seq: 1, at: 1, by: "system", action: { type: "team/create", teamId: "t", name: "Reds", color: "#ff0000" } },
      { seq: 2, at: 1, by: "system", action: { type: "player/join", playerId: "a", name: "Ann", signature: null } },
    ]);
    expect(lobby.undoLast()).toBeNull();
    lobby.dispatch({ type: "lobby/lock", locked: true }, "host:u");
    expect(lobby.undoLast()?.action.type).toBe("lobby/lock");
    expect(lobby.undoLast()).toBeNull();
    expect(Object.keys(lobby.state.players)).toEqual(["a"]);
  });

  it("takes back everything one press did, and nothing before it", () => {
    const { g, host, clue, now } = game();
    host({ type: "clue/open", clueId: clue(0, 0), allPlay: true });
    host({ type: "allPlay/close" });
    host({ type: "allPlay/judge", contestantId: "c", correct: true });
    const at = now() + 10;
    host({ type: "allPlay/judge", contestantId: "a", correct: true }, at);
    host({ type: "allPlay/judge", contestantId: "b", correct: true }, at);
    expect(g.lastSteps()).toHaveLength(2);
    g.undoLast();
    expect(g.state.scores).toMatchObject({ a: 0, b: 0, c: 100 });
  });
});
