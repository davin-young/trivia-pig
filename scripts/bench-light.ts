/**
 * When does a phone's buzzer really turn red?
 *
 *   npm run build && npm start        (in another terminal; needs the seeded demo account)
 *   npm run bench:light
 *
 * Opens the phone's page in a real Chrome (headless), plays clues, and reads the answer off the
 * frames the browser draws: each frame of a screencast carries the time it was shown, and the
 * script looks at one point of the big button in it. The page's own word for when it lit
 * (`client.player.openLag`) cannot see a frame that is late or early; this can.
 *
 * It is run with the page in several states:
 *
 *   idle      nothing else going on
 *   slow6     the page's own thread six times slower (a cheap phone)
 *   slow20    twenty times slower
 *   busy40    the page held busy for 40 ms across the opening moment (a hiccup)
 *   busy250   the page held busy for a quarter of a second across it
 *
 * Options (environment):
 *   BASE_URL=http://localhost:3000
 *   PAGES=idle,slow6,busy40,busy250   which states to run
 *   TRIALS=10                          clues per state
 *   CHROME=/path/to/chrome             the browser to run (found on its own on macOS and Linux)
 *   OUT=file.json                      also write the numbers as JSON
 *
 * Limits, so a run can fail:
 *   a frame that shows the button red before the server's moment always fails the run
 *   MAX_LIT_MS=40                      the median of every state must be within this
 *
 * A headless browser has no display to wait for: a frame counts as shown the moment it is
 * drawn. A real screen shows it at its next refresh, and its electronics add their own delay.
 * So these numbers compare one build with another and one state of the page with another;
 * they are not what a given phone's glass does.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { io, type Socket } from "socket.io-client";
import { DEMO_TITLE } from "../src/shared/demoBoard";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const EMAIL = process.env.SEED_EMAIL ?? "demo@example.com";
const PASSWORD = process.env.SEED_PASSWORD ?? "demo1234";
const TRIALS = Number(process.env.TRIALS ?? 10);
const PORT = Number(process.env.CDP_PORT ?? 9351);
const MAX_LIT_MS = process.env.MAX_LIT_MS === undefined ? undefined : Number(process.env.MAX_LIT_MS);
const CHROME =
  process.env.CHROME ??
  ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => existsSync(p));

/** A state of the page: how slow its own thread is, and whether it is held busy across the moment (from, for: ms). */
const STATES: Record<string, { what: string; slow?: number; busy?: [from: number, ms: number] }> = {
  idle: { what: "page idle" },
  slow6: { what: "page 6 times slower", slow: 6 },
  slow20: { what: "page 20 times slower", slow: 20 },
  busy40: { what: "page busy 40 ms across the moment", busy: [-15, 40] },
  busy250: { what: "page busy 250 ms across the moment", busy: [-60, 250] },
};
const PAGES = (process.env.PAGES ?? "idle,slow6,busy40,busy250").split(",").map((s) => s.trim());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Ack = { ok: boolean; error?: string; data?: Record<string, unknown> };
const ask = (s: Socket, event: string, payload: unknown) => new Promise<Ack>((resolve) => s.emit(event, payload, resolve));

// ------------------------------------------------------------------ the browser

