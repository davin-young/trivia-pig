/**
 * Page weight: what a browser has to download before a page works, against a running server.
 *
 *   npm run build && npm start            (a development server sends unminified code: the numbers mean nothing there)
 *   BASE_URL=http://localhost:3000 npx tsx scripts/page-weight.ts
 *
 * It signs in as the seeded demo user, starts a game, and for the phone's page, the big screen
 * and the host screen fetches the HTML and everything the page asks for up front, the way a
 * current browser would, asking for compressed answers: scripts, styles, and what is preloaded
 * in the HTML or in the answer's `Link` header (which is where the fonts are). Scripts marked
 * `nomodule` are for browsers from before 2018; a current phone never fetches them, so they
 * are listed and left out of the total. For each page it prints the bytes on the wire and the
 * bytes once unpacked.
 *
 * Not counted: what the page fetches later on its own (a font first used on a later screen,
 * a part of the app loaded when it is needed, pictures in a clue).
 *
 * Options (environment):
 *   PATHS=/join,/play/ABCDE   weigh just these pages, without signing in or starting a game
 *                             (for a server you only want to read from, such as the live site)
 *   BUDGET_PLAY_KB=260     fail (exit 1) if the phone's page is over this many KB on the wire
 *   OUT=file.json          also write the numbers as JSON
 *   TOP=8                  how many of the largest files to list per page
 */
import { writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import { assetsOf } from "../src/server/pageAssets";
import { DEMO_TITLE } from "../src/shared/demoBoard";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const EMAIL = process.env.SEED_EMAIL ?? "demo@example.com";
const PASSWORD = process.env.SEED_PASSWORD ?? "demo1234";
const TOP = Number(process.env.TOP ?? 8);

interface Got {
  url: string;
  status: number;
  type: string;
  encoding: string;
  /** Bytes of the body as sent. */
  wire: number;
  /** Bytes once unpacked. */
  raw: number;
  body: Buffer;
  /** The answer's `Link` header: preloads the server asks for outside the HTML. */
  link: string;
}

/** One GET, asking for a compressed answer and not unpacking it until the bytes are counted. */
function get(url: string, cookie?: string, hops = 0): Promise<Got> {
  return new Promise((resolve, reject) => {
    const u = new URL(url, BASE);
    const req = (u.protocol === "https:" ? https : http).get(u, { headers: { "accept-encoding": "br, gzip", accept: "*/*", ...(cookie ? { cookie } : {}), "user-agent": "page-weight" } }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location && hops < 5) {
        res.resume();
        return resolve(get(new URL(res.headers.location, u).toString(), cookie, hops + 1));
      }
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const sent = Buffer.concat(chunks);
        const encoding = String(res.headers["content-encoding"] ?? "");
        let body = sent;
        try {
          if (encoding === "br") body = brotliDecompressSync(sent);
          else if (encoding === "gzip") body = gunzipSync(sent);
          else if (encoding === "deflate") body = inflateSync(sent);
        } catch {
          // Counted as sent; left packed.
        }
        resolve({ url: u.pathname + u.search, status, type: String(res.headers["content-type"] ?? "").split(";")[0], encoding: encoding || "none", wire: sent.length, raw: body.length, body, link: String(res.headers.link ?? "") });
      });
      res.on("error", reject);
    });
    req.on("error", reject);
  });
}

const kind = (g: Got) => (/javascript/.test(g.type) || g.url.includes(".js") ? "scripts" : /css/.test(g.type) || g.url.includes(".css") ? "styles" : /font|woff/.test(g.type + g.url) ? "fonts" : /html/.test(g.type) ? "page" : "other");
const kb = (n: number) => (n / 1024).toFixed(1).padStart(7);

