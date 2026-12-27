import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GameLink, type LinkSocket } from "@/client/gameLink";
import { GameHistory } from "@/engine/history";
import { DEFAULT_SETTINGS, type Settings } from "@/engine/types";
import type { GameView } from "@/engine/views";
import { makeRound, type BoardContent } from "@/shared/board";
import { gameNow } from "@/shared/clock";
import type { Ack } from "@/shared/protocol";
import { EARLY_GRACE_MS, MAX_CREDIT_MS, MIN_CREDIT_MS, NetStats, decideAt } from "./buzzQueue";
import { LATE_BATCH_MS, LiveGame, NOTICE_GUARD_MS, OPEN_DELAY_MIN_MS, RACE_AHEAD_MS, RACE_OPEN_MS, REOPEN_LEAD_MAX_MS, REOPEN_LEAD_MIN_MS, type GameManager, type GameSocket } from "./live";
import { playerHandlers } from "./socket";

vi.mock("./db", () => ({ prisma: {} }));
// The detailed records, as they would be written to the event log.
const detail = vi.hoisted(() => ({ lines: [] as [string, Record<string, unknown>][] }));
vi.mock("./log", async (original) => ({ ...(await original<typeof import("./log")>()), logDetail: (ev: string, fields: Record<string, unknown>) => detail.lines.push([ev, fields]) }));

const ink = { v: 1 as const, w: 600, h: 240, strokes: [{ c: "#fff", s: 8, p: [[1, 1, 0.5], [9, 9, 0.5], [40, 12, 0.6]] as [number, number, number][] }] };

let games: LiveGame[] = [];
let n = 0;

/** A game with Ann, Bob and Cy in it and the first clue being read. */
function room(settings: Partial<Settings> = {}, withInk = false) {
  const r1 = makeRound("single", 3, [100, 200, 300]);
  r1.categories.forEach((c, ci) => c.clues.forEach((q, qi) => ((q.text = `clue ${ci} ${qi}`), (q.answer = `ans ${ci}${qi}`))));
  const board: BoardContent = { rounds: [r1], final: { category: "Last", text: "the end", answer: "fin" } as BoardContent["final"] };
  const history = new GameHistory({ board, settings: { ...DEFAULT_SETTINGS, ...settings } });
  const game = new LiveGame(`g${++n}`, "ABCDE", "owner", null, "Test", history, { scheduleEvict() {} } as unknown as GameManager);
  (game as unknown as { scheduleSave: () => void }).scheduleSave = () => {};
  games.push(game);
  for (const [id, name] of [["a", "Ann"], ["b", "Bob"], ["c", "Cy"]]) {
    game.dispatch({ type: "player/join", playerId: id, name, signature: withInk ? { ...ink } : null, avatar: withInk ? { ...ink } : null }, `player:${id}`);
  }
  game.dispatch({ type: "game/start", dailyDoubles: {} }, "host:u");
  game.dispatch({ type: "clue/open", clueId: board.rounds[0].categories[0].clues[0].id }, "host:u");
  return game;
}

/** What the server has measured about a link: `rtt` ms there and back, and a clock `skew` ms ahead of the server's. */
function measured(rtt: number, skew = 0) {
  const net = new NetStats();
  const now = gameNow();
  for (let i = 0; i < 3; i++) net.probe(now - rtt, now, now - rtt / 2 + skew);
  return net;
}

/** A connected screen that keeps everything it is sent. */
function screen(game: LiveGame, data: Partial<GameSocket["data"]>, rtt = 10) {
  const sent: [string, ...unknown[]][] = [];
  const net = measured(rtt);
  const socket = {
    id: `s${++n}`,
    data: { role: "player", gameId: game.id, code: game.code, playerId: null, wire: 3, net, ...data },
    emit: (event: string, ...args: unknown[]) => sent.push([event, ...(JSON.parse(JSON.stringify(args)) as unknown[])]),
    disconnect: () => {},
  } as unknown as GameSocket;
  game.attach(socket);
  const of = (event: string) => sent.filter((m) => m[0] === event);
  return { socket, sent, net, of };
}
const phone = (game: LiveGame, playerId: string, rtt = 10, wire = 3) => screen(game, { role: "player", playerId, wire }, rtt);

/** Open the buzzers and return the moment they opened. */
async function open(game: LiveGame) {
  const opened = game.openBuzzers("host:u");
  vi.advanceTimersByTime(OPEN_DELAY_MIN_MS + 1);
  expect(await opened).toBe(true);
  expect(game.state.clue?.stage).toBe("open");
  return game.state.clue!.openedAt!;
}

