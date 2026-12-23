import { describe, expect, it } from "vitest";
import { GameHistory } from "@/engine/history";
import { DEFAULT_SETTINGS, type GameAction } from "@/engine/types";
import { buildView, type GameView } from "@/engine/views";
import { makeRound } from "./board";
import { decodeInk, encodeInk } from "./inkWire";
import type { Drawing } from "./strokes";

const ink = (seed: number): Drawing => ({ v: 1, w: 600, h: 240, strokes: [{ c: "#ffffff", s: 8, p: [[seed, 1, 0.5], [seed + 5, 9, 0.5], [seed + 9, 3, 0.5]] }] });

function game() {
  const g = new GameHistory({ board: { rounds: [makeRound("single", 2, [100, 200])], final: { category: "F", text: "final clue", answer: "final answer" } }, settings: { ...DEFAULT_SETTINGS } });
  let t = 1_000;
  const act = (action: GameAction, by = "host:u") => expect(g.dispatch(action, by, (t += 10)).ok).toBe(true);
  act({ type: "player/join", playerId: "a", name: "Ann", signature: ink(1), avatar: ink(2) }, "player:a");
  act({ type: "player/join", playerId: "b", name: "Bob", signature: ink(3) }, "player:b");
  act({ type: "player/join", playerId: "c", name: "Cy", signature: null }, "player:c");
  // A fixed clock: two views of the same state are then equal.
  const view = (audience: "host" | "display" | "player", playerId?: string) => buildView(g.state, { audience, code: "X", title: "", playerId, log: g.log, now: 5_000 });
  return { g, act, view };
}

/** One screen: what the server sends it, through JSON as on a real connection, and what it shows. */
function screen() {
  let had: ReadonlySet<number> = new Set();
  let kept: ReadonlyMap<number, Drawing> = new Map();
  return {
    /** The last message as it went over the connection. */
    json: "",
    missing: false,
    reset() {
      had = new Set();
    },
    forget() {
      kept = new Map();
    },
    get(view: GameView): GameView {
      const sent = encodeInk(view, had);
      had = sent.has;
      this.json = JSON.stringify(sent.view);
      const got = decodeInk(JSON.parse(this.json) as GameView, kept);
      kept = got.keep;
      this.missing = got.missing;
      return got.view;
    },
  };
}