async function weigh(name: string, path: string, cookie?: string) {
  const page = await get(path, cookie);
  if (page.status !== 200) throw new Error(`${name}: ${path} answered ${page.status}`);
  const assets = assetsOf(page.body.toString("utf8"), page.link);
  const files = [page, ...(await Promise.all(assets.now.map((a) => get(a, cookie))))];
  const skipped = await Promise.all(assets.old.map((a) => get(a, cookie)));
  const bad = files.filter((f) => f.status !== 200);
  if (bad.length) throw new Error(`${name}: could not fetch ${bad.map((b) => `${b.url} (${b.status})`).join(", ")}`);
  const by: Record<string, { n: number; wire: number; raw: number }> = {};
  for (const f of files) {
    const k = (by[kind(f)] ??= { n: 0, wire: 0, raw: 0 });
    k.n++;
    k.wire += f.wire;
    k.raw += f.raw;
  }
  const total = { n: files.length, wire: files.reduce((n, f) => n + f.wire, 0), raw: files.reduce((n, f) => n + f.raw, 0) };
  console.log(`\n${name}  ${path}`);
  console.log(`  ${"".padEnd(10)} ${"files".padStart(5)} ${"on wire".padStart(10)} ${"unpacked".padStart(10)}`);
  for (const k of ["page", "scripts", "styles", "fonts", "other"]) if (by[k]) console.log(`  ${k.padEnd(10)} ${String(by[k].n).padStart(5)} ${kb(by[k].wire)} KB ${kb(by[k].raw)} KB`);
  console.log(`  ${"total".padEnd(10)} ${String(total.n).padStart(5)} ${kb(total.wire)} KB ${kb(total.raw)} KB`);
  const packed = files.filter((f) => f.encoding !== "none").length;
  if (packed < files.length) console.log(`  (${files.length - packed} of ${files.length} files were sent without compression)`);
  for (const f of [...files].sort((a, b) => b.wire - a.wire).slice(0, TOP)) console.log(`    ${kb(f.wire)} KB  ${f.encoding.padEnd(4)}  ${f.url.length > 78 ? "…" + f.url.slice(-77) : f.url}`);
  if (skipped.length) console.log(`  not counted, old browsers only: ${skipped.map((f) => `${kb(f.wire).trim()} KB ${f.url.split("/").pop()}`).join(", ")}`);
  const slim = ({ url, wire, raw, encoding, type }: Got) => ({ url, wire, raw, encoding, type });
  return { name, path, total, by, files: files.map(slim), oldBrowsersOnly: skipped.map(slim) };
}

async function main() {
  const ready = await get("/readyz").catch(() => null);
  const version = ready ? ((JSON.parse(ready.body.toString("utf8")) as { version?: string }).version ?? "?") : "?";
  console.log(`Page weight against ${BASE} (version ${version})`);
  if (version === "dev") console.log("  This is a development server: its code is not minified, so these numbers are far larger than what players get.");

  if (process.env.PATHS) {
    const pages = [];
    for (const path of process.env.PATHS.split(",").map((p) => p.trim()).filter(Boolean)) pages.push(await weigh(path.split("/")[1] || "home", path));
    if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify({ base: BASE, version, pages }, null, 2));
    return;
  }

  const login = await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }), redirect: "manual" });
  if (!login.ok) throw new Error(`could not sign in as ${EMAIL} (${login.status})`);
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  const api = async (path: string, init: RequestInit = {}) => (await fetch(BASE + path, { ...init, headers: { "content-type": "application/json", cookie } })).json();
  const boards = (await api("/api/boards")) as { boards: { id: string; title: string }[] };
  const board = boards.boards.find((b) => b.title === DEMO_TITLE) ?? boards.boards[0];
  if (!board) throw new Error("the account has no board to play");
  const game = (await api("/api/games", { method: "POST", body: JSON.stringify({ boardId: board.id }) })) as { code: string };

  const pages = [await weigh("Phone", `/play/${game.code}`), await weigh("Big screen", `/display/${game.code}`), await weigh("Host screen", `/host/${game.code}`, cookie), await weigh("Join page", "/join")];
  if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify({ base: BASE, version, pages }, null, 2));

  const budget = Number(process.env.BUDGET_PLAY_KB ?? 0);
  const play = pages[0].total.wire / 1024;
  if (budget > 0) {
    if (play > budget) {
      console.error(`\nFAIL: the phone's page is ${play.toFixed(1)} KB on the wire, over the budget of ${budget} KB.`);
      process.exit(1);
    }
    console.log(`\nThe phone's page is ${play.toFixed(1)} KB on the wire, within the budget of ${budget} KB.`);
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