/** One tab, driven over the browser's own debugging protocol. */
async function openTab() {
  const target = (await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" })).json()) as { webSocketDebuggerUrl: string };
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise<void>((r) => (ws.onopen = () => r()));
  let id = 0;
  const waiting = new Map<number, (v: Record<string, unknown>) => void>();
  const handlers = new Map<string, (p: Record<string, unknown>) => void>();
  const errors: string[] = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data)) as { id?: number; method?: string; result?: Record<string, unknown>; params?: Record<string, unknown> };
    if (m.id && waiting.has(m.id)) {
      waiting.get(m.id)!(m.result ?? {});
      waiting.delete(m.id);
    }
    if (m.method === "Runtime.exceptionThrown") errors.push(JSON.stringify(m.params).slice(0, 300));
    if (m.method && handlers.has(m.method)) handlers.get(m.method)!(m.params ?? {});
  };
  const send = (method: string, params: Record<string, unknown> = {}) => new Promise<Record<string, unknown>>((resolve) => (waiting.set(++id, resolve), ws.send(JSON.stringify({ id, method, params }))));
  const evaluate = async (expression: string) => ((await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result as { value?: unknown })?.value;
  const until = async (expression: string, what: string, ms = 60_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await evaluate(expression)) return;
      await sleep(150);
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  return { send, evaluate, until, errors, on: (method: string, cb: (p: Record<string, unknown>) => void) => handlers.set(method, cb), go: (url: string) => send("Page.navigate", { url }) };
}

/** One pixel of a PNG, at a fraction of its width and height (8-bit colour, not interlaced: what a screencast sends). */
function pixel(png: Buffer, fx: number, fy: number): [number, number, number] {
  let width = 0;
  let height = 0;
  let channels = 0;
  const packed: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const len = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + len);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      channels = body[9] === 6 ? 4 : body[9] === 2 ? 3 : 0;
      if (body[8] !== 8 || !channels || body[12] !== 0) throw new Error("a kind of PNG this script does not read");
    } else if (type === "IDAT") packed.push(body);
    at += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(packed));
  const stride = width * channels;
  const x = Math.min(width - 1, Math.floor(width * fx));
  const y = Math.min(height - 1, Math.floor(height * fy));
  let prev = Buffer.alloc(stride);
  let line = prev;
  // Each line is stored as its difference from what came before: undo that, down to the line wanted.
  for (let row = 0; row <= y; row++) {
    const start = row * (stride + 1);
    const filter = raw[start];
    line = Buffer.from(raw.subarray(start + 1, start + 1 + stride));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? line[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[i] = (line[i] + add) & 255;
    }
    prev = line;
  }
  return [line[x * channels], line[x * channels + 1], line[x * channels + 2]];
}

// ------------------------------------------------------------------ one state of the page

const BUTTON = `[...document.querySelectorAll('button')].find((b) => b.className.includes('min-h-[50vh]'))`;

