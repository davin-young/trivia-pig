import { appendFile, mkdir, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";

/**
 * The event log: one JSON object per line, for answering "what happened in that game?" after
 * the fact. Who connected and dropped (and why), which actions the game refused, and what the
 * phones themselves reported (see /api/client-log).
 *
 * Lines go to stdout (docker logs) and, when LOG_DIR is set, to a file per day in that folder.
 * The files matter: docker throws a container's log away when a deploy replaces the container,
 * which is exactly when you want to read it.
 */

const MAX_STRING = 300;
const KEEP_DAYS = Math.max(1, Number(process.env.LOG_KEEP_DAYS) || 14);
const FILE = /^events-(\d{4}-\d{2}-\d{2})\.jsonl$/;

/** Cut a value down to something safe and small to log: short strings, shallow objects. */
export function clean(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return v.length > MAX_STRING ? `${v.slice(0, MAX_STRING)}…` : v;
  if (typeof v === "number" || typeof v === "boolean" || v === null || v === undefined) return v;
  if (v instanceof Error) return clean(v.message);
  if (depth >= 2) return undefined;
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => clean(x, depth + 1));
  if (typeof v === "object") return Object.fromEntries(Object.entries(v).slice(0, 24).map(([k, x]) => [k.slice(0, 40), clean(x, depth + 1)]));
  return String(v).slice(0, MAX_STRING);
}

/** "iPhone Safari", "Android Chrome", "Windows Firefox": enough to tell devices apart in a log. */
export function deviceOf(userAgent: string | string[] | undefined): string {
  const ua = [userAgent].flat().join(" ");
  if (!ua) return "unknown";
  const os = /iPhone|iPod/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS X|Macintosh/.test(ua) ? "Mac" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "other";
  const browser = /Edg(e|A|iOS)?\//.test(ua) ? "Edge" : /FxiOS|Firefox\//.test(ua) ? "Firefox" : /SamsungBrowser/.test(ua) ? "Samsung" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  return browser ? `${os} ${browser}` : os;
}

class FileSink {
  private queue: string[] = [];
  private timer: NodeJS.Timeout | null = null;
  private writing: Promise<void> = Promise.resolve();
  private ready = false;
  private broken = false;
  private prunedOn = "";

  constructor(private dir: string) {}

  write(line: string) {
    if (this.broken) return;
    this.queue.push(line);
    if (this.queue.length > 5000) this.queue.splice(0, this.queue.length - 5000);
    this.timer ??= setTimeout(() => void this.flush(), 1000);
    this.timer.unref?.();
  }

  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.queue.length || this.broken) return this.writing;
    const lines = this.queue;
    this.queue = [];
    const day = new Date().toISOString().slice(0, 10);
    this.writing = this.writing
      .then(async () => {
        if (!this.ready) {
          await mkdir(this.dir, { recursive: true });
          this.ready = true;
        }
        await appendFile(join(this.dir, `events-${day}.jsonl`), `${lines.join("\n")}\n`);
        if (this.prunedOn !== day) {
          this.prunedOn = day;
          await this.prune();
        }
      })
      .catch((err) => {
        // Logging must never take the game down: say so once and carry on with stdout only.
        this.broken = true;
        console.error("[log] cannot write to %s; keeping to stdout only:", this.dir, err instanceof Error ? err.message : err);
      });
    return this.writing;
  }

  private async prune() {
    const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
    for (const name of await readdir(this.dir)) {
      const day = FILE.exec(name)?.[1];
      if (day && day < cutoff) await unlink(join(this.dir, name)).catch(() => {});
    }
  }
}

// server.ts and the Next route handlers are separate module graphs in one process: share the sink.
const g = globalThis as unknown as { __eventLogSink?: FileSink | null };
function sink(): FileSink | null {
  if (g.__eventLogSink === undefined) g.__eventLogSink = process.env.LOG_DIR ? new FileSink(process.env.LOG_DIR) : null;
  return g.__eventLogSink;
}

const quiet = !!process.env.VITEST;

/** Record one event. `fields` are trimmed, so it is safe to pass text that came from a client. */
export function logEvent(ev: string, fields: Record<string, unknown> = {}) {
  if (quiet) return;
  const line = JSON.stringify({ t: new Date().toISOString(), ev, ...(clean(fields) as Record<string, unknown>) });
  console.log(line);
  sink()?.write(line);
}

/** Write out whatever is still waiting (before the process exits). */
export function flushLog(): Promise<void> {
  return sink()?.flush() ?? Promise.resolve();
}