describe("handwriting on the wire", () => {
  it("sends a drawing whole once, then only its number, and the screen shows the same thing", () => {
    const { act, view } = game();
    const tv = screen();
    const first = tv.get(view("display"));
    expect(first).toEqual(view("display"));
    expect(tv.json.match(/"strokes"/g)).toHaveLength(3);

    act({ type: "game/start", dailyDoubles: {} });
    const second = tv.get(view("display"));
    expect(second).toEqual(view("display"));
    expect(tv.json).not.toContain("strokes");
    expect(tv.missing).toBe(false);
    // The screen kept its copies: nothing that shows them has to draw them again.
    expect(second.players[0].signature).toBe(first.players[0].signature);
    expect(second.players[0].avatar).toBe(first.players[0].avatar);
    expect(second.players[1].signature).toBe(first.players[1].signature);
  });

  it("leaves the view it was given untouched, so one view serves many screens", () => {
    const { view } = game();
    const v = view("host");
    const before = JSON.stringify(v);
    const one = screen();
    const two = screen();
    one.get(v);
    one.get(v);
    expect(JSON.stringify(v)).toBe(before);
    // A screen that connects later still gets everything whole.
    expect(two.get(v)).toEqual(v);
    expect(two.missing).toBe(false);
  });

  it("sends a new or changed drawing whole, and the rest as numbers", () => {
    const { act, view } = game();
    const tv = screen();
    const first = tv.get(view("display"));
    act({ type: "player/signature", playerId: "b", signature: ink(40) }, "player:b");
    act({ type: "player/join", playerId: "d", name: "Di", signature: ink(50) }, "player:d");
    const next = tv.get(view("display"));
    expect(next).toEqual(view("display"));
    expect(tv.json.match(/"strokes"/g)).toHaveLength(2);
    expect(next.players.find((p) => p.id === "b")?.signature?.strokes[0].p[0][0]).toBe(40);
    expect(next.players.find((p) => p.id === "a")?.signature).toBe(first.players.find((p) => p.id === "a")?.signature);
    expect(tv.missing).toBe(false);
  });

  it("covers Final answers, for the host, the big screen and the player who wrote one", () => {
    const { act, view } = game();
    act({ type: "game/start", dailyDoubles: {} });
    act({ type: "final/start" });
    act({ type: "player/finalWager", playerId: "a", amount: 0 }, "player:a");
    act({ type: "final/showClue" });
    act({ type: "final/startTimer" });
    const host = screen();
    const tv = screen();
    const phone = screen();
    for (const s of [host, tv]) s.get(view(s === host ? "host" : "display"));
    phone.get(view("player", "a"));

    act({ type: "player/finalAnswer", playerId: "a", drawing: ink(70) }, "player:a");
    expect(host.get(view("host")).final?.answers.a?.strokes[0].p[0][0]).toBe(70);
    expect(phone.get(view("player", "a")).me?.finalAnswer?.strokes[0].p[0][0]).toBe(70);
    expect(tv.get(view("display")).final?.answers).toEqual({});

    act({ type: "final/close" });
    act({ type: "final/reveal", contestantId: "a" });
    const shown = tv.get(view("display"));
    expect(shown).toEqual(view("display"));
    expect(shown.final?.answers.a?.strokes[0].p[0][0]).toBe(70);
    // The player's own answer is in their view twice: whole once, a number the second time.
    const mine = phone.get(view("player", "a"));
    expect(mine).toEqual(view("player", "a"));
    expect(mine.me?.finalAnswer).toBe(mine.final?.answers.a);
    for (const s of [host, tv, phone]) expect(s.missing).toBe(false);
  });

  it("sends a drawing whole again when the state before it did not have it", () => {
    const { act, view } = game();
    const tv = screen();
    tv.get(view("display"));
    // Hidden by the host: the big screen no longer gets it, and drops its copy.
    act({ type: "player/hideSignature", playerId: "a", hidden: true });
    expect(tv.get(view("display")).players[0].signature).toBeNull();
    act({ type: "player/hideSignature", playerId: "a", hidden: false });
    const back = tv.get(view("display"));
    expect(back).toEqual(view("display"));
    expect(tv.missing).toBe(false);
  });

  it("tells a screen that lost its place, which then gets everything whole again", () => {
    const { view } = game();
    const tv = screen();
    tv.get(view("display"));
    tv.forget();
    const broken = tv.get(view("display"));
    expect(tv.missing).toBe(true);
    expect(broken.players[0].signature).toBeNull();
    // What the server does when the screen asks again.
    tv.reset();
    expect(tv.get(view("display"))).toEqual(view("display"));
    expect(tv.missing).toBe(false);
  });

  it("takes a whole drawing over a kept one with the same number (the numbers start again when the server restarts)", () => {
    const kept = new Map<number, Drawing>([[1, ink(1)]]);
    const sent = { players: [{ id: "a", signature: { ...ink(99), i: 1 }, avatar: null }] } as unknown as GameView;
    const got = decodeInk(sent, kept);
    expect(got.view.players[0].signature?.strokes[0].p[0][0]).toBe(99);
    expect(got.view.players[0].signature).not.toHaveProperty("i");
  });

  it("passes a view with whole drawings and no numbers straight through", () => {
    const { view } = game();
    const v = JSON.parse(JSON.stringify(view("display"))) as GameView;
    const got = decodeInk(v, new Map());
    expect(got.view).toEqual(v);
    expect(got.missing).toBe(false);
  });

  it("relies on the game keeping one object for each drawing, through new steps and undo", () => {
    const { g, act } = game();
    const before = g.state.players.a.signature;
    act({ type: "game/start", dailyDoubles: {} });
    act({ type: "score/adjust", contestantId: "a", delta: 100 });
    g.undoLast();
    expect(g.state.players.a.signature).toBe(before);
  });
});
