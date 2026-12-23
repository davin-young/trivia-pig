/**
 * Buzzer benchmark: how fast, how fair and how small, against a running server.
 *
 *   BASE_URL=http://localhost:3000 npx tsx scripts/bench-buzz.ts
 *
 * It signs in as the seeded demo user, starts a game, and connects a host, a big screen and
 * PLAYERS phones. Every phone has its own clock (minutes apart from the others) and its own
 * slow link: each message is held back by a delay drawn for that phone, in both directions.
 * The phones run the page's own connection code (src/client/gameLink.ts).
 *
 * Then it plays CLUES clues. On each, some phones "see" the buzzers open and press after a
 * human reaction time. The script knows the true moment of every press, so it can score:
 *
 *   fairness   did the phone that was really pressed first get in? If not, by how much was it robbed?
 *   speed      press -> that phone knows the result; how much of that the server added
 *   in step    how far apart the screens were when they showed "buzzers open"
 *   size       bytes on the wire per message and per clue, by kind of screen
 *
 * Options (environment):
 *   PLAYERS=14  CLUES=40  SEED=1
 *   NET=lan|wifi|mixed|bad     the room's links (default mixed)
 *   LEGACY=1                   phones behave like before patches / clock reading (for a baseline)
 *   MAX_WAIT=150               the game's "longest wait for a slow phone" setting, in ms
 *   AWAY=3                     this many of the phones have their page hidden (connected, nobody pressing)
 *   WRONG=0.5                  this share of first answers is ruled wrong, and the others race again
 *   OUT=file.json              also write the numbers as JSON
 *
 * Limits, so a run can fail (each is checked only when set):
 *   MIN_FAIR_PCT=85            the phone pressed first must have got in at least this often
 *   MAX_PHONE_BYTES=4000       bytes sent to one phone per clue
 *   MAX_SERVER_ADDED_P50=90    ms between the winning press arriving and the server saying so (median)
 *   MAX_OPEN_SPREAD_P90=60     ms between the first and the last phone showing the buzzers open (p90)
 *   MAX_AGAIN_SPREAD_P50=15    the same after a wrong answer, when the buzzers open again: the median,
 *                              which one stall of the machine does not move (needs WRONG)
 */
import { writeFileSync } from "node:fs";
import { io, type Socket } from "socket.io-client";
import { GameLink, type LinkSocket } from "../src/client/gameLink";
import type { GameView } from "../src/engine/views";
import { DEMO_TITLE } from "../src/shared/demoBoard";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const EMAIL = process.env.SEED_EMAIL ?? "demo@example.com";
const PASSWORD = process.env.SEED_PASSWORD ?? "demo1234";
const PLAYERS = Number(process.env.PLAYERS ?? 14);
const CLUES = Number(process.env.CLUES ?? 40);
const NET = (process.env.NET ?? "mixed") as keyof typeof ROOMS;
const LEGACY = process.env.LEGACY === "1";
const SEED = Number(process.env.SEED ?? 1);
/** This many of the phones have their page hidden (locked, or in another app): connected, but nobody can press on them. */
const AWAY = Number(process.env.AWAY ?? 0);
/** This share of the first answers is ruled wrong: the buzzers open again and the other phones race a second time. */
const WRONG = Number(process.env.WRONG ?? 0);
/** The host's "longest wait for a slow phone" setting, when the run should try another value. */
const MAX_WAIT = process.env.MAX_WAIT === undefined ? undefined : Number(process.env.MAX_WAIT);

// ------------------------------------------------------------------ chance, repeatable

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry(SEED);
const between = (lo: number, hi: number, r = rnd) => lo + r() * (hi - lo);
const bell = (r = rnd) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
const exp = (mean: number, r = rnd) => -mean * Math.log(1 - r());

// ------------------------------------------------------------------ links

/**
 * One-way delay of one phone's link: a floor, everyday jitter, and now and then a stall.
 * A stall is a stretch of time in which nothing gets through (a Wi-Fi retry, a radio handing
 * over): it comes every so many seconds whatever is being sent, so a screen that sends more
 * messages is not stalled more often.
 */
