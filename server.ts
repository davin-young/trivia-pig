/**
 * Single long-lived process: Next.js (pages + API routes) and Socket.IO on one port.
 * Run with `npm run dev` (tsx watch) or `npm start` after `npm run build`.
 *
 * Built to be supervised (Docker `restart: unless-stopped`): every game action is
 * written through to Postgres, so whenever this process dies and comes back,
 * clients reconnect on their own and the game resumes from the saved log.
 */
import { createServer } from "node:http";
import next from "next";
import { Server } from "socket.io";
import { attachSocketServer } from "@/server/socket";
import { getManager } from "@/server/live";
import { env } from "@/server/env";
import { bodyLimitFor, capRequestBody } from "@/server/bodyLimit";
import { CLIENT_IP_HEADER, resolveClientIp } from "@/server/rateLimit";
import { prisma } from "@/server/db";
import { checkDbEncoding, dbReady, startJanitor, startWatchdog, waitForDb, withTimeout } from "@/server/ops";
import { flushLog, holdLogWhile, logEvent } from "@/server/log";
import { StaticBrotli } from "@/server/staticBrotli";
import { watchEventLoop } from "@/server/metrics";
import { singleCopy } from "@/server/singleCopy";

const dev = process.env.NODE_ENV !== "production";
const port = env.port;
const hostname = process.env.HOST ?? "0.0.0.0";
const version = process.env.APP_VERSION || "dev";
const startedAt = Date.now();
let shuttingDown = false;

async function main() {
  // Validate secrets early so a misconfigured prod container fails fast.
  void env.secret;

  if (!(await waitForDb(dev ? 3 : 30))) {
    throw new Error("Database is not reachable (check DATABASE_URL and that Postgres is up)");
  }
  void checkDbEncoding();
  // One copy per database: a second one waits as a standby (src/server/singleCopy.ts).
  const copy = singleCopy();
  await copy.start();

  // Only a built app has files that never change; in development they are rebuilt as you type.
  const staticBrotli = dev ? null : new StaticBrotli();
  const app = next({ dev, hostname, port });
  const handle = app.getRequestHandler();
  await app.prepare();

  const httpServer = createServer((req, res) => {
    const path = req.url?.split("?")[0];
    // Liveness: the process is up and serving. Used by the Docker HEALTHCHECK.
    if (path === "/healthz") {
      res.writeHead(shuttingDown ? 503 : 200, { "content-type": "text/plain", "cache-control": "no-store" });
      res.end(shuttingDown ? "shutting down" : "ok");
      return;
    }
    // Readiness + status: also checks the database. For uptime monitors.
    if (path === "/readyz") {
      void dbReady().then((db) => {
        const ok = db && !shuttingDown && (copy.state === "only" || copy.state === "off");
        res.writeHead(ok ? 200 : 503, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ ok, db, ...(copy.state === "standby" || copy.state === "twoCopies" ? { copy: copy.state } : {}), version, uptimeSec: Math.round((Date.now() - startedAt) / 1000), ...getManager().stats() }));
      });
      return;
    }
    if (!copy.serving) {
      res.writeHead(503, { "content-type": "text/plain", "cache-control": "no-store", "retry-after": "5" });
      res.end("Another copy of the server is running on this database. This one is on standby.");
      return;
    }
    // Route handlers key their rate limits on this header; the client's own copy never survives.
    req.headers[CLIENT_IP_HEADER] = resolveClientIp(req.headers, req.socket.remoteAddress, env.trustProxy);
    if (!capRequestBody(req, res, bodyLimitFor(path, env.maxUploadBytes))) return;
    const toNext = () =>
      handle(req, res).catch((err) => {
        // The method and URL come from the client: strip line breaks so a request cannot forge log lines.
        const clean = (v: string | undefined) => String(v).replace(/[\r\n]/g, "");
        console.error("[http] %s %s", clean(req.method), clean(req.url), err);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    // The app's own scripts and styles go out packed with brotli (smaller than Next's gzip).
    if (staticBrotli?.serve(req, res, path, () => void toNext())) return;
    void toNext();
  });
  // Cloudflare / reverse proxies reuse idle connections; outlive their keep-alive.
  httpServer.keepAliveTimeout = 75_000;
  httpServer.headersTimeout = 80_000;

  const io = new Server(httpServer, {
    path: "/socket.io",
    maxHttpBufferSize: 256 * 1024,
    pingInterval: 10_000,
    pingTimeout: 8_000,
    // Clients reconnecting within 2 minutes recover missed packets transparently.
    connectionStateRecovery: { maxDisconnectionDuration: 2 * 60_000, skipMiddlewares: false },
    cors: dev ? { origin: true, credentials: true } : undefined,
    // A standby takes no players: their page keeps retrying and lands on the copy that serves.
    allowRequest: (_req, done) => done(null, copy.serving),
  });
  attachSocketServer(io);

  httpServer.on("error", (err) => {
    console.error("[http] server error", err);
    process.exit(1);
  });
  httpServer.listen(port, hostname, () => {
    console.log(`> Trivia Pig ${version} ready on http://${hostname === "0.0.0.0" ? "localhost" : hostname}:${port} (${dev ? "dev" : "production"})`);
    logEvent("server.start", { version, logDir: process.env.LOG_DIR || undefined });
    // Pack the static files now, in the background, so the first phone does not wait for it.
    void staticBrotli?.warm().then((files) => logEvent("static.brotli", { files }));
  });

  startJanitor();
  watchEventLoop();
  // Nothing is written to the event log while a buzzer race is on: lines wait and go out after it.
  holdLogWhile(() => getManager().racing());
  const stopWatchdog = dev ? () => {} : startWatchdog();

  const shutdown = async (reason: string, code: number) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n${reason}: saving games and shutting down...`);
    // From here nothing waits: whatever is logged should be on disk before the process goes.
    holdLogWhile(null);
    logEvent("server.stop", { reason, version, ...getManager().stats() });
    void flushLog();
    // Never hang forever: Docker sends SIGKILL after its grace period anyway.
    const force = setTimeout(() => {
      console.error("Shutdown timed out; exiting.");
      process.exit(code || 1);
    }, 12_000);
    force.unref();
    stopWatchdog();
    // Disconnects every client (they auto-reconnect to the next process) and stops new connections.
    io.close();
    const saved = await withTimeout(
      getManager()
        .flushAll()
        .then(() => true),
      8000,
      false,
    );
    if (!saved) console.error("Some games could not be saved before exit (they keep their last saved step).");
    await withTimeout(copy.stop(), 1500, undefined);
    await withTimeout(prisma.$disconnect(), 2000, undefined);
    await withTimeout(flushLog(), 1500, undefined);
    process.exit(code);
  };
  process.on("SIGINT", () => void shutdown("SIGINT received", 0));
  process.on("SIGTERM", () => void shutdown("SIGTERM received", 0));
  // A bug in one request must not take down game night: log and carry on.
  process.on("unhandledRejection", (err) => {
    console.error("[unhandledRejection]", err);
    logEvent("server.error", { kind: "unhandledRejection", error: err instanceof Error ? err.message : String(err) });
  });
  // The process is in an unknown state: save what we have and let the supervisor restart us.
  process.on("uncaughtException", (err) => {
    console.error("[uncaughtException]", err);
    logEvent("server.error", { kind: "uncaughtException", error: err.message });
    void shutdown("Uncaught exception", 1);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