/** A press that arrives now and was made `ago` ms ago, by the phone's own stamp. */
const press = (game: LiveGame, id: string, ago = 0, stamped = true) => game.buzz(id, { arrivedAt: gameNow(), at: gameNow() - ago, stamped, clueId: game.state.clue?.id });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
  detail.lines.length = 0;
});
afterEach(() => {
  for (const g of games) g.dispose();
  games = [];
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("who gets in", () => {
  it("is the phone pressed first, even when its press arrives last", async () => {
    const game = room();
    for (const id of ["a", "b", "c"]) phone(game, id, 60);
    await open(game);
    vi.advanceTimersByTime(200);
    const bob = press(game, "b");
    vi.advanceTimersByTime(30);
    // Ann pressed 20 ms before Bob; her press was 50 ms on the way.
    const ann = press(game, "a", 50);
    vi.advanceTimersByTime(200);
    expect(game.state.clue?.answering).toBe("a");
    expect(await Promise.all([ann, bob])).toEqual([true, true]);
    const [first, second] = game.state.clue!.buzzes;
    expect([first.playerId, second.playerId]).toEqual(["a", "b"]);
    expect(second.at - first.at).toBe(20);
  });

  it("is decided at once when nobody else can still press", async () => {
    const game = room();
    phone(game, "a");
    await open(game);
    vi.advanceTimersByTime(180);
    void press(game, "a");
    // No timer had to run: Bob and Cy have no phone connected.
    expect(game.state.clue?.answering).toBe("a");
  });

  it("waits for a phone that is still out, as long as that phone's own link calls for", async () => {
    const game = room();
    phone(game, "a", 4);
    const bob = phone(game, "b", 30);
    expect(bob.net.credit).toBe(50);
    await open(game);
    vi.advanceTimersByTime(200);
    void press(game, "a");
    vi.advanceTimersByTime(49);
    expect(game.state.clue?.answering).toBeNull();
    vi.advanceTimersByTime(2);
    expect(game.state.clue?.answering).toBe("a");
  });

  it("stops waiting the moment that phone is heard from", async () => {
    const game = room();
    phone(game, "a", 4);
    const bob = phone(game, "b", 30);
    await open(game);
    vi.advanceTimersByTime(200);
    void press(game, "a");
    vi.advanceTimersByTime(25);
    expect(game.state.clue?.answering).toBeNull();
    // "Still not pressed", sent 15 ms ago: 10 ms after Ann's press.
    bob.net.heard(gameNow(), gameNow() - 15);
    game.heardFrom();
    expect(game.state.clue?.answering).toBe("a");
  });

  it("is not fooled by word from before the press", async () => {
    const game = room();
    phone(game, "a", 4);
    const bob = phone(game, "b", 30);
    await open(game);
    vi.advanceTimersByTime(200);
    void press(game, "a", 10);
    // Sent before Ann pressed: Bob could still have pressed in between.
    bob.net.heard(gameNow(), gameNow() - 14);
    game.heardFrom();
    expect(game.state.clue?.answering).toBeNull();
  });

  it("never waits longer than the host's limit, however slow a phone is", async () => {
    const game = room({ buzzMaxWaitMs: 80 });
    phone(game, "a", 4);
    expect(phone(game, "b", 400).net.credit).toBe(MAX_CREDIT_MS);
    await open(game);
    vi.advanceTimersByTime(200);
    void press(game, "a");
    vi.advanceTimersByTime(79);
    expect(game.state.clue?.answering).toBeNull();
    vi.advanceTimersByTime(2);
    expect(game.state.clue?.answering).toBe("a");

    const quick = room({ buzzMaxWaitMs: 0 });
    phone(quick, "a", 4);
    phone(quick, "b", 400);
    await open(quick);
    void press(quick, "a");
    expect(quick.state.clue?.answering).toBe("a");
  });

  it("does not wait for a phone that is locked out or has had its turn", async () => {
    const game = room();
    phone(game, "a", 4);
    phone(game, "b", 200);
    phone(game, "c", 200);
    // Bob jumps the gun and is locked out through the opening.
    void game.openBuzzers("host:u");
    vi.advanceTimersByTime(OPEN_DELAY_MIN_MS - 100);
    void press(game, "b");
    expect(game.state.clue?.lockouts.b).toBeGreaterThan(gameNow() + 200);
    vi.advanceTimersByTime(101);
    expect(game.state.clue?.stage).toBe("open");
    // Cy presses. Only Ann's quick phone is waited for, not Bob's slow one.
    void press(game, "c");
    vi.advanceTimersByTime(MIN_CREDIT_MS + 1);
    expect(game.state.clue?.answering).toBe("c");
    // Cy answers wrong and the buzzers open again. Bob is still locked out, Cy has had a turn: nobody to wait for.
    game.dispatch({ type: "clue/judge", correct: false }, "host:u");
    expect(game.state.clue?.stage).toBe("open");
    void press(game, "a");
    expect(game.state.clue?.answering).toBe("a");
  });

  it("does not wait for a phone whose page is hidden, and waits again once it is back", async () => {
    const game = room();
    phone(game, "a", 4);
    const bob = phone(game, "b", 120);
    bob.socket.data.away = true;
    await open(game);
    vi.advanceTimersByTime(200);
    void press(game, "a");
    // Bob's link is slow and he has not been heard from, but his phone is in his pocket.
    expect(game.state.clue?.answering).toBe("a");

    const again = room();
    phone(again, "a", 4);
    phone(again, "b", 120).socket.data.away = false;
    await open(again);
    vi.advanceTimersByTime(200);
    void press(again, "a");
    expect(again.state.clue?.answering).toBeNull();
  });

  it("does not let a second tap jump the queue, or hold anyone up", async () => {
    const game = room();
    phone(game, "a", 4);
    phone(game, "b", 60);
    await open(game);
    vi.advanceTimersByTime(200);
    const first = press(game, "b");
    const again = press(game, "b");
    expect(await again).toBe(false);
    // Still being decided: Ann could have pressed earlier.
    expect(game.state.clue?.answering).toBeNull();
    vi.advanceTimersByTime(10);
    void press(game, "a", 30);
    expect(game.state.clue?.answering).toBe("a");
    expect(await first).toBe(true);
  });
});

describe("a press made before the buzzers opened", () => {
  it("is too early even when it only arrives after they have", async () => {
    const game = room();
    phone(game, "a");
    phone(game, "b");
    const opened = await open(game);
    vi.advanceTimersByTime(20);
    expect(await press(game, "a", 20 + EARLY_GRACE_MS + 5)).toBe(true);
    expect(game.state.clue?.answering).toBeNull();
    expect(game.state.clue?.lockouts.a).toBeGreaterThan(opened);
    // Locked out: the next press does nothing until it has passed, and nobody is kept waiting for it.
    expect(await press(game, "a")).toBe(false);
    expect(game.state.clue?.buzzes).toHaveLength(0);
  });

  it("still counts when it was only a hair early, at the moment of opening", async () => {
    const game = room();
    phone(game, "a");
    const opened = await open(game);
    vi.advanceTimersByTime(5);
    expect(await press(game, "a", 5 + EARLY_GRACE_MS - 5)).toBe(true);
    expect(game.state.clue?.answering).toBe("a");
    expect(game.state.clue?.buzzes[0].at).toBe(opened);
  });

  it("from a tab that does not stamp its presses is judged by its arrival, as before", async () => {
    const game = room();
    phone(game, "a");
    const opened = await open(game);
    vi.advanceTimersByTime(20);
    expect(await press(game, "a", 60, false)).toBe(true);
    expect(game.state.clue?.answering).toBe("a");
    expect(game.state.clue?.buzzes[0].at).toBe(opened);
  });

  it("while the clue is still being read is locked out, as always", async () => {
    const game = room();
    phone(game, "a");
    expect(await press(game, "a")).toBe(true);
    expect(game.state.clue?.lockouts.a).toBeGreaterThan(gameNow());
  });
});

describe("a press for the race before", () => {
  it("is dropped, with no lockout, when it only arrives after a wrong answer has opened the buzzers again", async () => {
    const game = room();
    phone(game, "a");
    phone(game, "b", 80);
    await open(game);
    vi.advanceTimersByTime(200);
    void press(game, "a");
    vi.advanceTimersByTime(100);
    expect(game.state.clue?.answering).toBe("a");
    game.dispatch({ type: "clue/judge", correct: false }, "host:u");
    vi.advanceTimersByTime(20);
    // Bob pressed in the first race; his press was stuck until now.
    expect(await press(game, "b", 90)).toBe(false);
    expect(game.state.clue?.lockouts.b).toBeUndefined();
    expect(game.state.clue?.stage).toBe("open");
    // And he can press in this one.
    vi.advanceTimersByTime(300);
    void press(game, "b");
    vi.advanceTimersByTime(100);
    expect(game.state.clue?.answering).toBe("b");
  });
});

describe("a press for a clue that is gone", () => {
  it("is ignored: no buzz, no lockout", async () => {
    const game = room();
    phone(game, "a");
    const steps = game.history.log.length;
    expect(await game.buzz("a", { arrivedAt: gameNow(), at: gameNow(), stamped: true, clueId: "some-other-clue" })).toBe(false);
    expect(game.history.log.length).toBe(steps);
    expect(game.state.clue?.lockouts.a).toBeUndefined();
  });
});

describe("a wrong answer", () => {
  /** Ann, Bob and Cy on their phones; Ann got in. */
  async function annIsIn(rtt: [number, number, number] = [10, 10, 10]) {
    const game = room();
    const [ann, bob, cy] = (["a", "b", "c"] as const).map((id, i) => phone(game, id, rtt[i]));
    await open(game);
    vi.advanceTimersByTime(200);
    void press(game, "a");
    vi.advanceTimersByTime(200);
    expect(game.state.clue?.answering).toBe("a");
    return { game, ann, bob, cy, first: game.state.clue!.openedAt! };
  }
  const wrong = (game: LiveGame) => game.ruleWrong({ type: "clue/judge", correct: false }, "host:u");

  it("opens the buzzers again at an instant every screen is told ahead, and shows nothing of it before", async () => {
    const { game, bob, first } = await annIsIn();
    const tv = screen(game, { role: "display" });
    const changes = bob.of("d").length;
    const ruledAt = gameNow();
    const ruled = wrong(game);
    const at = ruledAt + REOPEN_LEAD_MIN_MS;
    // Told at once, with whose turn is over...
    expect(bob.of("arm").at(-1)).toEqual(["arm", { c: game.state.clue!.id, at, out: "a" }]);
    expect(tv.of("arm").at(-1)).toEqual(bob.of("arm").at(-1));
    // ...and nothing else: no screen can show the ruling before the instant.
    vi.advanceTimersByTime(REOPEN_LEAD_MIN_MS - 1);
    expect(game.state.clue?.stage).toBe("answering");
    expect(bob.of("d").length).toBe(changes);
    vi.advanceTimersByTime(2);
    expect(await ruled).toBe(true);
    expect(game.state.clue).toMatchObject({ stage: "open", answering: null, openedAt: at, buzzes: [] });
    expect(game.state.clue!.openedAt).not.toBe(first);
    expect(game.state.clue!.attempted).toEqual(["a"]);
    expect(bob.of("d").length).toBeGreaterThan(changes);
  });

  it("gives a room with a slow phone more notice, up to a limit", async () => {
    const slow = await annIsIn([10, 300, 10]);
    let t = gameNow();
    void wrong(slow.game);
    expect((slow.bob.of("arm").at(-1)![1] as { at: number }).at - t).toBe(180);
    const slower = await annIsIn([10, 2000, 10]);
    t = gameNow();
    void wrong(slower.game);
    expect((slower.bob.of("arm").at(-1)![1] as { at: number }).at - t).toBe(REOPEN_LEAD_MAX_MS);
  });

  it("is one ruling when the host presses twice", async () => {
    const { game, bob } = await annIsIn();
    const told = bob.of("arm").length;
    const one = wrong(game);
    vi.advanceTimersByTime(40);
    const two = wrong(game);
    expect(bob.of("arm").length).toBe(told + 1);
    vi.advanceTimersByTime(REOPEN_LEAD_MIN_MS);
    expect(await Promise.all([one, two])).toEqual([true, true]);
    // One wrong answer's worth of points went.
    expect(game.state.scores.a).toBe(-100);
  });

  it("counts a press made at the instant though the ruling lands a moment after, and not one made before", async () => {
    const { game } = await annIsIn();
    const ruled = wrong(game);
    // Cy mashes when he hears the host say no: the buzzers are not open, and it costs him nothing.
    vi.advanceTimersByTime(40);
    void press(game, "c");
    vi.advanceTimersByTime(REOPEN_LEAD_MIN_MS - 42);
    // Bob's phone lit at the instant and his press beat the ruling to the server by a hair (his clock runs a touch fast).
    const bob = game.buzz("b", { arrivedAt: gameNow(), at: gameNow(), stamped: true, clueId: game.state.clue!.id });
    expect(game.state.clue?.stage).toBe("answering");
    vi.advanceTimersByTime(300);
    expect(await ruled).toBe(true);
    expect(await bob).toBe(true);
    expect(game.state.clue?.answering).toBe("b");
    expect(game.state.clue?.lockouts.c ?? 0).toBeLessThanOrEqual(gameNow());
  });

  it("does not take effect when the host does something else to the clue meanwhile, and the screens are told", async () => {
    const { game, bob } = await annIsIn();
    const guards = bob.of("g").length;
    const ruled = wrong(game);
    vi.advanceTimersByTime(2);
    game.dispatch({ type: "clue/judge", correct: true }, "host:u");
    expect(bob.of("arm").at(-1)).toEqual(["arm", { c: game.state.clue!.id, at: null }]);
    vi.advanceTimersByTime(REOPEN_LEAD_MAX_MS);
    expect(await ruled).toBe(false);
    // Nothing is sent behind a notice that was called off.
    expect(bob.of("g")).toHaveLength(guards);
    expect(game.state.clue?.stage).toBe("revealed");
    expect(game.state.scores.a).toBe(100);
  });

  it("turns down, without a penalty, a press the server reckons was made before the instant", async () => {
    const { game } = await annIsIn();
    void wrong(game);
    const at = gameNow() + REOPEN_LEAD_MIN_MS;
    vi.advanceTimersByTime(REOPEN_LEAD_MIN_MS - 10);
    // Bob's phone lit early (its clock is out): stamped 60 ms before the instant, and one with no stamp at all.
    expect(await game.buzz("b", { arrivedAt: gameNow(), at: at - 60, stamped: true, clueId: game.state.clue!.id })).toBe(false);
    expect(await game.buzz("c", { arrivedAt: gameNow(), stamped: false, clueId: game.state.clue!.id })).toBe(false);
    vi.advanceTimersByTime(LATE_BATCH_MS + 50);
    expect(game.state.clue?.stage).toBe("open");
    expect(game.state.clue?.buzzes).toHaveLength(0);
    expect(game.state.clue?.lockouts.b).toBeUndefined();
    // Free to press again, and it counts.
    void press(game, "b");
    vi.advanceTimersByTime(200);
    expect(game.state.clue?.answering).toBe("b");
  });

  it("is what 'undo' takes back when the host presses it before the ruling has landed", async () => {
    const { game, bob } = await annIsIn();
    const steps = game.history.log.length;
    const ruled = wrong(game);
    vi.advanceTimersByTime(20);
    expect(game.undoLast()).toBe("Ann wrong");
    expect(await ruled).toBe(true);
    expect(bob.of("arm").at(-1)).toEqual(["arm", { c: game.state.clue!.id, at: null }]);
    vi.advanceTimersByTime(REOPEN_LEAD_MAX_MS);
    // Nothing else was undone, and Ann is still answering.
    expect(game.history.log.length).toBe(steps);
    expect(game.state.clue).toMatchObject({ stage: "answering", answering: "a" });
    expect(game.state.scores.a).toBe(0);
  });

  it("still decides a press that was waiting for the ruling when the buzzers open by another road", async () => {
    const { game } = await annIsIn();
    void wrong(game);
    vi.advanceTimersByTime(REOPEN_LEAD_MIN_MS - 2);
    const bobs = press(game, "b", -2);
    // The host removes Ann in that same instant: the buzzers are open, and the ruling is moot.
    game.dispatch({ type: "player/kick", playerId: "a" }, "host:u");
    expect(game.state.clue?.stage).toBe("open");
    vi.advanceTimersByTime(400);
    expect(await bobs).toBe(true);
    expect(game.state.clue?.answering).toBe("b");
  });

  it("takes effect at once when no phone in the room can be told ahead, or the fair buzzer is off", async () => {
    const old = room();
    for (const id of ["a", "b"]) phone(old, id, 10, 2);
    await open(old);
    vi.advanceTimersByTime(200);
    void press(old, "a", 0, false);
    vi.advanceTimersByTime(200);
    expect(old.state.clue?.answering).toBe("a");
    expect(await old.ruleWrong({ type: "clue/judge", correct: false }, "host:u")).toBe(true);
    expect(old.state.clue?.stage).toBe("open");

    const plain = room({ fairBuzz: false });
    phone(plain, "a");
    plain.dispatch({ type: "buzzers/unlock" }, "host:u");
    plain.dispatch({ type: "player/buzz", playerId: "a" }, "player:a");
    expect(plain.state.clue?.answering).toBe("a");
    expect(await plain.ruleWrong({ type: "clue/judge", correct: false }, "host:u")).toBe(true);
    expect(plain.state.clue?.stage).toBe("open");
  });
});

describe("the moment the buzzers open", () => {
  it("is told to current screens the whole wait ahead, and is the moment they do open", async () => {
    const game = room();
    const ann = phone(game, "a", 40);
    const old = phone(game, "b", 40, 2);
    const tv = screen(game, { role: "display" }, 40);
    const started = gameNow();
    void game.openBuzzers("host:u");
    // At once: a phone whose link stalls for a moment still knows in time.
    expect(ann.of("arm")).toEqual([["arm", { c: game.state.clue!.id, at: started + OPEN_DELAY_MIN_MS }]]);
    expect(tv.of("arm")).toHaveLength(1);
    // A tab from before the update is not told; it lights when the state arrives.
    expect(old.of("arm")).toHaveLength(0);
    // Nothing else says so: to an honest page the wait is as secret as it ever was.
    expect(game.state.clue?.stage).toBe("reading");
    expect(ann.of("d")).toHaveLength(0);
    vi.advanceTimersByTime(OPEN_DELAY_MIN_MS + 5);
    expect(game.state.clue?.openedAt).toBe(started + OPEN_DELAY_MIN_MS);
    expect(ann.of("arm")).toHaveLength(1);
  });

  it("is followed by two small messages, so a notice lost on the way is sent again at once", async () => {
    const game = room();
    const ann = phone(game, "a");
    const old = phone(game, "b", 10, 2);
    void game.openBuzzers("host:u");
    expect(ann.of("g")).toHaveLength(0);
    vi.advanceTimersByTime(NOTICE_GUARD_MS.at(-1)! + 1);
    expect(ann.of("g")).toHaveLength(NOTICE_GUARD_MS.length);
    expect(old.of("g")).toHaveLength(0);
    vi.advanceTimersByTime(OPEN_DELAY_MIN_MS);
    expect(ann.of("g")).toHaveLength(NOTICE_GUARD_MS.length);
  });

  it("is told to a screen that connects during the wait, and not once it has passed", async () => {
    const game = room();
    phone(game, "a");
    const started = gameNow();
    void game.openBuzzers("host:u");
    vi.advanceTimersByTime(100);
    const bob = phone(game, "b");
    expect(bob.of("arm")).toEqual([["arm", { c: game.state.clue!.id, at: started + OPEN_DELAY_MIN_MS }]]);
    vi.advanceTimersByTime(OPEN_DELAY_MIN_MS);
    expect(phone(game, "c").of("arm")).toHaveLength(0);
  });

  it("is called off when the game is paused seconds ahead, and told again when it carries on", async () => {
    const game = room({ autoUnlock: true });
    const ann = phone(game, "a");
    game.dispatch({ type: "clue/close" }, "host:u");
    game.dispatch({ type: "clue/open", clueId: game.state.board.rounds[0].categories[1].clues[0].id }, "host:u");
    const c = game.state.clue!.id;
    const at = game.state.clue!.autoUnlockAt!;
    expect(ann.of("arm").at(-1)).toEqual(["arm", { c, at }]);
    vi.advanceTimersByTime(at - gameNow() - 1500);
    game.dispatch({ type: "game/pause", paused: true }, "host:u");
    expect(ann.of("arm").at(-1)).toEqual(["arm", { c, at: null }]);
    vi.advanceTimersByTime(1000);
    game.dispatch({ type: "game/pause", paused: false }, "host:u");
    expect(ann.of("arm").at(-1)).toEqual(["arm", { c, at }]);
    vi.advanceTimersByTime(at - gameNow() + 1);
    expect(game.state.clue?.openedAt).toBe(at);
  });

  it("is called off if the host stops in that last moment, and a press made then costs nothing", async () => {
    const game = room();
    const ann = phone(game, "a");
    void game.openBuzzers("host:u");
    vi.advanceTimersByTime(OPEN_DELAY_MIN_MS - 20);
    expect(ann.of("arm")).toHaveLength(1);
    game.dispatch({ type: "game/pause", paused: true }, "host:u");
    vi.advanceTimersByTime(21);
    expect(ann.of("arm").at(-1)).toEqual(["arm", { c: game.state.clue!.id, at: null }]);
    game.dispatch({ type: "game/pause", paused: false }, "host:u");
    // The phone had lit for an instant and Ann pressed: not her fault.
    expect(await press(game, "a")).toBe(false);
    expect(game.state.clue?.lockouts.a).toBeUndefined();
    // Much later it is an ordinary early press again.
    vi.advanceTimersByTime(5000);
    expect(await press(game, "a")).toBe(true);
    expect(game.state.clue?.lockouts.a).toBeGreaterThan(gameNow());
  });

  it("costs nothing either when the host's own press moves the moment just as a phone lights", async () => {
    const game = room({ autoUnlock: true });
    const ann = phone(game, "a");
    game.dispatch({ type: "clue/close" }, "host:u");
    game.dispatch({ type: "clue/open", clueId: game.state.board.rounds[0].categories[1].clues[0].id }, "host:u");
    const at = game.state.clue!.autoUnlockAt!;
    vi.advanceTimersByTime(at - gameNow() - 5);
    expect(ann.of("arm").at(-1)).toEqual(["arm", { c: game.state.clue!.id, at }]);
    // The host presses "open" 5 ms before the clue would have opened by itself: a new random wait.
    const opened = game.openBuzzers("host:u");
    vi.advanceTimersByTime(12);
    expect(game.state.clue?.stage).toBe("reading");
    // Ann's phone had lit at the first moment; the word that it moved was still on its way.
    expect(await press(game, "a", 4)).toBe(false);
    expect(game.state.clue?.lockouts.a).toBeUndefined();
    vi.advanceTimersByTime(OPEN_DELAY_MIN_MS);
    expect(await opened).toBe(true);
    void press(game, "a");
    expect(game.state.clue?.answering).toBe("a");
  });

  it("counts reaction times from the real opening when the server was down at the planned moment", () => {
    const game = room({ autoUnlock: true });
    game.dispatch({ type: "clue/close" }, "host:u");
    game.dispatch({ type: "clue/open", clueId: game.state.board.rounds[0].categories[1].clues[0].id }, "host:u");
    const planned = game.state.clue!.autoUnlockAt!;
    // Down for a minute: no timer ran. Then the game is loaded again and its timers set afresh.
    const timers = game as unknown as { cancel: (key: string) => void };
    for (const key of ["autoUnlock", "arm"]) timers.cancel(key);
    vi.advanceTimersByTime(60_000);
    expect(game.state.clue?.stage).toBe("reading");
    game.restoreAutomation();
    vi.advanceTimersByTime(5);
    expect(game.state.clue?.stage).toBe("open");
    expect(game.state.clue!.openedAt!).toBeGreaterThan(planned + 50_000);
  });

  it("holds a press made in the instant before the server's own timer fires", async () => {
    const game = room();
    phone(game, "a");
    const started = gameNow();
    const opened = game.openBuzzers("host:u");
    vi.advanceTimersByTime(OPEN_DELAY_MIN_MS - 1);
    // The phone lit a millisecond early by its clock, and Ann was that quick.
    const ann = press(game, "a");
    expect(game.state.clue?.stage).toBe("reading");
    vi.advanceTimersByTime(2);
    expect(await opened).toBe(true);
    expect(await ann).toBe(true);
    expect(game.state.clue?.answering).toBe("a");
    expect(game.state.clue?.buzzes[0].at).toBe(started + OPEN_DELAY_MIN_MS);
  });

  it("is told ahead for buzzers that open on their own, too", () => {
    const game = room({ autoUnlock: true });
    const ann = phone(game, "a");
    // The clue that was already up was opened before the phone connected: put a fresh one up.
    game.dispatch({ type: "clue/close" }, "host:u");
    game.dispatch({ type: "clue/open", clueId: game.state.board.rounds[0].categories[1].clues[0].id }, "host:u");
    const at = game.state.clue!.autoUnlockAt!;
    expect(at).toBeGreaterThan(gameNow());
    expect(ann.of("arm").at(-1)).toEqual(["arm", { c: game.state.clue!.id, at }]);
    vi.advanceTimersByTime(at - gameNow());
    expect(game.state.clue?.stage).toBe("open");
    expect(game.state.clue?.openedAt).toBe(at);
  });
});

describe("how long a press may be dated before it arrived", () => {
  it("follows the phone's own slowest recent round trip, within limits", () => {
    expect(measured(2).credit).toBe(MIN_CREDIT_MS);
    expect(measured(60).credit).toBe(80);
    expect(measured(900).credit).toBe(MAX_CREDIT_MS);
  });

  it("uses the phone's stamp when its clock is known, and never dates a press after its arrival or beyond the credit", () => {
    const net = measured(40, 123_456);
    const now = gameNow();
    // Pressed 35 ms ago by the phone's clock.
    expect(net.pressed(now, now - 35 + 123_456)).toEqual({ at: now - 35, stamped: true });
    expect(net.pressed(now, now + 500 + 123_456)).toEqual({ at: now, stamped: true });
    expect(net.pressed(now, now - 5000 + 123_456)).toEqual({ at: now - net.credit, stamped: true });
    // No stamp (a tab from before the update): half the round trip, as before.
    expect(net.pressed(now)).toEqual({ at: now - 20, stamped: false });
  });

  it("does not believe a stamp from a phone whose clock it has not measured", () => {
    const net = new NetStats();
    const now = gameNow();
    net.probe(now - 30, now);
    expect(net.pressed(now, now - 25)).toEqual({ at: now - 15, stamped: false });
  });

  it("decides when the last phone still out is heard from or given up on", () => {
    expect(decideAt(1000, [])).toBe(1000);
    expect(decideAt(1000, [{ credit: 40, quietUntil: 0 }, { credit: 90, quietUntil: 0 }])).toBe(1090);
    expect(decideAt(1000, [{ credit: 40, quietUntil: 0 }, { credit: 90, quietUntil: 1001 }])).toBe(1040);
    expect(decideAt(1000, [{ credit: 40, quietUntil: 1000 }, { credit: 90, quietUntil: 1500 }])).toBe(1000);
  });
});

describe("what a change costs to send", () => {
  it("is a patch of a couple of hundred bytes for a buzz, where it was the whole state", async () => {
    const game = room({}, true);
    const ann = phone(game, "a");
    const bob = phone(game, "b");
    const whole = JSON.stringify(ann.of("state")[0][1]).length;
    expect(ann.of("state")).toHaveLength(1);
    await open(game);
    vi.advanceTimersByTime(150);
    const before = bob.sent.length;
    void press(game, "a");
    vi.advanceTimersByTime(100);
    const messages = bob.sent.slice(before).filter((m) => m[0] === "d");
    expect(messages).toHaveLength(1);
    // Who got in, when, the answer timer, and that this phone can no longer buzz.
    const size = JSON.stringify(messages[0]).length;
    expect(size).toBeLessThan(260);
    expect(whole).toBeGreaterThan(12 * size);
    // Never the whole state again.
    expect(ann.of("state")).toHaveLength(1);
    expect(bob.of("state")).toHaveLength(1);
  });

  it("is nothing at all for a screen that sees no change", () => {
    const game = room();
    const ann = phone(game, "a");
    const before = ann.sent.length;
    game.broadcast();
    game.broadcast();
    expect(ann.sent.length).toBe(before);
  });

  it("is one message for all the presses of one decision", async () => {
    const game = room();
    phone(game, "a", 60);
    phone(game, "b", 60);
    const cy = phone(game, "c", 60);
    await open(game);
    vi.advanceTimersByTime(200);
    const before = cy.of("d").length;
    void press(game, "a");
    void press(game, "b");
    void press(game, "c");
    vi.advanceTimersByTime(200);
    expect(game.state.clue?.buzzes).toHaveLength(3);
    expect(cy.of("d").length).toBe(before + 1);
  });

  it("is one message for the presses that come after someone is in, however many thumbs land", async () => {
    const game = room();
    phone(game, "a", 4);
    const bob = phone(game, "b", 4);
    phone(game, "c", 4);
    await open(game);
    vi.advanceTimersByTime(200);
    void press(game, "a");
    vi.advanceTimersByTime(MIN_CREDIT_MS + 1);
    expect(game.state.clue?.answering).toBe("a");
    const before = bob.of("d").length;
    // Bob and Cy were a moment behind. Each is told at once that the press was taken...
    expect(await press(game, "b")).toBe(true);
    vi.advanceTimersByTime(40);
    expect(await press(game, "c")).toBe(true);
    expect(await press(game, "c")).toBe(false);
    // ...and the screens hear of both in one go.
    expect(bob.of("d").length).toBe(before);
    vi.advanceTimersByTime(LATE_BATCH_MS);
    expect(bob.of("d").length).toBe(before + 1);
    expect(game.state.clue?.buzzes.map((b) => b.playerId)).toEqual(["a", "b", "c"]);
    expect(game.state.clue!.buzzes[2].at - game.state.clue!.buzzes[1].at).toBe(40);
  });

  it("tells a phone who got in, the runner-up and its own press, and not the rest of the order", async () => {
    const game = room();
    game.dispatch({ type: "player/join", playerId: "d", name: "Di", signature: null, avatar: null }, "player:d");
    const ann = phone(game, "a", 4);
    phone(game, "b", 4);
    phone(game, "c", 4);
    const di = phone(game, "d", 4);
    const tv = screen(game, { role: "display" });
    await open(game);
    vi.advanceTimersByTime(200);
    void press(game, "a");
    vi.advanceTimersByTime(MIN_CREDIT_MS + 1);
    const before = { ann: ann.of("d").length, di: di.of("d").length, tv: tv.of("d").length };
    for (const id of ["b", "c", "d"]) {
      vi.advanceTimersByTime(5);
      void press(game, id);
    }
    vi.advanceTimersByTime(LATE_BATCH_MS);
    expect(game.viewFor("player", "a").clue?.buzzes.map((b) => b.playerId)).toEqual(["a", "b"]);
    expect(game.viewFor("player", "d").clue?.buzzes.map((b) => b.playerId)).toEqual(["a", "b", "d"]);
    expect(game.viewFor("display").clue?.buzzes.map((b) => b.playerId)).toEqual(["a", "b", "c", "d"]);
    // Ann hears of the runner-up, Di of her own press as well, the big screen of all three: one message each.
    expect(ann.of("d").length).toBe(before.ann + 1);
    expect(di.of("d").length).toBe(before.di + 1);
    expect(tv.of("d").length).toBe(before.tv + 1);
    expect(JSON.stringify(ann.of("d").at(-1)).length).toBeLessThan(JSON.stringify(tv.of("d").at(-1)).length);
  });

  it("does not turn a press that came too late into a buzz when the buzzers open again", async () => {
    const game = room();
    phone(game, "a", 4);
    phone(game, "b", 4);
    await open(game);
    vi.advanceTimersByTime(200);
    void press(game, "a");
    vi.advanceTimersByTime(MIN_CREDIT_MS + 1);
    expect(game.state.clue?.answering).toBe("a");
    expect(await press(game, "b")).toBe(true);
    // Ann is wrong before Bob's late press has been written down: the buzzers open again.
    game.dispatch({ type: "clue/judge", correct: false }, "host:u");
    expect(game.state.clue?.stage).toBe("open");
    vi.advanceTimersByTime(LATE_BATCH_MS + 50);
    expect(game.state.clue?.stage).toBe("open");
    expect(game.state.clue?.answering).toBeNull();
  });

  it("is the whole state once more for a screen that asks, then patches again", () => {
    const game = room();
    const ann = phone(game, "a");
    game.sendState(ann.socket);
    expect(ann.of("state")).toHaveLength(2);
    game.dispatch({ type: "score/adjust", contestantId: "a", delta: 100 }, "host:u");
    const last = ann.sent.at(-1)!;
    expect(last[0]).toBe("d");
    expect(last[1]).toBe(1);
    expect(last[2]).toEqual({ scores: { a: [100] }, version: [expect.any(Number)] });
  });
});

// ---------------------------------------------------------------------------
// The page's own connection code against the real game, joined by a wire that
// turns everything into JSON and back, the way the network does.
// ---------------------------------------------------------------------------

function joined(game: LiveGame, role: "player" | "host" | "display", playerId: string | null, skew: number) {
  const handlers = new Map<string, ((...args: unknown[]) => void)[]>();
  const net = new NetStats();
  const views: GameView[] = [];
  const fx: string[] = [];
  const pressed: boolean[] = [];
  const wire = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
  const deviceClock = () => gameNow() + skew;
  const server = {
    id: `s${++n}`,
    data: { role, gameId: game.id, code: game.code, playerId, wire: GameLink.wire(), net, userId: role === "host" ? "u" : undefined, hostRole: role === "host" ? "HOST" : undefined },
    emit: (event: string, ...args: unknown[]) => {
      for (const fn of handlers.get(event) ?? []) fn(...wire(args));
    },
    disconnect: () => {},
  } as unknown as GameSocket;
  const client: LinkSocket = {
    connected: true,
    on: (event: string, fn: (...args: never[]) => void) => {
      handlers.set(event, [...(handlers.get(event) ?? []), fn as (...args: unknown[]) => void]);
    },
    emit: (event: string, ...args: unknown[]) => {
      const ack = typeof args.at(-1) === "function" ? (args.pop() as (a: unknown) => void) : null;
      const payload = wire(args[0]);
      if (event === "clock") ack?.(gameNow());
      else if (event === "h") {
        server.data.away = false;
        net.heard(gameNow(), payload);
        game.heardFrom();
      } else if (event === "a") {
        server.data.away = payload === 1;
        game.heardFrom();
      } else if (event === "state:resync") game.sendState(server);
      else if (event === "client:perf") game.perfFrom(server, payload as never);
      else if (event === "player:buzz") void Promise.resolve(playerHandlers["player:buzz"]!(game, server, payload as never)).then((a: Ack) => ack?.(wire(a)));
    },
  };
  const link = new GameLink(client, { role, clock: deviceClock, onView: (v) => views.push(v), onFx: (e) => fx.push(e.cue), onPressed: (p) => pressed.push(p) });
  // The server's probes, answered with the device's clock.
  const probe = () => net.probe(gameNow(), gameNow(), deviceClock());
  for (let i = 0; i < 3; i++) probe();
  game.attach(server);
  return { link, views, fx, pressed, server, net, probe };
}

/** The view the server would send that screen whole, as it would look after the trip. */
const fresh = (game: LiveGame, role: "player" | "host" | "display", playerId?: string) => {
  const v = JSON.parse(JSON.stringify(game.viewFor(role, playerId, false))) as GameView;
  return { ...v, serverNow: 0 };
};
const held = (v: GameView | null) => ({ ...v!, serverNow: 0 });

describe("a screen fed by patches", () => {
  it("always holds exactly the state the server would send it whole", async () => {
    const game = room({}, true);
    const ann = joined(game, "player", "a", 90_000);
    const bob = joined(game, "player", "b", -4_000_000);
    const tv = joined(game, "display", null, 12_345);
    const host = joined(game, "host", null, 0);
    const check = () => {
      expect(held(ann.link.view)).toEqual(fresh(game, "player", "a"));
      expect(held(bob.link.view)).toEqual(fresh(game, "player", "b"));
      expect(held(tv.link.view)).toEqual(fresh(game, "display"));
      expect(held(host.link.view)).toEqual(fresh(game, "host"));
    };
    vi.advanceTimersByTime(600); // the first clock readings
    check();

    await open(game);
    check();
    vi.advanceTimersByTime(180);
    void bob.link.buzz();
    vi.advanceTimersByTime(40);
    void ann.link.buzz();
    await vi.advanceTimersByTimeAsync(200);
    expect(game.state.clue?.answering).toBe("b");
    check();

    game.dispatch({ type: "clue/judge", correct: false }, "host:u");
    check();
    await vi.advanceTimersByTimeAsync(300);
    void ann.link.buzz();
    await vi.advanceTimersByTimeAsync(200);
    expect(game.state.clue?.answering).toBe("a");
    game.dispatch({ type: "clue/judge", correct: true }, "host:u");
    game.dispatch({ type: "clue/close" }, "host:u");
    check();

    // A new signature is a new drawing; a fourth player arrives with theirs.
    game.dispatch({ type: "player/signature", playerId: "a", signature: { ...ink, w: 601 }, avatar: null }, "player:a");
    game.dispatch({ type: "player/join", playerId: "d", name: "Di", signature: { ...ink }, avatar: { ...ink } }, "player:d");
    check();
    game.setHistory(host.server, true);
    game.dispatch({ type: "score/adjust", contestantId: "c", delta: -300 }, "host:u");
    expect(host.link.view?.host?.history.length).toBeGreaterThan(5);
    expect({ ...host.link.view!, serverNow: 0 }).toEqual({ ...(JSON.parse(JSON.stringify(game.viewFor("host", undefined, true))) as GameView), serverNow: 0 });
    game.setHistory(host.server, false);

    game.dispatch({ type: "final/start" }, "host:u");
    game.dispatch({ type: "player/finalWager", playerId: "a", amount: 50 }, "player:a");
    game.dispatch({ type: "final/showClue" }, "host:u");
    game.dispatch({ type: "final/startTimer" }, "host:u");
    game.dispatch({ type: "player/finalAnswer", playerId: "a", drawing: { ...ink, h: 241 }, typed: "fin" }, "player:a");
    check();
    game.dispatch({ type: "final/close" }, "host:u");
    game.dispatch({ type: "final/revealAll" }, "host:u");
    check();

    // Every screen got the state whole exactly once.
    for (const s of [ann, bob, tv, host]) expect(s.link.stats).toMatchObject({ states: 1, resyncs: 0 });
    expect(ann.link.stats.patches).toBeGreaterThan(10);
  });

  it("keeps a drawing as the very same object from one patch to the next", async () => {
    const game = room({}, true);
    const tv = joined(game, "display", null, 0);
    const before = tv.link.view!.players[0].signature;
    expect(before?.strokes).toHaveLength(1);
    game.dispatch({ type: "score/adjust", contestantId: "a", delta: 100 }, "host:u");
    game.dispatch({ type: "score/adjust", contestantId: "b", delta: 100 }, "host:u");
    expect(tv.link.view!.scores.a).toBe(100);
    expect(tv.link.view!.players[0].signature).toBe(before);
  });

  it("lights at the agreed moment on its own clock, before the state says so", async () => {
    const game = room();
    const ann = joined(game, "player", "a", 7_000_000);
    const tv = joined(game, "display", null, -250_000);
    vi.advanceTimersByTime(600);
    const started = gameNow();
    // Cut the state off for a while, as a stalled link would: only the advance notice got through.
    const emit = (ann.server as unknown as { emit: (...a: unknown[]) => void }).emit;
    const tvEmit = (tv.server as unknown as { emit: (...a: unknown[]) => void }).emit;
    const stalled: unknown[][] = [];
    const stall = (real: (...a: unknown[]) => void) => (event: unknown, ...args: unknown[]) => (event === "d" || event === "fx" ? stalled.push([real, event, ...args]) : real(event, ...args));
    (ann.server as unknown as { emit: unknown }).emit = stall(emit);
    (tv.server as unknown as { emit: unknown }).emit = stall(tvEmit);

    void game.openBuzzers("host:u");
    vi.advanceTimersByTime(OPEN_DELAY_MIN_MS - 1);
    expect(ann.link.view?.clue?.stage).toBe("reading");
    vi.advanceTimersByTime(2);
    expect(game.state.clue?.stage).toBe("open");
    // No state has arrived, and both screens show the buzzers open, as of the agreed moment.
    expect(stalled.length).toBeGreaterThan(0);
    expect(ann.link.view?.clue).toMatchObject({ stage: "open", openedAt: started + OPEN_DELAY_MIN_MS });
    expect(ann.link.view?.me?.canBuzz).toBe(true);
    expect(tv.link.view?.clue?.stage).toBe("open");
    // The big screen played the opening itself...
    expect(tv.fx).toEqual(["buzzersOpen"]);

    // ...and a press made now is good, though the phone's state still says "reading".
    void ann.link.buzz();
    await vi.advanceTimersByTimeAsync(100);
    expect(game.state.clue?.answering).toBe("a");

    // The stalled messages land: nothing is played twice, and the screens hold the real state.
    for (const [real, ...args] of stalled) (real as (...a: unknown[]) => void)(...args);
    expect(tv.fx.filter((c) => c === "buzzersOpen")).toHaveLength(1);
    expect(held(ann.link.view)).toEqual(fresh(game, "player", "a"));
    expect(held(tv.link.view)).toEqual(fresh(game, "display"));
  });

  it("lets the phone that lost the race press again when the answer was wrong", async () => {
    const game = room();
    const ann = joined(game, "player", "a", 60_000);
    const bob = joined(game, "player", "b", -9_000);
    vi.advanceTimersByTime(600);
    await open(game);
    vi.advanceTimersByTime(180);
    void ann.link.buzz();
    void bob.link.buzz();
    await vi.advanceTimersByTimeAsync(150);
    expect(game.state.clue?.answering).toBe("a");
    expect(bob.pressed).toEqual([true, false]);
    game.dispatch({ type: "clue/judge", correct: false }, "host:u");
    await vi.advanceTimersByTimeAsync(300);
    void bob.link.buzz();
    // (With nobody left to wait for, he is in before the next line runs.)
    expect(bob.pressed).toEqual([true, false, true, false]);
    await vi.advanceTimersByTimeAsync(5);
    // Decided at once: Ann has had her turn, and nobody else is connected.
    expect(game.state.clue?.answering).toBe("b");
  });

  it("stops a hidden phone from holding up the room, by that phone's own word", async () => {
    const game = room();
    const ann = joined(game, "player", "a", 0);
    const bob = joined(game, "player", "b", 3_000);
    // Bob's link is slow, by the server's own measure.
    for (let i = 0; i < 8; i++) bob.net.probe(gameNow() - 200, gameNow(), gameNow() + 3_000 - 100);
    vi.advanceTimersByTime(600);
    bob.link.setHidden(true);
    expect(bob.server.data.away).toBe(true);
    await open(game);
    vi.advanceTimersByTime(180);
    void ann.link.buzz();
    await vi.advanceTimersByTimeAsync(2);
    expect(game.state.clue?.answering).toBe("a");
    // Back in his hand: the server is told, and he is waited for again.
    bob.link.setHidden(false);
    expect(bob.server.data.away).toBe(false);
  });

  it("tells the server how the clue went on its side", async () => {
    const game = room();
    const ann = joined(game, "player", "a", 5_000);
    vi.advanceTimersByTime(600);
    await open(game);
    vi.advanceTimersByTime(220);
    void ann.link.buzz();
    await vi.advanceTimersByTimeAsync(50);
    game.dispatch({ type: "clue/judge", correct: true }, "host:u");
    expect(ann.server.data.perf).toMatchObject({ openLag: 0, ack: 0, result: 0 });
    const diag = game.diagView();
    expect(diag.decisions).toEqual([expect.objectContaining({ winner: "a", held: 1, stamped: 1, waitMs: 0 })]);
    expect(diag.screens[0]).toMatchObject({ role: "player", playerId: "a", wire: 3, clockErr: 0 });
  });
});

describe("the detailed record of a race", () => {
  const of = (ev: string) => detail.lines.filter((l) => l[0] === ev).map((l) => l[1]);
  type Shown = { p?: string; name?: string; dev?: string; rtt?: number; wire?: number; role?: string };

  it("counts a race as on from the opening being planned until someone is in, and again for a wrong answer", async () => {
    const game = room();
    phone(game, "a");
    phone(game, "b");
    // The clue is being read and nothing is planned: what can wait need not.
    expect(game.racing).toBe(false);
    const opened = game.openBuzzers("host:u");
    expect(game.racing).toBe(true);
    vi.advanceTimersByTime(OPEN_DELAY_MIN_MS + 1);
    await opened;
    expect(game.racing).toBe(true);
    game.dispatch({ type: "game/pause", paused: true }, "host:u");
    expect(game.racing).toBe(false);
    game.dispatch({ type: "game/pause", paused: false }, "host:u");
    expect(game.racing).toBe(true);
    void press(game, "a");
    vi.advanceTimersByTime(200);
    expect(game.state.clue?.answering).toBe("a");
    expect(game.racing).toBe(false);
    // The wrong answer is a moment from taking effect: on again, and on after it.
    void game.ruleWrong({ type: "clue/judge", correct: false }, "host:u");
    expect(game.racing).toBe(true);
    vi.advanceTimersByTime(REOPEN_LEAD_MAX_MS);
    expect(game.state.clue?.stage).toBe("open");
    expect(game.racing).toBe(true);
    game.dispatch({ type: "clue/reveal" }, "host:u");
    expect(game.racing).toBe(false);
  });

  it("writes down the opening: how far ahead the screens were told, and every screen's link", async () => {
    const game = room();
    const ann = phone(game, "a", 40);
    ann.socket.data.device = "iPhone Safari";
    phone(game, "b", 10, 2);
    screen(game, { role: "display" }, 20);
    const at = await open(game);
    const [o] = of("buzz.open");
    expect(of("buzz.open")).toHaveLength(1);
    expect(o).toMatchObject({ game: "ABCDE", clue: game.state.clue!.id, race: 1, openedAt: at, noticeMs: OPEN_DELAY_MIN_MS });
    expect(o.lateMs).toBeGreaterThanOrEqual(0);
    const screens = o.screens as Shown[];
    expect(screens).toHaveLength(3);
    expect(screens.find((x) => x.p === "a")).toMatchObject({ role: "player", name: "Ann", dev: "iPhone Safari", rtt: 40, wire: 3 });
    expect(screens.find((x) => x.p === "b")).toMatchObject({ name: "Bob", wire: 2 });
    expect(screens.find((x) => x.role === "display")).toMatchObject({ rtt: 20 });
    // Nothing more for the same opening, whatever else changes.
    game.dispatch({ type: "announce", text: "hello" }, "host:u");
    expect(of("buzz.open")).toHaveLength(1);
  });

  it("writes down the decision: every press, when it was made and when it came, and who was still out", async () => {
    const game = room();
    const ann = phone(game, "a", 40);
    const bob = phone(game, "b", 10);
    phone(game, "c", 10);
    const at = await open(game);
    vi.advanceTimersByTime(200);
    // Bob says "still not pressed" a few times, 12 ms apart, then presses; Ann's press was made first and lands after.
    for (let i = 0; i < 3; i++) {
      bob.net.heard(gameNow(), gameNow() - 5);
      vi.advanceTimersByTime(12);
    }
    void press(game, "b", 4);
    vi.advanceTimersByTime(10);
    void press(game, "a", 30);
    vi.advanceTimersByTime(400);
    expect(game.state.clue?.answering).toBe("a");
    const [d] = of("buzz.detail");
    expect(of("buzz.detail")).toHaveLength(1);
    expect(d).toMatchObject({ game: "ABCDE", clue: game.state.clue!.id, race: 1, openedAt: at, winner: "a", limitMs: game.state.settings.buzzMaxWaitMs });
    // Cy never said a word, so the decision gave Cy the whole allowance and then gave up.
    expect(d.why).toBe("allowance");
    const presses = d.presses as { p: string; name: string; atMs: number; arrivedMs: number; datedBackMs: number; stamped: boolean; counted: boolean; rtt: number; beats?: { n: number; gap: number } }[];
    expect(presses.map((x) => x.p)).toEqual(["a", "b"]);
    expect(presses[0]).toMatchObject({ name: "Ann", datedBackMs: 30, stamped: true, counted: true, rtt: 40 });
    expect(presses[0].arrivedMs - presses[0].atMs).toBe(30);
    expect(presses[1].atMs).toBeGreaterThan(presses[0].atMs);
    expect(presses[1].beats).toMatchObject({ n: 3, gap: 12 });
    const out = d.out as { p: string; quietMs: number | null }[];
    expect(out).toEqual([expect.objectContaining({ p: "c", name: "Cy", quietMs: null })]);
    expect(d.idle).toEqual([]);
    expect(d.decidedMs).toBeGreaterThanOrEqual(presses[0].arrivedMs);
    void ann;
  });

  it("says what the decision waited for, and which phones it did not have to think of", async () => {
    // Heard from: Bob said "still not pressed" after Ann's press was made, so there was nothing to wait for.
    const game = room();
    phone(game, "a");
    const bob = phone(game, "b");
    const cy = phone(game, "c");
    cy.socket.data.away = true;
    const at = await open(game);
    vi.advanceTimersByTime(200);
    void press(game, "a");
    vi.advanceTimersByTime(20);
    bob.net.heard(gameNow(), gameNow());
    game.heardFrom();
    expect(game.state.clue?.answering).toBe("a");
    const [d] = of("buzz.detail");
    expect(d.why).toBe("heard");
    const pressedMs = (d.presses as { atMs: number }[])[0].atMs;
    expect(d.decidedMs).toBe(pressedMs + 20);
    const out = d.out as { p: string; quietMs: number }[];
    expect(out.map((x) => x.p)).toEqual(["b"]);
    // Bob is known not to have pressed up to a moment at or after Ann's press, and no later than his message.
    expect(out[0].quietMs).toBeGreaterThanOrEqual(pressedMs);
    expect(out[0].quietMs).toBeLessThanOrEqual(pressedMs + 20);
    // Cy's page was hidden: not waited for, and listed apart.
    expect(d.idle).toEqual([expect.objectContaining({ p: "c", why: "hidden" })]);
    expect(at).toBe(d.openedAt);

    // The host's limit: Bob's link is bad enough that its allowance is longer than the host will wait.
    detail.lines.length = 0;
    const strict = room({ buzzMaxWaitMs: 40 });
    phone(strict, "a");
    phone(strict, "b", 400);
    await open(strict);
    vi.advanceTimersByTime(200);
    void press(strict, "a");
    vi.advanceTimersByTime(39);
    expect(strict.state.clue?.stage).toBe("open");
    vi.advanceTimersByTime(2);
    expect(strict.state.clue?.answering).toBe("a");
    expect(of("buzz.detail")[0]).toMatchObject({ why: "limit", limitMs: 40 });

    // Nobody else in the room: decided on the spot.
    detail.lines.length = 0;
    const alone = room();
    phone(alone, "a");
    await open(alone);
    void press(alone, "a");
    expect(alone.state.clue?.answering).toBe("a");
    expect(of("buzz.detail")[0]).toMatchObject({ why: "nobody out", out: [], idle: [] });
    expect((of("buzz.detail")[0].presses as { atMs: number }[])[0].atMs).toBe(of("buzz.detail")[0].decidedMs);
  });

  it("still writes the decision down with latency-fair buzzing off: the first press to arrive", async () => {
    const game = room({ fairBuzz: false });
    phone(game, "a");
    phone(game, "b");
    await open(game);
    vi.advanceTimersByTime(150);
    void press(game, "b", 30);
    expect(game.state.clue?.answering).toBe("b");
    void press(game, "a", 90);
    const lines = of("buzz.detail");
    expect(lines).toHaveLength(1);
    const ms = gameNow() - game.state.clue!.openedAt!;
    // No dating back: the press counts from when it arrived, whatever the phone says.
    expect(lines[0]).toMatchObject({ why: "first to arrive", winner: "b", decidedMs: ms, presses: [expect.objectContaining({ p: "b", atMs: ms, arrivedMs: ms, datedBackMs: 0, stamped: false, counted: true })] });
    expect(lines[0].idle).toEqual([expect.objectContaining({ p: "a", why: "not asked" })]);
    // A press that was too early is not a decision.
    detail.lines.length = 0;
    const early = room({ fairBuzz: false });
    phone(early, "a");
    void press(early, "a");
    expect(of("buzz.detail")).toHaveLength(0);
  });

  it("does not call it a race for ever: buzzers left open, or an opening that is still seconds away", async () => {
    const game = room();
    phone(game, "a");
    await open(game);
    vi.advanceTimersByTime(RACE_OPEN_MS - 100);
    expect(game.racing).toBe(true);
    vi.advanceTimersByTime(200);
    expect(game.state.clue?.stage).toBe("open");
    expect(game.racing).toBe(false);
    // A press all that time later is a race again while it is being decided.
    const b = phone(game, "b", 300);
    void press(game, "a");
    expect(game.racing).toBe(true);
    vi.advanceTimersByTime(400);
    expect(game.state.clue?.answering).toBe("a");
    expect(game.racing).toBe(false);
    void b;

    // A clue that opens by itself tells the screens the instant from the start, seconds ahead.
    const auto = room({ autoUnlock: true });
    phone(auto, "a");
    auto.dispatch({ type: "clue/close" }, "host:u");
    const long = auto.state.board.rounds[0].categories[1].clues[0].id;
    auto.dispatch({ type: "clue/edit", clueId: long, text: "a good many words to read aloud ".repeat(8) }, "host:u");
    auto.dispatch({ type: "clue/open", clueId: long }, "host:u");
    const at = auto.state.clue!.autoUnlockAt!;
    expect(at - gameNow()).toBeGreaterThan(RACE_AHEAD_MS + 500);
    expect(auto.racing).toBe(false);
    vi.advanceTimersByTime(at - gameNow() - RACE_AHEAD_MS + 100);
    expect(auto.racing).toBe(true);
  });

  it("writes down the second race as its own, with the notice it was given", async () => {
    const game = room();
    phone(game, "a");
    phone(game, "b");
    await open(game);
    void press(game, "a");
    vi.advanceTimersByTime(200);
    void game.ruleWrong({ type: "clue/judge", correct: false }, "host:u");
    vi.advanceTimersByTime(REOPEN_LEAD_MAX_MS);
    const opens = of("buzz.open");
    expect(opens.map((o) => o.race)).toEqual([1, 2]);
    expect(opens[1].noticeMs).toBe(REOPEN_LEAD_MIN_MS);
    void press(game, "b");
    vi.advanceTimersByTime(300);
    expect(of("buzz.detail").map((x) => [x.race, x.winner])).toEqual([[1, "a"], [2, "b"]]);
  });

  it("takes a screen's own record of a clue: only for a clue that was up, and only so many", async () => {
    const game = room();
    const ann = phone(game, "a", 30);
    const bob = phone(game, "b", 10);
    ann.socket.data.device = "Android Chrome";
    const clue = game.state.clue!.id;
    await open(game);
    void press(game, "a");
    vi.advanceTimersByTime(300);
    game.dispatch({ type: "clue/judge", correct: true }, "host:u");
    expect(game.racing).toBe(false);
    expect(game.detailFrom(ann.socket, { clue, t0: 5, ev: [[0, "state", "reading"]] })).toBe(true);
    expect(of("clue.detail")).toEqual([expect.objectContaining({ game: "ABCDE", role: "player", p: "a", name: "Ann", dev: "Android Chrome", serverRtt: 30, clue, steps: [[0, "state", "reading"]] })]);
    expect(of("clue.detail")[0].inRace).toBeUndefined();
    // For a clue that never was: taken without a word and not written.
    for (let i = 0; i < 30; i++) expect(game.detailFrom(ann.socket, { clue: `x${i}`, t0: 5, ev: [] })).toBe(true);
    expect(of("clue.detail")).toHaveLength(1);
    // One longer than a real one can be: the same.
    game.detailFrom(ann.socket, { clue, t0: 5, ev: Array.from({ length: 160 }, (_, i) => [i, "x".repeat(24), "y".repeat(24), "z".repeat(24)]) });
    expect(of("clue.detail")).toHaveLength(1);
    // A page that sends one over and over: the game takes a clue's share (a record a screen, two screens, and four to spare) and no more,
    for (let i = 0; i < 300; i++) game.detailFrom(ann.socket, { clue, t0: 5, ev: [] });
    expect(of("clue.detail")).toHaveLength(6);
    // whoever sends them: connecting again gets it no further.
    const again = phone(game, "a", 30);
    for (let i = 0; i < 300; i++) game.detailFrom(again.socket, { clue, t0: 5, ev: [] });
    game.detailFrom(bob.socket, { clue, t0: 6, ev: [] });
    expect(of("clue.detail")).toHaveLength(6);
    // The next clue brings the next share, and one screen cannot have all of it for ever.
    game.dispatch({ type: "clue/close" }, "host:u");
    const next = game.state.board!.rounds[0].categories[1].clues[0].id;
    game.dispatch({ type: "clue/open", clueId: next }, "host:u");
    expect(game.state.clue?.id).toBe(next);
    game.detailFrom(bob.socket, { clue: next, t0: 7, ev: [] });
    expect(of("clue.detail")).toHaveLength(7);
    for (let i = 0; i < 300; i++) game.detailFrom(ann.socket, { clue: next, t0: 7, ev: [] });
    expect(of("clue.detail").filter((d) => d.clue === next && d.p === "a")).toHaveLength(3);
  });
});