interface LinkShape {
  kind: string;
  base: number;
  jitter: number;
  /** A stall about this often (ms between them, on average), lasting between these two (ms). */
  stallEvery: number;
  stall: [number, number];
}
const SHAPES = {
  lan: (): LinkShape => ({ kind: "lan", base: between(1, 6), jitter: 1.5, stallEvery: 30_000, stall: [20, 60] }),
  wifi: (): LinkShape => ({ kind: "wifi", base: between(4, 22), jitter: 7, stallEvery: 6_000, stall: [50, 160] }),
  cell: (): LinkShape => ({ kind: "cell", base: between(28, 70), jitter: 14, stallEvery: 4_000, stall: [90, 260] }),
  far: (): LinkShape => ({ kind: "far", base: between(60, 110), jitter: 9, stallEvery: 8_000, stall: [80, 200] }),
};
const ROOMS = {
  lan: () => SHAPES.lan(),
  wifi: () => SHAPES.wifi(),
  mixed: () => {
    const r = rnd();
    return r < 0.65 ? SHAPES.wifi() : r < 0.87 ? SHAPES.cell() : SHAPES.far();
  },
  bad: () => (rnd() < 0.6 ? SHAPES.cell() : SHAPES.far()),
};

const perfNow = () => performance.timeOrigin + performance.now();

/** A socket behind a slow link. Messages keep their order in each direction, like the real thing. */
class SlowLink implements LinkSocket {
  /** The delay of the message being handed over right now, and of the last one sent. */
  curDown = 0;
  lastUp = 0;
  private r: () => number;
  constructor(
    readonly s: Socket,
    readonly shape: LinkShape | null,
    seed: number,
  ) {
    this.r = mulberry(seed);
  }
  /** Each direction stalls on its own: when the next stall starts, and when the one in progress ends. */
  private stalls = new Map<unknown, { next: number; until: number }>();
  /** When a message sent now gets there: after any stall in progress, then the link's delay. */
  private arrival(q: unknown, now: number): number {
    const sh = this.shape!;
    let st = this.stalls.get(q);
    if (!st) this.stalls.set(q, (st = { next: now + exp(sh.stallEvery, this.r), until: 0 }));
    while (st.next <= now) {
      st.until = st.next + between(sh.stall[0], sh.stall[1], this.r);
      st.next = st.until + exp(sh.stallEvery, this.r);
    }
    return Math.max(now, st.until) + sh.base + exp(sh.jitter, this.r);
  }
  /** Hand `fn` over after this link's delay, never before anything queued ahead of it. */
  private queue(q: { at: number; run: () => void }[], fn: (delay: number) => void): number {
    const now = performance.now();
    const at = Math.max(q.length ? q[q.length - 1].at : 0, this.arrival(q, now));
    q.push({ at, run: () => fn(at - now) });
    if (q.length === 1) this.drain(q);
    return at - now;
  }
  private drain(q: { at: number; run: () => void }[]) {
    setTimeout(
      () => {
        while (q.length && q[0].at <= performance.now() + 0.5) q.shift()!.run();
        if (q.length) this.drain(q);
      },
      Math.max(0, q[0].at - performance.now()),
    );
  }
  private downQ: { at: number; run: () => void }[] = [];
  private upQ: { at: number; run: () => void }[] = [];
  private down(fn: () => void) {
    if (!this.shape) return fn();
    this.queue(this.downQ, (d) => {
      this.curDown = d;
      fn();
    });
  }
  private up(fn: () => void) {
    if (!this.shape) return fn();
    this.lastUp = this.queue(this.upQ, () => fn());
  }
  get connected() {
    return this.s.connected;
  }
  on(event: string, fn: (...args: never[]) => void) {
    const call = fn as (...args: unknown[]) => void;
    if (event === "connect" || event === "disconnect") return this.s.on(event, call);
    return this.s.on(event, (...args: unknown[]) => {
      // The server wants an answer (its round-trip probe): the answer travels the slow way back.
      const last = args[args.length - 1];
      if (typeof last === "function") args[args.length - 1] = (...a: unknown[]) => this.up(() => (last as (...x: unknown[]) => void)(...a));
      this.down(() => call(...args));
    });
  }
  emit(event: string, ...args: unknown[]) {
    const last = args[args.length - 1];
    if (typeof last === "function") args[args.length - 1] = (...a: unknown[]) => this.down(() => (last as (...x: unknown[]) => void)(...a));
    this.up(() => this.s.emit(event, ...args));
    return this;
  }
}

