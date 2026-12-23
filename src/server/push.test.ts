import { describe, expect, it, vi } from "vitest";
import { makeRound, type BoardContent } from "@/shared/board";
import { GameHistory } from "@/engine/history";
import { DEFAULT_SETTINGS, type GameAction, type Settings } from "@/engine/types";
import { alertsFor, BUZZER_ALERT_GAP_MS, isGone, isPushEndpoint, PushAlerts, type PushSubscriptionJson, type SendFn } from "./push";

vi.mock("./log", () => ({ logEvent: () => {} }));

function setup(settings: Partial<Settings> = {}) {
  const r1 = makeRound("single", 2, [100, 200]);
  r1.categories.forEach((c, ci) => c.clues.forEach((q, qi) => Object.assign(q, { text: `clue ${ci}-${qi}`, answer: "a" })));
  const board: BoardContent = { rounds: [r1], final: { category: "Final", text: "final clue", answer: "final answer" } };
  const g = new GameHistory({ board, settings: { ...DEFAULT_SETTINGS, ...settings } });
  let t = 1_000;
  const act = (action: GameAction, by = "host:u1") => g.dispatch(action, by, (t += 10));
  for (const [id, name] of [["a", "Ann"], ["b", "Bob"], ["c", "Cy"]]) act({ type: "player/join", playerId: id, name, signature: null }, `player:${id}`);
  act({ type: "player/join", playerId: "bot_1", name: "Beep", signature: null, bot: true });
  const clue = (cat: number, row: number) => r1.categories[cat].clues[row].id;
  return { g, act, clue };
}

const sub = (n: string): PushSubscriptionJson => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys: { p256dh: "p", auth: "a" } });

function alerts(code = "ABCDE") {
  const send = vi.fn<SendFn>(() => Promise.resolve());
  const push = new PushAlerts(code, send, () => true);
  for (const id of ["a", "b", "c"]) push.subscribe(id, sub(id));
  const sentTo = () => send.mock.calls.map(([s, payload]) => ({ to: s.endpoint.split("/").pop(), ...JSON.parse(payload) }));
  return { push, send, sentTo };
}

describe("alertsFor", () => {
  it("buzzers open: every human who may still buzz, not bots, not someone who already missed", () => {
    const { g, act, clue } = setup();
    act({ type: "game/start", dailyDoubles: {} });
    act({ type: "clue/open", clueId: clue(0, 1) });
    expect(alertsFor(g.state)).toEqual([]); // still reading
    act({ type: "buzzers/unlock" });
    expect(alertsFor(g.state).map((a) => a.playerId)).toEqual(["a", "b", "c"]);
    act({ type: "player/buzz", playerId: "a" }, "player:a");
    act({ type: "clue/judge", correct: false });
    const again = alertsFor(g.state);
    expect(again.map((a) => a.playerId)).toEqual(["b", "c"]);
    expect(again[0].body).toBe("Buzzers are open: get back in!");
  });

  it("Daily Double goes to the player in control only", () => {
    const { g, act, clue } = setup();
    act({ type: "game/start", dailyDoubles: { 0: [clue(1, 0)] } });
    act({ type: "control/set", contestantId: "b" });
    act({ type: "clue/open", clueId: clue(1, 0) });
    expect(alertsFor(g.state).map((a) => [a.playerId, a.kind])).toEqual([["b", "dailyDouble"]]);
    act({ type: "dd/wager", amount: 100 });
    expect(alertsFor(g.state)).toEqual([]);
  });

  it("Final: players who still owe a wager; then everyone gets their place when it ends", () => {
    const { g, act } = setup();
    act({ type: "game/start", dailyDoubles: {} });
    act({ type: "score/set", contestantId: "a", score: 500 });
    act({ type: "score/set", contestantId: "b", score: 300 });
    act({ type: "score/set", contestantId: "c", score: 100 });
    act({ type: "final/start" });
    act({ type: "player/finalWager", playerId: "a", amount: 10 }, "player:a");
    expect(alertsFor(g.state).map((a) => a.playerId)).toEqual(["b", "c"]);
    act({ type: "game/end" });
    const ended = alertsFor(g.state);
    expect(ended.map((a) => [a.playerId, a.body])).toEqual([
      ["a", "You won! 🏆"],
      ["b", "You finished 2nd of 4."],
      ["c", "You finished 3rd of 4."],
    ]);
  });
});

