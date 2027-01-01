/**
 * The real pages in a real browser, against a running server: host, big screen and a phone,
 * through a practice buzz, a short game and the results page, plus the crash screen and the
 * "not found" page. The unit tests cover the rules; this covers what a person sees and taps.
 *
 *   BASE_URL=http://127.0.0.1:3000 npm run check:browser
 *
 * The server must be the built app with a seeded demo account (as CI starts it), and for the
 * whole run it needs LOG_DIR set (the results page's buzzer summary is built from the log) and
 * CRASH_CHECK=1 (the page that breaks on purpose).
 *
 * The phone's page goes through a slow link started here (SLOW_MS each way, default 170), so
 * the host's "weak link" marker is checked too. Headless Chrome is driven directly; no
 * browser-test package is needed.
 *
 *   CHROME=/path/to/chrome     the browser to run (found on its own on macOS and Linux)
 *   SHOTS=dir                  also save screenshots there
 *   SEED_EMAIL, SEED_PASSWORD  the demo account
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join as pathJoin } from "node:path";
import { io } from "socket.io-client";

const BASE = (process.env.BASE_URL ?? "http://127.0.0.1:3000").replace("//localhost", "//127.0.0.1");
const EMAIL = process.env.SEED_EMAIL ?? "demo@example.com";
const PASSWORD = process.env.SEED_PASSWORD ?? "demo1234";
const SLOW_MS = Number(process.env.SLOW_MS ?? 170);
const SLOW = SLOW_MS > 0;
const SHOTS = process.env.SHOTS;
const CHROME =
  process.env.CHROME ??
  ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => existsSync(p));
const PORT = 9300 + Math.floor(Math.random() * 400);
let PHONE_BASE = BASE;

/**
 * A slow link in front of the server: each WebSocket connection gets `delay` ms of latency
 * each way. Plain page loads pass straight through. Resolves with the address to use.
 */
function slowLink(delay: number): Promise<{ base: string; close: () => void }> {
  const target = new URL(BASE);
  const server = net.createServer((client) => {
    const up = net.connect(Number(target.port || 80), target.hostname);
    let slow = false;
    const drop = () => {
      client.destroy();
      up.destroy();
    };
    for (const end of [client, up]) end.on("error", drop).on("close", drop);
    client.once("data", (first) => {
      slow = /upgrade:\s*websocket/i.test(first.toString("latin1"));
      up.write(first);
      client.on("data", (chunk) => (slow ? setTimeout(() => up.writable && up.write(chunk), delay) : up.write(chunk)));
    });
    up.on("data", (chunk) => (slow ? setTimeout(() => client.writable && client.write(chunk), delay) : client.write(chunk)));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ base: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`, close: () => server.close() })));
}

/** A value written into script text for the page: JSON, with the characters that could end a script or a line escaped. */
const js = (v: unknown) => JSON.stringify(v).replace(/[<>/\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (what: string, ok: unknown, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}${detail ? `  [${detail}]` : ""}`);
};

type Sock = ReturnType<typeof io>;
const emit = (s: Sock, event: string, payload: unknown) => new Promise<{ ok: boolean; error?: string; data?: Record<string, unknown> }>((resolve) => s.emit(event, payload, resolve));

async function tab(url: string, mobile: boolean, cookie?: string) {
  const target = (await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" })).json()) as { webSocketDebuggerUrl: string };
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise<void>((r) => (ws.onopen = () => r()));
  let id = 0;
  const waiting = new Map<number, (v: Record<string, unknown>) => void>();
  const errors: string[] = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data)) as { id?: number; method?: string; result?: Record<string, unknown>; params?: Record<string, never> };
    if (m.id && waiting.has(m.id)) waiting.get(m.id)!(m.result ?? {});
    if (m.method === "Runtime.exceptionThrown") errors.push(`exception: ${js((m.params as { exceptionDetails?: { text?: string; exception?: { description?: string } } }).exceptionDetails?.exception?.description ?? m.params).slice(0, 300)}`);
    if (m.method === "Runtime.consoleAPICalled" && (m.params as { type?: string }).type === "error") errors.push(`console.error: ${js((m.params as { args?: { value?: unknown; description?: string }[] }).args?.map((a) => a.value ?? a.description)).slice(0, 300)}`);
  };
  const send = (method: string, params: Record<string, unknown> = {}) => new Promise<Record<string, unknown>>((resolve) => (waiting.set(++id, resolve), ws.send(JSON.stringify({ id, method, params }))));
  const evaluate = async (expression: string) => ((await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result as { value?: unknown })?.value;
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Emulation.setDeviceMetricsOverride", mobile ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } : { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  if (cookie) {
    const [cname, ...rest] = cookie.split("=");
    await send("Network.setCookie", { name: cname, value: rest.join("="), url: BASE, httpOnly: true });
  }
  const shot = async (name: string) => {
    if (SHOTS) writeFileSync(pathJoin(SHOTS, `${name}.png`), Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data as string, "base64"));
  };
  const until = async (expression: string, what: string, ms = 60_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await evaluate(expression)) return true;
      await sleep(150);
    }
    console.log(`  (timed out waiting for ${what})`);
    return false;
  };
  return { send, evaluate, shot, until, errors, go: (to: string) => send("Page.navigate", { url: to }), url };
}