// ------------------------------------------------------------------ bytes

type Tally = Map<string, { n: number; bytes: number; max: number }>;
const bytes: Record<"player" | "host" | "display", { in: Tally; out: Tally }> = {
  player: { in: new Map(), out: new Map() },
  host: { in: new Map(), out: new Map() },
  display: { in: new Map(), out: new Map() },
};
let counting = false;
const nameOf = (data: unknown) => {
  if (typeof data !== "string") return "binary";
  const m = /^(\d)\d*(\["([^"]+)")?/.exec(data.slice(0, 60));
  if (!m) return "other";
  if (m[1] === "3") return "ack";
  if (m[1] === "0" || m[1] === "1") return "connect";
  return m[3] ?? "other";
};
function add(t: Tally, name: string, n: number) {
  const e = t.get(name) ?? { n: 0, bytes: 0, max: 0 };
  e.n++;
  e.bytes += n;
  e.max = Math.max(e.max, n);
  t.set(name, e);
}
/** Count every message of this socket as the bytes of its WebSocket text (the Engine.IO type digit included). */
function countBytes(s: Socket, role: "player" | "host" | "display") {
  s.io.on("open", () => {
    const engine = s.io.engine;
    engine.on("packet", (p: { type: string; data?: unknown }) => {
      if (counting && p.type === "message") add(bytes[role].in, nameOf(p.data), Buffer.byteLength(String(p.data)) + 1);
    });
    engine.on("packetCreate", (p: { type: string; data?: unknown }) => {
      if (counting && p.type === "message") add(bytes[role].out, nameOf(p.data), Buffer.byteLength(String(p.data)) + 1);
    });
  });
}

// ------------------------------------------------------------------ screens

interface Screen {
  role: "player" | "host" | "display";
  name: string;
  link: GameLink;
  slow: SlowLink;
  s: Socket;
  view: GameView | null;
  until: (pred: (v: GameView) => boolean, label: string, ms?: number) => Promise<GameView>;
  emit: (ev: string, payload: unknown) => Promise<{ ok: boolean; error?: string; data?: unknown }>;
  onView: ((v: GameView) => void) | null;
  playerId?: string;
}

function connect(role: Screen["role"], name: string, code: string, shape: LinkShape | null, cookie?: string): Screen {
  const s = io(BASE, { path: "/socket.io", transports: ["websocket"], auth: { role, code, wire: GameLink.wire(LEGACY) }, extraHeaders: cookie ? { cookie } : undefined });
  countBytes(s, role);
  const slow = new SlowLink(s, shape, Math.floor(rnd() * 2 ** 31));
  const waiters: [(v: GameView) => boolean, (v: GameView) => void][] = [];
  // Every device has its own idea of the time, minutes apart.
  const skew = role === "host" ? 0 : between(-600_000, 600_000);
  const screen: Screen = {
    role,
    name,
    slow,
    s,
    view: null,
    onView: null,
    link: null as unknown as GameLink,
    until: (pred, label, ms = 8000) =>
      new Promise<GameView>((resolve, reject) => {
        if (screen.view && pred(screen.view)) return resolve(screen.view);
        const t = setTimeout(() => reject(new Error(`${name}: timeout waiting for ${label}`)), ms);
        waiters.push([pred, (v) => (clearTimeout(t), resolve(v))]);
      }),
    // Everything but the buzz goes straight to the server: only the timing of buzzing is under test.
    emit: (ev, payload) => new Promise((resolve) => s.emit(ev, payload, resolve)),
  };
  screen.link = new GameLink(slow, {
    role,
    legacy: LEGACY,
    clock: () => perfNow() + skew,
    onView: (v) => {
      screen.view = v;
      screen.onView?.(v);
      for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i][0](v)) waiters.splice(i, 1)[0][1](v);
    },
  });
  return screen;
}