describe("PushAlerts", () => {
  it("sends only to players without a live connection, once per moment", async () => {
    const { g, act, clue } = setup();
    const { push, sentTo } = alerts();
    act({ type: "game/start", dailyDoubles: {} });
    act({ type: "clue/open", clueId: clue(0, 0) });
    act({ type: "buzzers/unlock" });
    push.notify(g.state, new Set(["a"]), 0);
    push.notify(g.state, new Set(["a"]), 100);
    await Promise.resolve();
    expect(sentTo().map((m) => m.to)).toEqual(["b", "c"]);
    expect(sentTo()[0]).toMatchObject({ title: "Buzzers are open", url: "/play/ABCDE", renotify: true, tag: "tp:ABCDE:buzzers" });
  });

  it("a phone that was here when it happened is alerted on the next change if it still applies", () => {
    const { g, act } = setup();
    const { push, sentTo } = alerts();
    act({ type: "game/start", dailyDoubles: {} });
    act({ type: "final/start" });
    push.notify(g.state, new Set(["a", "b", "c"]), 0);
    expect(sentTo()).toEqual([]);
    act({ type: "final/showClue" });
    push.notify(g.state, new Set(["b", "c"]), 10);
    expect(sentTo().map((m) => [m.to, m.title])).toEqual([["a", "Final round"]]);
  });

  it("rate limits buzzer alerts per player", () => {
    const { g, act, clue } = setup();
    const { push, sentTo } = alerts();
    act({ type: "game/start", dailyDoubles: {} });
    const open = (cat: number, row: number) => {
      act({ type: "clue/open", clueId: clue(cat, row) });
      act({ type: "buzzers/unlock" });
    };
    open(0, 0);
    push.notify(g.state, new Set(), 0);
    act({ type: "clue/close" });
    open(0, 1);
    push.notify(g.state, new Set(), BUZZER_ALERT_GAP_MS - 1);
    act({ type: "clue/close" });
    open(1, 0);
    push.notify(g.state, new Set(), BUZZER_ALERT_GAP_MS + 1);
    expect(sentTo().filter((m) => m.to === "a")).toHaveLength(2);
  });

  it("drops a subscription the push service says is gone, keeps it on other errors", async () => {
    const { g, act, clue } = setup();
    const send = vi.fn<SendFn>((s) => Promise.reject(Object.assign(new Error("x"), { statusCode: s.endpoint.endsWith("/a") ? 410 : 500 })));
    const push = new PushAlerts("ABCDE", send, () => true);
    push.subscribe("a", sub("a"));
    push.subscribe("b", sub("b"));
    act({ type: "game/start", dailyDoubles: {} });
    act({ type: "clue/open", clueId: clue(0, 0) });
    act({ type: "buzzers/unlock" });
    push.notify(g.state, new Set(), 0);
    await new Promise((r) => setTimeout(r, 0));
    expect(push.has("a")).toBe(false);
    expect(push.has("b")).toBe(true);
  });

  it("does nothing when alerts are not configured", () => {
    const { g, act, clue } = setup();
    const send = vi.fn<SendFn>(() => Promise.resolve());
    const push = new PushAlerts("ABCDE", send, () => false);
    push.subscribe("a", sub("a"));
    act({ type: "game/start", dailyDoubles: {} });
    act({ type: "clue/open", clueId: clue(0, 0) });
    act({ type: "buzzers/unlock" });
    push.notify(g.state, new Set(), 0);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("helpers", () => {
  it("accepts only real push services as endpoints", () => {
    expect(isPushEndpoint("https://fcm.googleapis.com/fcm/send/x")).toBe(true);
    expect(isPushEndpoint("https://web.push.apple.com/abc")).toBe(true);
    expect(isPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/x")).toBe(true);
    expect(isPushEndpoint("http://fcm.googleapis.com/x")).toBe(false);
    expect(isPushEndpoint("https://fcm.googleapis.com:8443/x")).toBe(false);
    expect(isPushEndpoint("https://evilpush.apple.com.example.org/x")).toBe(false);
    expect(isPushEndpoint("https://db:5432/")).toBe(false);
    expect(isPushEndpoint("not a url")).toBe(false);
  });
  it("treats 404 and 410 as gone", () => {
    expect(isGone({ statusCode: 410 })).toBe(true);
    expect(isGone({ statusCode: 404 })).toBe(true);
    expect(isGone({ statusCode: 429 })).toBe(false);
    expect(isGone(null)).toBe(false);
  });
});
