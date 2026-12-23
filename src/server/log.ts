import { appendFile, mkdir, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { metrics } from "./metrics";

/**
 * The event log: one JSON object per line, for answering "what happened in that game?" after
 * the fact. Who connected and dropped (and why), which actions the game refused, and what the
 * phones themselves reported (see /api/client-log).
 *
 * Lines go to stdout (docker logs) and, when LOG_DIR is set, to a file per day in that folder.
 * The files matter: docker throws a container's log away when a deploy replaces the container,
 * which is exactly when you want to read it. The buzzer's detailed records (logDetail) go to
 * the files only when there are files: they are long, and stdout is for following along.
 *
 * Nothing is written in the middle of handling a message, and nothing at all while a buzzer
 * race is on (see LogGate): lines wait in memory and go out together a moment later, or once
 * the race is over, each with the time it was made.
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

/** How often to look whether the lines that are waiting can go. */
export const HOLD_CHECK_MS = 200;
/** Lines are never held longer than this or in greater number, race or no race. */
export const MAX_HOLD_MS = 20_000;
export const MAX_HELD_LINES = 4000;

export class FileSink {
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

  /** The folder cannot be written to: stdout is all there is. */
  get isBroken(): boolean {
    return this.broken;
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

/**
 * Takes log lines as they are made and writes them a moment later, together and in order:
 * never in the middle of whatever made them, and not at all while the game is busy with a
 * buzzer race.
 *
 * Every press goes through the server's one thread. Writing a line to stdout is a system call
 * on that thread, and it waits for as long as whatever reads the log (docker) is behind. Not
 * much, but there is no reason for a press, or the news of who got in, to wait behind it at
 * all: a line is just as good a moment later, and it carries the time it was made, not the
 * time it was written.
 */
export class LogGate<T = string> {
  private lines: (T | (() => T))[] = [];
  private since = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: (() => boolean) | null = null;

  constructor(
    private put: (lines: T[]) => void,
    private clock: () => number = Date.now,
    /** Told each time lines are let out: how many, and how long the first one waited. */
    private released?: (lines: number, waitedMs: number) => void,
  ) {}

  private out(lines: (T | (() => T))[]) {
    const text: T[] = [];
    for (const line of lines) {
      try {
        text.push(typeof line === "function" ? (line as () => T)() : line);
      } catch {
        // One record that cannot be put into words is not worth the others.
      }
    }
    if (text.length) this.put(text);
  }

  /** Say when lines must wait. */
  holdWhile(busy: (() => boolean) | null) {
    this.busy = busy;
    // Told to hold nothing (the server is stopping): what was waiting goes now.
    if (!busy) this.release();
  }

  private isBusy(): boolean {
    try {
      return !!this.busy?.();
    } catch {
      // Logging must never take the game down, and a gate that cannot tell lets everything through.
      return false;
    }
  }

  /** `line` may be a function: it is turned into text only when it is written. */
  write(line: T | (() => T)) {
    if (!this.lines.length) this.since = this.clock();
    this.lines.push(line);
    if (this.lines.length >= MAX_HELD_LINES) return this.release();
    this.timer ??= setInterval(() => {
      if (!this.isBusy() || this.clock() - this.since >= MAX_HOLD_MS) this.release();
    }, HOLD_CHECK_MS);
    (this.timer as { unref?: () => void }).unref?.();
  }

  /** Let out whatever is waiting, now. */
  release() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const lines = this.lines;
    this.lines = [];
    if (!lines.length) return;
    this.out(lines);
    this.released?.(lines.length, this.clock() - this.since);
  }

  get waiting(): number {
    return this.lines.length;
  }
}

// server.ts and the Next route handlers are separate module graphs in one process: share the sink and the gate.
export type Line = { text: string; detail?: boolean };

/**
 * Where a batch of lines goes. With a log folder that works, the detailed records go to the
 * files only: they are long and many, and stdout (docker logs) stays something a person can
 * follow. Without one, or when it cannot be written to, everything goes to stdout.
 */
export function route(lines: Line[], files: boolean): { shown: string[]; filed: string[] } {
  return { shown: (files ? lines.filter((l) => !l.detail) : lines).map((l) => l.text), filed: files ? lines.map((l) => l.text) : [] };
}

/** One line of the log. Its own two fields, the time and what it is, cannot be written over by a field of the same name. */
export function lineOf(t: string, ev: string, fields: Record<string, unknown>): string {
  return JSON.stringify({ ...{ t, ev }, ...fields, t, ev });
}
const g = globalThis as unknown as { __eventLogSink?: FileSink | null; __eventLogGate?: LogGate<Line> };
function sink(): FileSink | null {
  if (g.__eventLogSink === undefined) g.__eventLogSink = process.env.LOG_DIR ? new FileSink(process.env.LOG_DIR) : null;
  return g.__eventLogSink;
}
function gate(): LogGate<Line> {
  return (g.__eventLogGate ??= new LogGate<Line>(
    (lines) => {
      const files = sink();
      const { shown, filed } = route(lines, !!files && !files.isBroken);
      // One write for all of them, to stdout and to the file.
      if (shown.length) console.log(shown.join("\n"));
      for (const text of filed) files?.write(text);
      if (filed.length) void files?.flush();
    },
    Date.now,
    (lines, waitedMs) => {
      metrics.observe("log.held.lines", lines);
      metrics.observe("log.held.ms", waitedMs);
    },
  ));
}

/** Hold the log back while `busy` says so (server.ts: while any game has a buzzer race on). */
export function holdLogWhile(busy: (() => boolean) | null) {
  gate().holdWhile(busy);
}

const quiet = !!process.env.VITEST;

/** Record one event. `fields` are trimmed, so it is safe to pass text that came from a client. */
export function logEvent(ev: string, fields: Record<string, unknown> = {}) {
  if (quiet) return;
  gate().write({ text: lineOf(new Date().toISOString(), ev, clean(fields) as Record<string, unknown>) });
}

/**
 * Record one event in full: nothing is cut. For the detailed timing records, which are lists
 * of some length and depth. Only for data that is bounded already: made by the server, or
 * checked against a schema with limits when it came from a client.
 */
export function logDetail(ev: string, fields: Record<string, unknown> = {}) {
  if (quiet) return;
  const t = new Date().toISOString();
  // Put into words when it is written, not now: `fields` must be the caller's to give away.
  gate().write(() => ({ text: lineOf(t, ev, fields), detail: true }));
}

/** Write out whatever is still waiting (before the process exits). */
export function flushLog(): Promise<void> {
  gate().release();
  return sink()?.flush() ?? Promise.resolve();
}