/** One game: up to `want` clues with the page in that state. `missed`: clues where no frame showed the button red. */
async function run(state: (typeof STATES)[string], cookie: string, boardId: string, want: number): Promise<{ lit: number[]; early: number; missed: number }> {
  const headers = { "content-type": "application/json", cookie };
  const made = await fetch(`${BASE}/api/games`, { method: "POST", headers, body: JSON.stringify({ boardId, settings: { startCountdownSec: 0, answerTimerSec: 0, lobbyGame: false } }) });
  const game = (await made.json()) as { code: string };
  if (!made.ok) throw new Error(`could not start a game: ${JSON.stringify(game)}`);
  const sockets: Socket[] = [];
  const connect = (auth: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const s = io(BASE, { path: "/socket.io", transports: ["websocket"], auth: { code: game.code, ...auth }, ...extra });
    sockets.push(s);
    return new Promise<Socket>((r) => s.on("connect", () => r(s)));
  };
  try {
    // Three players, so there is a game to play; the page under test takes the seat of the last.
    let token = "";
    for (const name of ["Ann", "Bob", "Cy"]) {
      const s = await connect({ role: "player", wire: 2 });
      const joined = await ask(s, "player:join", { name, signature: null });
      if (!joined.ok) throw new Error(`${name} could not join: ${joined.error}`);
      token = String(joined.data?.playerToken);
      if (name === "Cy") s.close();
    }
    const phone = await openTab();
    await phone.go(`${BASE}/readyz`);
    await sleep(600);
    await phone.evaluate(`localStorage.setItem(${JSON.stringify(`jp:player:${game.code}`)}, ${JSON.stringify(token)})`);
    await phone.go(`${BASE}/play/${game.code}`);
    await phone.until(`document.body.innerText.includes('Cy')`, "the phone's page");
    if (state.slow) await phone.send("Emulation.setCPUThrottlingRate", { rate: state.slow });

    // The host, on the wire that sends the whole state each time (simple to follow from here)...
    type HostView = { board?: { categories: { clues: { id: string }[] }[] }; host?: { dailyDoubles?: Record<string, string[]> }; clue?: { stage: string; openedAt: number | null } | null };
    const host = await connect({ role: "host", wire: 2 }, { extraHeaders: { cookie } });
    let hv: HostView | undefined;
    host.on("state", (v: HostView) => (hv = v));
    // ...and a current screen, to be told the opening moment as the phones are.
    const tv = await connect({ role: "display", wire: 3 });
    let armedAt: number | null = null;
    tv.on("arm", (a: { at: number | null }) => (armedAt = a.at));
    const act = async (action: Record<string, unknown>) => {
      const r = await ask(host, "host:action", { action });
      if (!r.ok) throw new Error(`host ${String(action.type)}: ${r.error}`);
    };
    await act({ type: "game/start", now: true });
    for (let i = 0; i < 100 && !hv?.board; i++) await sleep(50);
    const doubles = new Set(Object.values(hv?.host?.dailyDoubles ?? {}).flat());
    const clues = (hv?.board?.categories ?? []).flatMap((c) => c.clues.map((x) => x.id)).filter((id) => !doubles.has(id));
    /** The server's clock against this machine's, to put its moments on the frames' clock. */
    const skew = () =>
      new Promise<number>((r) => {
        const t0 = Date.now();
        host.emit("clock", (server: number) => r(server - (t0 + Date.now()) / 2));
      });

    const frames: { wall: number; red: boolean }[] = [];
    let spot = { x: 0.2, y: 0.8 };
    phone.on("Page.screencastFrame", (p) => {
      const [r, g, b] = pixel(Buffer.from(String(p.data), "base64"), spot.x, spot.y);
      frames.push({ wall: (p.metadata as { timestamp: number }).timestamp * 1000, red: r > 170 && g < 90 && b < 90 });
      void phone.send("Page.screencastFrameAck", { sessionId: p.sessionId });
    });

    const lit: number[] = [];
    let early = 0;
    let missed = 0;
    for (const clue of clues.slice(0, want)) {
      await act({ type: "clue/open", clueId: clue });
      await phone.until(`!!${BUTTON}`, "the buzzer");
      await sleep(700);
      // A point inside the button, near a corner: clear of its words.
      spot = (await phone.evaluate(`(() => { const r = ${BUTTON}.getBoundingClientRect(); return { x: (r.x + r.width * 0.12) / innerWidth, y: (r.y + r.height * 0.9) / innerHeight }; })()`)) as typeof spot;
      const off = await skew();
      frames.length = 0;
      armedAt = null;
      await phone.send("Page.startScreencast", { format: "png", maxWidth: 195, maxHeight: 422, everyNthFrame: 1 });
      // (The answer to this comes when the buzzers are open: it is not waited for here.)
      const unlocked = act({ type: "buzzers/unlock" });
      for (let i = 0; i < 300 && armedAt === null && hv?.clue?.stage !== "open"; i++) await sleep(5);
      const planned: number | null = armedAt;
      if (planned !== null && state.busy) {
        // Hold the page's own thread: none of the page's code runs meanwhile.
        const startIn = Math.max(0, Math.round(planned - off + state.busy[0] - Date.now()));
        void phone.evaluate(`setTimeout(() => { const end = performance.now() + ${state.busy[1]}; while (performance.now() < end); }, ${startIn}), 0`);
      }
      await unlocked;
      for (let i = 0; i < 400 && hv?.clue?.stage !== "open"; i++) await sleep(5);
      await sleep((state.busy?.[1] ?? 0) + 350);
      await phone.send("Page.stopScreencast");
      const opened = (hv?.clue?.openedAt ?? planned ?? 0) - off;
      const first = frames.find((f) => f.red && f.wall > opened - 400);
      if (first) lit.push(Math.round(first.wall - opened));
      else missed++;
      if (first && first.wall < opened - 1) early++;
      await act({ type: "clue/close" });
      await sleep(400);
    }
    if (phone.errors.length) throw new Error(`the phone's page threw: ${phone.errors[0]}`);
    return { lit, early, missed };
  } finally {
    for (const s of sockets) s.close();
  }
}