function squiggle(w: number, h: number, strokes: number, points: number) {
  return {
    v: 1 as const,
    w,
    h,
    strokes: Array.from({ length: strokes }, () => ({
      c: "#ffd23f",
      s: 10,
      p: Array.from({ length: points }, () => [Math.round(between(5, w - 5)), Math.round(between(5, h - 5)), Math.round(between(0.3, 0.9) * 100) / 100]),
    })),
  };
}

// ------------------------------------------------------------------ numbers

const sorted = (a: number[]) => [...a].sort((x, y) => x - y);
const pct = (a: number[], p: number) => (a.length ? sorted(a)[Math.min(a.length - 1, Math.floor((p / 100) * a.length))] : NaN);
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const f = (n: number, d = 0) => (Number.isFinite(n) ? n.toFixed(d) : "-");
const line = (label: string, a: number[]) => `${label.padEnd(44)} median ${f(pct(a, 50)).padStart(5)}   p90 ${f(pct(a, 90)).padStart(5)}   worst ${f(Math.max(...a)).padStart(5)}   (n=${a.length})`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api(path: string, init: RequestInit & { cookie?: string } = {}) {
  return fetch(BASE + path, { ...init, headers: { "content-type": "application/json", ...(init.cookie ? { cookie: init.cookie } : {}) }, redirect: "manual" });
}

// ------------------------------------------------------------------ the game