async function main() {
  if (!CHROME) throw new Error("no Chrome found: set CHROME=/path/to/chrome");
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const link = SLOW ? await slowLink(SLOW_MS) : null;
  if (link) PHONE_BASE = link.base;
  const headers = { "content-type": "application/json" };
  const login = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers, body: JSON.stringify({ email: EMAIL, password: PASSWORD }), redirect: "manual" });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  if (!cookie) throw new Error(`could not sign in as ${EMAIL} (${login.status}): is the demo account seeded?`);
  const boards = (await (await fetch(`${BASE}/api/boards`, { headers: { cookie } })).json()) as { boards: { id: string; title: string }[] };
  const game = (await (await fetch(`${BASE}/api/games`, { method: "POST", headers: { ...headers, cookie }, body: JSON.stringify({ boardId: boards.boards[0].id, settings: { startCountdownSec: 0, answerTimerSec: 0, lobbyGame: false } }) })).json()) as { code: string; id?: string };
  console.log(`game ${game.code} ${game.id ?? ""} on ${BASE}`);

  const sockets: Sock[] = [];
  const join = async (name: string) => {
    const s = io(BASE, { path: "/socket.io", transports: ["websocket"], auth: { role: "player", code: game.code, wire: 2 } });
    sockets.push(s);
    await new Promise<void>((r) => s.on("connect", () => r()));
    const j = await emit(s, "player:join", { name, signature: null });
    if (!j.ok) throw new Error(`${name}: ${j.error}`);
    return { s, token: String(j.data?.playerToken), id: String(j.data?.playerId) };
  };
  const ann = await join("Ann");
  const bob = await join("Bob");
  const cy = await join("Cy");
  cy.s.close();

  const profile = mkdtempSync(pathJoin(tmpdir(), "tp-browser-check-"));
  const chrome = spawn(CHROME, ["--headless=new", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars", "--mute-audio", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "about:blank"], { stdio: "ignore" });
  const done = () => {
    chrome.kill();
    link?.close();
    for (const s of sockets) s.close();
    try { rmSync(profile, { recursive: true, force: true }); } catch {}
  };
  process.on("exit", done);
  // Wait for Chrome to open its control port. A cold CI runner has taken more than ten seconds,
  // so this allows two minutes and says plainly when Chrome never came up or died starting.
  let exited: number | null | undefined;
  chrome.on("exit", (code) => (exited = code));
  let up = false;
  for (let i = 0; i < 600 && !up && exited === undefined; i++) {
    try {
      up = (await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok;
    } catch {}
    if (!up) await sleep(200);
  }
  if (!up) throw new Error(exited !== undefined ? `Chrome exited (code ${exited}) before it was ready: ${CHROME}` : `Chrome did not open its control port ${PORT} in two minutes: ${CHROME}`);
  const hostTab = await tab("", false, cookie);
  await hostTab.go(`${BASE}/host/${game.code}`);
  const tv = await tab("", false);
  await tv.go(`${BASE}/display/${game.code}`);
  const phone = await tab("", true);
  await phone.go(`${PHONE_BASE}/readyz`);
  await sleep(800);
  await phone.evaluate(`localStorage.setItem(${js(`jp:player:${game.code}`)}, ${js(cy.token)})`);
  await phone.go(`${PHONE_BASE}/play/${game.code}`);
  check("the phone page loads into the lobby as Cy", await phone.until(`document.body.innerText.includes('Cy')`, "phone page", 90_000));
  const click = (t: typeof hostTab, text: string) => t.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes(${js(text)}) && !x.disabled); if (!b) return false; b.click(); return true; })()`);
  const text = async (t: typeof hostTab) => String(await t.evaluate(`document.body.innerText`));
  check("the host's lobby offers a practice buzz", await hostTab.until(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('Practice buzz'))`, "host lobby", 90_000));

  // A second host connection, to read the state and the presence the server sends.
  const host = io(BASE, { path: "/socket.io", transports: ["websocket"], auth: { role: "host", code: game.code, wire: 2 }, extraHeaders: { cookie } });
  sockets.push(host);
  type V = { phase: string; scores: Record<string, number>; board?: { categories: { clues: { id: string }[] }[] }; host?: { dailyDoubles?: Record<string, string[]> }; clue?: { id: string; practice?: boolean; stage: string; answering: string | null; buzzes: { playerId: string }[] } | null };
  const seen: { hv: V | null; presence: { links?: Record<string, string> } | null } = { hv: null, presence: null };
  host.on("state", (v: V) => (seen.hv = v));
  host.on("presence", (p: { links?: Record<string, string> }) => (seen.presence = p));
  await new Promise<void>((r) => host.on("connect", () => r()));
  const act = async (action: Record<string, unknown>) => {
    const r = await emit(host, "host:action", { action });
    if (!r.ok) throw new Error(`host ${String(action.type)}: ${r.error}`);
  };

  // ---- link quality: Cy's phone is behind the slow link, and the host is told without asking
  if (SLOW) {
    const end = Date.now() + 60_000;
    while (Date.now() < end && seen.presence?.links?.[cy.id] !== "poor") await sleep(500);
    check("the server grades the slow phone's link as poor and tells the host by itself", seen.presence?.links?.[cy.id] === "poor", JSON.stringify(seen.presence?.links));
    check("the host's lobby says so next to the player", await hostTab.until(`document.body.innerText.includes('weak link')`, "weak link marker", 15_000));
    await hostTab.shot("host-lobby-weak-link");
  }

  // ---- the practice buzz, driven from the real host page
  check("clicking it works", await click(hostTab, "Practice buzz"));
  check("the phone shows the buzzer and says it is practice", (await phone.until(`!!document.querySelector('[data-buzzer]')`, "buzzer", 20_000)) && /practice/i.test(await text(phone)));
  check("the big screen shows the practice card", await tv.until(`/practice buzz/i.test(document.body.innerText)`, "tv practice", 20_000));
  check("the server is on a practice clue, still not started", seen.hv?.clue?.practice === true && seen.hv.phase === "clue", JSON.stringify(seen.hv?.clue));
  await tv.shot("tv-practice");
  await phone.shot("phone-practice-ready");
  check("the host can open the buzzers", await click(hostTab, "Open buzzers"));
  check("the phone lights", await phone.until(`/BUZZ!/i.test(document.querySelector('[data-buzzer]')?.innerText ?? '')`, "BUZZ!", 15_000));
  const button = `(() => { const b = document.querySelector('[data-buzzer]'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`;
  const at = (await phone.evaluate(button)) as { x: number; y: number };
  await phone.send("Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button: "left", clickCount: 1 });
  await phone.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x, y: at.y, button: "left", clickCount: 1 });
  await sleep(200);
  void emit(bob.s, "player:buzz", {});
  await sleep(1500);
  check("both presses are in the order", seen.hv?.clue?.buzzes.length === 2, JSON.stringify(seen.hv?.clue?.buzzes));
  const hostText = await text(hostTab);
  check("the host sees who was first and the order", /First in/i.test(hostText) && /Buzz order/i.test(hostText) && /Cy/.test(hostText) && /Bob/.test(hostText));
  check("the host sees who has not pressed", /Not pressed yet[\s\S]*Ann/i.test(hostText), (hostText.match(/Not pressed yet[\s\S]{0,40}/i) ?? [""])[0].replace(/\n/g, " "));
  check("the host has no Correct / Wrong buttons", !/Correct|Wrong|Reveal answer/.test(hostText));
  await hostTab.shot("host-practice");
  await phone.shot("phone-practice-after");
  await tv.shot("tv-practice-after");
  check("'Go again' starts a fresh go", (await click(hostTab, "Go again")) && (await hostTab.until(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('Open buzzers'))`, "again", 10_000)) && seen.hv?.clue?.buzzes.length === 0);
  check("'Back to the lobby' goes back", (await click(hostTab, "Back to the lobby")) && (await hostTab.until(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('Start game'))`, "lobby", 10_000)));
  await sleep(500);
  check("the game is in the lobby with no score changed", seen.hv?.phase === "lobby" && !seen.hv.clue && Object.values(seen.hv.scores).every((x) => x === 0), JSON.stringify(seen.hv?.scores));
  check("the phone is back in the lobby", await phone.until(`!!!document.querySelector('[data-buzzer]')`, "phone lobby", 10_000));

  // ---- a short game with a close race, then the summary on the results page
  await act({ type: "game/start", now: true });
  await sleep(1200);
  const dd = new Set(Object.values(seen.hv!.host?.dailyDoubles ?? {}).flat());
  const clues = seen.hv!.board!.categories.flatMap((c) => c.clues.map((x) => x.id)).filter((id) => !dd.has(id));
  for (let i = 0; i < 2; i++) {
    await act({ type: "clue/open", clueId: clues[i] });
    await phone.until(`!!document.querySelector('[data-buzzer]')`, "buzzer", 20_000);
    await sleep(700);
    await act({ type: "buzzers/unlock" });
    await phone.until(`/BUZZ!/i.test(document.querySelector('[data-buzzer]')?.innerText ?? '')`, "BUZZ!", 15_000);
    await sleep(150);
    const p = (await phone.evaluate(button)) as { x: number; y: number };
    // The slow phone presses first; a fast one presses 60 ms later and arrives first.
    await phone.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 });
    await phone.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 });
    await sleep(60);
    void emit(i === 0 ? ann.s : bob.s, "player:buzz", {});
    await sleep(1500);
    console.log(`    clue ${i + 1}: ${seen.hv?.clue?.answering === cy.id ? "Cy" : seen.hv?.clue?.answering === ann.id ? "Ann" : "Bob"} got in`);
    await act({ type: "clue/judge", correct: true });
    await sleep(400);
    await act({ type: "clue/close" });
    await sleep(2500); // between clues: the screens send their records
  }
  // ---- an "everybody plays" clue: typed words show on the host and the big screen, with or without a drawing
  await act({ type: "clue/open", clueId: clues[2], allPlay: true });
  await sleep(600);
  const scribble = { v: 1, w: 800, h: 450, strokes: [{ c: "#ffffff", s: 8, p: [[40, 40, 0.5], [300, 200, 0.5], [500, 80, 0.5]] }] };
  check("a player sends a drawing and typed words", (await emit(ann.s, "player:allPlayAnswer", { drawing: scribble, typed: "drawn and typed" })).ok);
  check("another sends typed words only", (await emit(bob.s, "player:allPlayAnswer", { drawing: null, typed: "typed only" })).ok);
  // Cy answers on the real phone page: a line on the pad, then typed words.
  const padAt = `(() => { const e = document.querySelector('div[style*="touch-action: none"]'); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`;
  check("the phone shows the pad to write on", await phone.until(`!!(${padAt})`, "all-play pad", 20_000));
  const pad = (await phone.evaluate(padAt)) as { x: number; y: number; w: number; h: number };
  const drag = [[0.2, 0.3], [0.4, 0.6], [0.6, 0.4], [0.8, 0.7]].map(([fx, fy]) => ({ x: pad.x + pad.w * fx, y: pad.y + pad.h * fy }));
  await phone.send("Input.dispatchMouseEvent", { type: "mousePressed", ...drag[0], button: "left", buttons: 1, clickCount: 1 });
  for (const pt of drag.slice(1)) await phone.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...pt, button: "left", buttons: 1 });
  await phone.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...drag[drag.length - 1], button: "left", clickCount: 1 });
  // Long enough for the drawing to save by itself. The typed words and "Lock in" then come
  // right behind that save, which is where the newest answer used to be refused and lost.
  check("the drawing saves by itself", await phone.until(`/Answer saved/.test(document.body.innerText)`, "autosave", 8_000));
  await phone.evaluate(`document.querySelector('input[placeholder^="Or type"]').focus()`);
  await phone.send("Input.insertText", { text: "from the phone" });
  check("typed words locked in straight after an autosave are saved at once", (await click(phone, "Lock in answer")) && (await sleep(1500), /Answer saved/.test(await text(phone))) && !/Slow down/.test(await text(phone)));
  await act({ type: "allPlay/close" });
  check("after pencils down the phone shows its own drawing and its typed words", await phone.until(`/from the phone/i.test(document.body.innerText) && !!document.querySelector('svg path, canvas')`, "phone own answer", 15_000));
  await phone.shot("phone-all-play");
  check("the host sees the phone's typed words under its drawing", await hostTab.until(`/typed: .from the phone/i.test(document.body.innerText)`, "host phone answer", 15_000));
  check("the host sees both players' typed words", await hostTab.until(`/drawn and typed/i.test(document.body.innerText) && /typed only/i.test(document.body.innerText)`, "host typed answers", 15_000));
  await hostTab.shot("host-all-play");
  await act({ type: "allPlay/judge", contestantId: ann.id, correct: true });
  await act({ type: "allPlay/judge", contestantId: bob.id, correct: false });
  check("the big screen shows both players' typed words", await tv.until(`/drawn and typed/i.test(document.body.innerText) && /typed only/i.test(document.body.innerText)`, "tv typed answers", 15_000));
  await tv.shot("tv-all-play");
  await act({ type: "clue/reveal" });
  await sleep(300);
  await act({ type: "clue/close" });
  await sleep(1500);

  // ---- the screens a phone fetches apart from the page: the Final and the end of the game
  await act({ type: "final/start" });
  check("the phone shows the Final wager", await phone.until(`/Your wager/.test(document.body.innerText)`, "Final wager", 20_000));
  check("the big screen shows the Final", await tv.until(`/final/i.test(document.body.innerText)`, "tv Final", 20_000));
  await phone.shot("phone-final");
  // The clue waits for the wagers: the host is told whose, and can check someone off.
  check("the host is told whose wager the Final waits for", await hostTab.until(`/Waiting for \\d+ wagers?:/i.test(document.body.innerText)`, "host waiting for wagers", 20_000));
  await hostTab.shot("host-final-waiting");
  check("the host checks a player off as no wager", (await click(hostTab, "No wager")) && (await hostTab.until(`/checked off by the host/i.test(document.body.innerText)`, "host no wager", 15_000)));
  await hostTab.shot("host-final-no-wager");
  await act({ type: "game/end" });
  check("the phone shows how the player finished", await phone.until(`/You won!|You finished|Game over/.test(document.body.innerText)`, "phone finished", 20_000));
  await phone.shot("phone-finished");
  await tv.shot("tv-finished");
  await sleep(4000);
  const id = game.id ?? String(await hostTab.evaluate(`[...document.querySelectorAll('a')].map((a) => a.getAttribute('href') || '').find((h) => h.startsWith('/results/'))?.split('/')[2] ?? ''`));
  const page = await tab("", false, cookie);
  await page.go(`${BASE}/results/${id}`);
  check("the results page has 'How the buzzer did'", await page.until(`document.body.innerText.includes('How the buzzer did')`, "summary", 30_000));
  const sum = String(await page.evaluate(`(() => { const h = [...document.querySelectorAll('h2')].find((x) => x.textContent.includes('How the buzzer did')); return h ? h.parentElement.innerText : ''; })()`));
  console.log(sum.split("\n").map((l) => "      | " + l).join("\n"));
  check("it counts the two races and the practice", /Races\s+2/.test(sum) && /practice/.test(sum), (sum.match(/Races[\s\S]{0,60}/) ?? [""])[0].replace(/\n/g, " "));
  check("it has a closest finish and each player's connection", /Closest finish\s+[\d.]+ ms/.test(sum) && /Cy/.test(sum) && /Round trip/.test(sum));
  if (SLOW) check("it calls the slow phone's connection weak", /Cy[\s\S]{0,40}Weak/.test(sum));
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1500, deviceScaleFactor: 1, mobile: false });
  await page.evaluate(`[...document.querySelectorAll('h2')].find((x) => x.textContent.includes('How the buzzer did'))?.scrollIntoView()`);
  await sleep(400);
  await page.shot("results-buzzer");
  // Not for a player or a stranger: the page itself needs a sign-in.
  check("the results page is refused without a sign-in", !(await (await fetch(`${BASE}/results/${id}`, { redirect: "manual" })).text()).includes("How the buzzer did"));

  // ---- the same in a team game: an answer belongs to the team, and its typed words still show
  const tg = (await (await fetch(`${BASE}/api/games`, { method: "POST", headers: { ...headers, cookie }, body: JSON.stringify({ boardId: boards.boards[0].id, settings: { mode: "team", startCountdownSec: 0, answerTimerSec: 0, lobbyGame: false } }) })).json()) as { code: string };
  const tjoin = async (name: string) => {
    const sock = io(BASE, { path: "/socket.io", transports: ["websocket"], auth: { role: "player", code: tg.code, wire: 2 } });
    sockets.push(sock);
    await new Promise<void>((r) => sock.on("connect", () => r()));
    const j = await emit(sock, "player:join", { name, signature: null });
    if (!j.ok) throw new Error(`${name}: ${j.error}`);
    return { s: sock, id: String(j.data?.playerId) };
  };
  const dee = await tjoin("Dee");
  const eve = await tjoin("Eve");
  const thost = io(BASE, { path: "/socket.io", transports: ["websocket"], auth: { role: "host", code: tg.code, wire: 2 }, extraHeaders: { cookie } });
  sockets.push(thost);
  type TV = { phase: string; teams: { id: string; name: string }[]; board?: { categories: { clues: { id: string }[] }[] }; host?: { dailyDoubles?: Record<string, string[]> } };
  const tseen: { v: TV | null } = { v: null };
  thost.on("state", (v: TV) => (tseen.v = v));
  await new Promise<void>((r) => thost.on("connect", () => r()));
  const tact = async (action: Record<string, unknown>) => {
    const r = await emit(thost, "host:action", { action });
    if (!r.ok) throw new Error(`team host ${String(action.type)}: ${r.error}`);
  };
  await tact({ type: "team/create", name: "Reds" });
  await tact({ type: "team/create", name: "Blues" });
  await sleep(500);
  const [reds, blues] = tseen.v!.teams;
  await tact({ type: "team/assign", playerId: dee.id, teamId: reds.id });
  await tact({ type: "team/assign", playerId: eve.id, teamId: blues.id });
  await hostTab.go(`${BASE}/host/${tg.code}`);
  await tv.go(`${BASE}/display/${tg.code}`);
  await tact({ type: "game/start", now: true });
  await sleep(1200);
  const tdd = new Set(Object.values(tseen.v!.host?.dailyDoubles ?? {}).flat());
  const tclue = tseen.v!.board!.categories.flatMap((c) => c.clues.map((x) => x.id)).find((id) => !tdd.has(id))!;
  await tact({ type: "clue/open", clueId: tclue, allPlay: true });
  await sleep(600);
  check("team game: a player sends a drawing and typed words for the team", (await emit(dee.s, "player:allPlayAnswer", { drawing: scribble, typed: "reds drew and typed" })).ok);
  check("team game: the other team sends typed words only", (await emit(eve.s, "player:allPlayAnswer", { drawing: null, typed: "blues typed" })).ok);
  await tact({ type: "allPlay/close" });
  check("team game: the host sees both teams' typed words", await hostTab.until(`/reds drew and typed/i.test(document.body.innerText) && /blues typed/i.test(document.body.innerText)`, "team host typed", 60_000));
  await hostTab.shot("host-all-play-teams");
  await tact({ type: "allPlay/judge", contestantId: reds.id, correct: true });
  await tact({ type: "allPlay/judge", contestantId: blues.id, correct: false });
  check("team game: the big screen shows both teams' typed words", await tv.until(`/reds drew and typed/i.test(document.body.innerText) && /blues typed/i.test(document.body.innerText)`, "team tv typed", 60_000));
  await tv.shot("tv-all-play-teams");
  await tact({ type: "game/end" });

  // ---- "Record audio" in the editor: our own header must leave the microphone to the person's choice
  const mic = await fetch(`${BASE}/try`);
  check("the site's own header does not block the microphone", /microphone=\(self\)/.test(mic.headers.get("permissions-policy") ?? ""), mic.headers.get("permissions-policy") ?? "");

  // ---- when a page's code breaks, and an address with nothing at it
  const crash = await tab("", false);
  await crash.go(`${BASE}/display/crash-check`);
  check("a game page that breaks shows 'Getting you back in' and recovers by itself", (await crash.until(`/Getting you back in|crash check: recovered/.test(document.body.innerText)`, "crash screen", 30_000)) && (await crash.until(`document.body.innerText.includes('crash check: recovered')`, "recovery", 15_000)));
  await crash.go(`${BASE}/display/crash-check?mode=always`);
  check("one that keeps breaking stops retrying and offers 'Try again'", await crash.until(`document.body.innerText.includes('Something went wrong') && [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Try again'))`, "gave up", 30_000));
  await crash.shot("crash-screen");
  const missing = await fetch(`${BASE}/no-such-page-here`);
  check("an unknown address answers 404 with the app's own page", missing.status === 404 && (await missing.text()).includes("Nothing at this address"), String(missing.status));

  for (const [name, t] of [["phone", phone], ["host", hostTab], ["big screen", tv], ["results", page]] as const) check(`no errors on the ${name} page`, t.errors.length === 0, t.errors.slice(0, 3).join(" || "));
  done();
  await sleep(500);
  console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