// ------------------------------------------------------------------ main

async function main() {
  if (!CHROME) throw new Error("no Chrome found: set CHROME=/path/to/chrome");
  for (const p of PAGES) if (!STATES[p]) throw new Error(`PAGES: no such state "${p}" (${Object.keys(STATES).join(", ")})`);
  const login = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }), redirect: "manual" });
  if (!login.ok) throw new Error(`could not sign in as ${EMAIL} (${login.status})`);
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  const boards = (await (await fetch(`${BASE}/api/boards`, { headers: { cookie } })).json()) as { boards: { id: string; title: string }[] };
  const board = boards.boards.find((b) => b.title === DEMO_TITLE) ?? boards.boards[0];
  if (!board) throw new Error("the account has no board to play");

  const profile = mkdtempSync(join(tmpdir(), "bench-light-"));
  const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars", "--mute-audio", "about:blank"], { stdio: "ignore" });
  const results: Record<string, { lit: number[]; early: number; missed: number }> = {};
  try {
    for (let i = 0; i < 50; i++) {
      if (await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.ok, () => false)) break;
      await sleep(200);
    }
    console.log(`Buzzer lighting against ${BASE}: ${TRIALS} clues for each state of the page`);
    console.log("ms from the server opening the buzzers to the button red in a frame:\n");
    for (const p of PAGES) {
      // A board has only so many clues: as many games as it takes.
      const r: (typeof results)[string] = (results[p] = { lit: [], early: 0, missed: 0 });
      for (let games = 0; r.lit.length + r.missed < TRIALS && games < TRIALS; games++) {
        const g = await run(STATES[p], cookie, board.id, TRIALS - r.lit.length - r.missed);
        if (!g.lit.length && !g.missed) break;
        r.lit.push(...g.lit);
        r.early += g.early;
        r.missed += g.missed;
      }
      const s = [...r.lit].sort((a, b) => a - b);
      console.log(`  ${STATES[p].what.padEnd(36)} median ${String(s[s.length >> 1] ?? "-").padStart(4)}   worst ${String(s.at(-1) ?? "-").padStart(4)}   (${r.lit.join(" ")})${r.early ? `   RED BEFORE THE MOMENT ×${r.early}` : ""}${r.missed ? `   never red ×${r.missed}` : ""}`);
    }
  } finally {
    chrome.kill();
    await sleep(300);
    rmSync(profile, { recursive: true, force: true });
  }
  if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify({ base: BASE, trials: TRIALS, results }, null, 2));

  const failures: string[] = [];
  for (const [p, r] of Object.entries(results)) {
    const s = [...r.lit].sort((a, b) => a - b);
    if (!s.length || r.missed) failures.push(`${p}: the button never turned red on ${r.missed || "any"} clue(s)`);
    if (r.early) failures.push(`${p}: red before the moment on ${r.early} clue(s)`);
    if (MAX_LIT_MS !== undefined && s[s.length >> 1] > MAX_LIT_MS) failures.push(`${p}: median ${s[s.length >> 1]} ms is over ${MAX_LIT_MS}`);
  }
  if (failures.length) {
    console.log(`\nFailed:\n  ${failures.join("\n  ")}`);
    process.exit(1);
  }
  console.log("\nNever red before the moment." + (MAX_LIT_MS === undefined ? "" : ` Every median within ${MAX_LIT_MS} ms.`));
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