async function main() {
  console.log(`Buzzer benchmark against ${BASE}: ${PLAYERS} phones${AWAY ? ` (${AWAY} with the page hidden)` : ""}, ${CLUES} clues, room "${NET}"${LEGACY ? ", phones as before the update" : ""}, seed ${SEED}`);
  const login = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
  if (!login.ok) throw new Error(`could not sign in as ${EMAIL} (${login.status})`);
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  const boards = await (await api("/api/boards", { cookie })).json();
  const board = boards.boards.find((b: { title: string }) => b.title === DEMO_TITLE) ?? boards.boards[0];
  if (!board) throw new Error("the account has no board to play");
  const created = await api("/api/games", { method: "POST", cookie, body: JSON.stringify({ boardId: board.id, settings: { startCountdownSec: 0, answerTimerSec: 0, lobbyGame: false, ...(MAX_WAIT === undefined ? {} : { buzzMaxWaitMs: MAX_WAIT }) } }) });
  const game = await created.json();
  if (!created.ok) throw new Error(`could not start a game: ${JSON.stringify(game)}`);

  const host = connect("host", "host", game.code, null, cookie);
  const display = connect("display", "big screen", game.code, SHAPES.lan());
  const phones = Array.from({ length: PLAYERS }, (_, i) => connect("player", `P${String(i + 1).padStart(2, "0")}`, game.code, ROOMS[NET]()));
  await host.until((v) => v.phase === "lobby", "lobby");
  for (const p of phones) {
    const j = await p.emit("player:join", { name: p.name, signature: squiggle(600, 240, 3, 36), avatar: squiggle(300, 300, 4, 30) });
    if (!j.ok) throw new Error(`${p.name} could not join: ${j.error}`);
    await p.until((v) => !!v.me, "joined");
    p.playerId = p.view!.me!.playerId;
  }
  await host.until((v) => v.players.length === PLAYERS, "everyone in");
  const away = new Set(phones.slice(0, AWAY));
  for (const p of away) p.link.setHidden(true);
  const playing = phones.filter((p) => !away.has(p));
  const kinds = new Map<string, { phones: number; first: number; won: number }>();
  for (const p of playing) {
    const k = kinds.get(p.slow.shape!.kind) ?? { phones: 0, first: 0, won: 0 };
    k.phones++;
    kinds.set(p.slow.shape!.kind, k);
  }
  await sleep(1500); // let the first clock readings and round-trip probes land
  const act = async (action: Record<string, unknown>) => {
    const r = await host.emit("host:action", { action });
    if (!r.ok) throw new Error(`host ${String(action.type)}: ${r.error}`);
  };
  await act({ type: "game/start", now: true });
  const hv = await host.until((v) => v.phase === "board", "board");
  const dd = new Set(Object.values(hv.host?.dailyDoubles ?? {}).flat());
  const all = hv.board!.categories.flatMap((c) => c.clues.map((x) => x.id)).filter((id) => !dd.has(id));
  const screens = [host, display, ...phones];

  const results: {
    fair: boolean;
    contested: boolean;
    robbedMs: number;
    winnerTotal: number;
    winnerServer: number;
    othersKnow: number[];
    openLag: number[];
    openSpread: number;
    hostLag: number;
    displayLag: number;
    pressers: number;
  }[] = [];
  let ignored = 0;
  /** Second races, after a wrong answer. `share`: the wins each kind of link would have if every phone in a race stood the same chance. */
  const again: { fair: boolean; robbedMs: number; lag: number[]; spread: number }[] = [];
  const againKinds = new Map<string, { share: number; first: number; won: number }>([...kinds.keys()].map((k) => [k, { share: 0, first: 0, won: 0 }]));

  counting = true;
  for (let k = 0; k < CLUES; k++) {
    if (k > 0 && k % all.length === 0) await act({ type: "board/resetUsed" });
    const clueId = all[k % all.length];
    const seenOpen = new Map<Screen, number>();
    const pressAt = new Map<Screen, number>();
    const upOf = new Map<Screen, number>();
    const knewAt = new Map<Screen, { at: number; down: number }>();
    const going = playing.filter(() => rnd() < 0.7);
    if (going.length < 2) going.push(...playing.filter((p) => !going.includes(p)).slice(0, 2 - going.length));
    const reaction = new Map(going.map((p) => [p, Math.max(110, 255 + 45 * bell())]));
    for (const sc of screens) {
      sc.onView = (v) => {
        const c = v.clue;
        if (!c || c.id !== clueId) return;
        if ((c.stage === "open" || c.stage === "answering") && !seenOpen.has(sc)) {
          seenOpen.set(sc, perfNow());
          const r = reaction.get(sc);
          if (r !== undefined)
            setTimeout(() => {
              pressAt.set(sc, perfNow());
              void sc.link.buzz().then((a) => {
                if (!a.ok || !a.data?.accepted) ignored++;
              });
              upOf.set(sc, sc.slow.lastUp);
            }, r);
        }
        if (c.answering && !knewAt.has(sc)) knewAt.set(sc, { at: perfNow(), down: sc.slow.curDown });
      };
    }
    await act({ type: "clue/open", clueId });
    await Promise.all(screens.map((sc) => sc.until((v) => v.clue?.id === clueId && v.clue.stage === "reading", "clue on screen")));
    await sleep(between(700, 1300)); // the host reads it out
    await act({ type: "buzzers/unlock" });
    const answered = await host.until((v) => v.clue?.id === clueId && !!v.clue.answering, "someone in", 10_000);
    // Let every press land and every screen hear the result.
    await sleep(700);
    const opened = host.view!.clue!.openedAt ?? answered.clue!.openedAt!;
    const winner = phones.find((p) => p.playerId === answered.clue!.answering)!;
    const pressed = going.filter((p) => pressAt.has(p)).sort((a, b) => pressAt.get(a)! - pressAt.get(b)!);
    const truth = pressed[0];
    kinds.get(truth.slow.shape!.kind)!.first++;
    kinds.get(winner.slow.shape!.kind)!.won++;
    const lags = phones.filter((p) => seenOpen.has(p)).map((p) => seenOpen.get(p)! - opened);
    const seen = phones.filter((p) => seenOpen.has(p)).map((p) => seenOpen.get(p)!);
    const wk = knewAt.get(winner);
    const total = wk ? wk.at - pressAt.get(winner)! : NaN;
    results.push({
      fair: winner === truth,
      contested: pressed.length > 1 && pressAt.get(pressed[1])! - pressAt.get(pressed[0])! < 30,
      robbedMs: winner === truth ? 0 : pressAt.get(winner)! - pressAt.get(truth)!,
      winnerTotal: total,
      winnerServer: wk ? total - (upOf.get(winner) ?? 0) - wk.down : NaN,
      othersKnow: phones.filter((p) => p !== winner && knewAt.has(p)).map((p) => knewAt.get(p)!.at - pressAt.get(winner)!),
      openLag: lags,
      openSpread: Math.max(...seen) - Math.min(...seen),
      hostLag: (seenOpen.get(host) ?? NaN) - opened,
      displayLag: (seenOpen.get(display) ?? NaN) - opened,
      pressers: pressed.length,
    });
    for (const sc of screens) sc.onView = null;
    if (rnd() < WRONG) {
      // Wrong: the buzzers open again, and everyone but the one who answered may race.
      const seen2 = new Map<Screen, number>();
      const press2 = new Map<Screen, number>();
      const others = playing.filter((p) => p !== winner);
      const going2 = others.filter(() => rnd() < 0.7);
      if (going2.length < 2) going2.push(...others.filter((p) => !going2.includes(p)).slice(0, 2 - going2.length));
      const reaction2 = new Map(going2.map((p) => [p, Math.max(110, 255 + 45 * bell())]));
      for (const sc of phones) {
        sc.onView = (v) => {
          const c = v.clue;
          if (!c || c.id !== clueId || seen2.has(sc)) return;
          // Open again (a new opening moment), or already someone else's turn.
          if (!((c.stage === "open" && c.openedAt !== opened) || (c.answering && c.answering !== winner.playerId))) return;
          seen2.set(sc, perfNow());
          const r = reaction2.get(sc);
          if (r !== undefined)
            setTimeout(() => {
              press2.set(sc, perfNow());
              void sc.link.buzz().then((a) => {
                if (!a.ok || !a.data?.accepted) ignored++;
              });
            }, r);
        };
      }
      await act({ type: "clue/judge", correct: false });
      const second = await host.until((v) => v.clue?.id === clueId && !!v.clue.answering && v.clue.answering !== winner.playerId, "someone in the second time", 10_000);
      await sleep(700);
      for (const sc of phones) sc.onView = null;
      const opened2 = host.view!.clue!.openedAt ?? second.clue!.openedAt!;
      const winner2 = phones.find((p) => p.playerId === second.clue!.answering)!;
      const pressed2 = going2.filter((p) => press2.has(p)).sort((a, b) => press2.get(a)! - press2.get(b)!);
      const shown = others.filter((p) => seen2.has(p)).map((p) => seen2.get(p)!);
      again.push({
        fair: winner2 === pressed2[0],
        robbedMs: winner2 === pressed2[0] ? 0 : press2.get(winner2)! - press2.get(pressed2[0])!,
        lag: shown.map((t) => t - opened2),
        spread: Math.max(...shown) - Math.min(...shown),
      });
      againKinds.get(pressed2[0].slow.shape!.kind)!.first++;
      againKinds.get(winner2.slow.shape!.kind)!.won++;
      for (const p of going2) againKinds.get(p.slow.shape!.kind)!.share += 1 / going2.length;
    }
    await act({ type: "clue/judge", correct: true });
    await host.until((v) => v.clue?.stage === "revealed", "revealed");
    await act({ type: "clue/close" });
    await Promise.all(screens.map((sc) => sc.until((v) => v.phase === "board", "back on the board")));
    await sleep(250); // the server allows a host about ten actions a second
    if ((k + 1) % 10 === 0) console.log(`  ${k + 1}/${CLUES} clues`);
  }
  counting = false;

  // ---------------------------------------------------------------- report
  const fair = results.filter((r) => r.fair).length;
  const hard = results.filter((r) => r.contested);
  const robbed = results.filter((r) => !r.fair).map((r) => r.robbedMs);
  const perClue = (role: "player" | "host" | "display", dir: "in" | "out", screensOfRole: number) => [...bytes[role][dir].values()].reduce((n, e) => n + e.bytes, 0) / screensOfRole / CLUES;
  const summary = {
    base: BASE,
    players: PLAYERS,
    clues: CLUES,
    net: NET,
    legacy: LEGACY,
    seed: SEED,
    maxWait: MAX_WAIT ?? null,
    away: AWAY,
    byKind: Object.fromEntries(kinds),
    again: again.length
      ? {
          races: again.length,
          fairPct: (100 * again.filter((r) => r.fair).length) / again.length,
          robbedMs: again.filter((r) => !r.fair).map((r) => Math.round(r.robbedMs)),
          lag: { p50: pct(again.flatMap((r) => r.lag), 50), p90: pct(again.flatMap((r) => r.lag), 90), worst: Math.max(...again.flatMap((r) => r.lag)) },
          spread: { p50: pct(again.map((r) => r.spread), 50), p90: pct(again.map((r) => r.spread), 90), worst: Math.max(...again.map((r) => r.spread)) },
          byKind: Object.fromEntries(againKinds),
        }
      : null,
    fairPct: (100 * fair) / results.length,
    contested: hard.length,
    contestedFairPct: hard.length ? (100 * hard.filter((r) => r.fair).length) / hard.length : NaN,
    robbedMedian: pct(robbed, 50),
    robbedWorst: robbed.length ? Math.max(...robbed) : 0,
    winnerKnows: { p50: pct(results.map((r) => r.winnerTotal), 50), p90: pct(results.map((r) => r.winnerTotal), 90) },
    serverAdded: { p50: pct(results.map((r) => r.winnerServer), 50), p90: pct(results.map((r) => r.winnerServer), 90), worst: Math.max(...results.map((r) => r.winnerServer)) },
    openLag: { p50: pct(results.flatMap((r) => r.openLag), 50), p90: pct(results.flatMap((r) => r.openLag), 90), worst: Math.max(...results.flatMap((r) => r.openLag)) },
    openSpread: { p50: pct(results.map((r) => r.openSpread), 50), p90: pct(results.map((r) => r.openSpread), 90), worst: Math.max(...results.map((r) => r.openSpread)) },
    hostLag: { p50: pct(results.map((r) => r.hostLag), 50), worst: Math.max(...results.map((r) => r.hostLag)) },
    displayLag: { p50: pct(results.map((r) => r.displayLag), 50), worst: Math.max(...results.map((r) => r.displayLag)) },
    ignoredPresses: ignored,
    bytesPerCluePerPhone: { down: perClue("player", "in", PLAYERS), up: perClue("player", "out", PLAYERS) },
    bytesPerClueHost: { down: perClue("host", "in", 1), up: perClue("host", "out", 1) },
    bytesPerClueDisplay: { down: perClue("display", "in", 1), up: perClue("display", "out", 1) },
    messages: Object.fromEntries(
      (["player", "host", "display"] as const).flatMap((role) =>
        (["in", "out"] as const).map((dir) => [`${role}.${dir === "in" ? "down" : "up"}`, Object.fromEntries([...bytes[role][dir]].map(([name, e]) => [name, { n: e.n, mean: Math.round(e.bytes / e.n), max: e.max }]))]),
      ),
    ),
  };

  console.log("\nFairness");
  console.log(`  the phone pressed first got in:           ${fair}/${results.length} clues (${f(summary.fairPct, 1)}%)`);
  console.log(`  ...when the top two were under 30 ms apart: ${hard.filter((r) => r.fair).length}/${hard.length}`);
  if (robbed.length) console.log(`  ${line("when it did not, it had pressed earlier by", robbed)} ms`);
  // A kind of link that gets in less often than it pressed first is being short-changed.
  console.log(`  by kind of link (phones: pressed first / got in): ${[...kinds].map(([k, v]) => `${k} ×${v.phones}: ${v.first} / ${v.won}`).join(", ")}`);
  console.log("\nSpeed (ms)");
  console.log(`  ${line("press -> winner's phone knows", results.map((r) => r.winnerTotal))}`);
  console.log(`  ${line("  of which added by the server", results.map((r) => r.winnerServer))}`);
  console.log(`  ${line("winner's press -> the other phones know", results.flatMap((r) => r.othersKnow))}`);
  console.log("\nIn step (ms)");
  console.log(`  ${line("server opens -> a phone shows it", results.flatMap((r) => r.openLag))}`);
  console.log(`  ${line("first phone to last phone showing it", results.map((r) => r.openSpread))}`);
  console.log(`  ${line("server opens -> host screen shows it", results.map((r) => r.hostLag))}`);
  console.log(`  ${line("server opens -> big screen shows it", results.map((r) => r.displayLag))}`);
  if (again.length) {
    console.log(`\nAfter a wrong answer (${again.length} second races)`);
    const robbed = again.filter((r) => !r.fair).map((r) => Math.round(r.robbedMs));
    console.log(`  the phone pressed first got in:           ${again.filter((r) => r.fair).length}/${again.length}${robbed.length ? `   (when not, the one who got in pressed ${robbed.join(", ")} ms later)` : ""}`);
    console.log(`  ${line("buzzers open again -> a phone shows it", again.flatMap((r) => r.lag))} ms`);
    console.log(`  ${line("first phone to last phone showing it", again.map((r) => r.spread))} ms`);
    // Every phone reacts alike here, so a kind of link that gets in less often than its share was shown the buzzers later.
    console.log(`  by kind of link (even share of the wins / pressed first / got in): ${[...againKinds].map(([k, v]) => `${k}: ${f(v.share, 1)} / ${v.first} / ${v.won}`).join(", ")}`);
  }
  console.log("\nSize (bytes)");
  console.log(`  per clue, one phone:    ${f(summary.bytesPerCluePerPhone.down)} down, ${f(summary.bytesPerCluePerPhone.up)} up`);
  console.log(`  per clue, host screen:  ${f(summary.bytesPerClueHost.down)} down, ${f(summary.bytesPerClueHost.up)} up`);
  console.log(`  per clue, big screen:   ${f(summary.bytesPerClueDisplay.down)} down, ${f(summary.bytesPerClueDisplay.up)} up`);
  for (const [who, kinds] of Object.entries(summary.messages)) {
    const parts = Object.entries(kinds as Record<string, { n: number; mean: number; max: number }>)
      .sort((a, b) => b[1].n * b[1].mean - a[1].n * a[1].mean)
      .map(([name, e]) => `${name} ×${e.n} avg ${e.mean} max ${e.max}`);
    console.log(`  ${who.padEnd(13)} ${parts.join(" | ")}`);
  }
  if (ignored) console.log(`\n  ${ignored} presses were turned down (late for the clue, or the phone was not the first).`);
  if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(summary, null, 2));
  for (const sc of screens) {
    sc.link.dispose();
    sc.s.close();
  }

  // Limits, for a run that has to pass or fail (CI). Only the ones that are set are checked.
  const limits: [env: string, what: string, got: number, over: boolean][] = [
    ["MIN_FAIR_PCT", "the phone pressed first got in (% of clues)", summary.fairPct, false],
    ["MAX_PHONE_BYTES", "bytes sent to one phone per clue", summary.bytesPerCluePerPhone.down, true],
    ["MAX_SERVER_ADDED_P50", "ms the server added before saying who got in (median)", summary.serverAdded.p50, true],
    ["MAX_OPEN_SPREAD_P90", "ms from the first phone showing the buzzers open to the last (p90)", summary.openSpread.p90, true],
    ["MAX_AGAIN_SPREAD_P50", "after a wrong answer: ms from the first phone showing the buzzers open again to the last (median; needs WRONG)", summary.again?.spread.p50 ?? NaN, true],
  ];
  const broken = limits.filter(([env, , got, over]) => process.env[env] !== undefined && !(over ? got <= Number(process.env[env]) : got >= Number(process.env[env])));
  for (const [env, what, got, over] of broken) console.error(`FAIL: ${what} is ${f(got, 1)}, ${over ? "over" : "under"} the limit of ${process.env[env]} (${env}).`);
  if (broken.length) process.exit(1);
  if (limits.some(([env]) => process.env[env] !== undefined)) console.log("\nWithin every limit that was set.");
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
