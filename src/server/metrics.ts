/**
 * How long things take and how big they are, measured where they happen.
 *
 * Always on and kept in memory: adding a number is a few array writes. Nothing here is about
 * who a person is; a series is named for a kind of thing ("wire.out.player.state"), never for a
 * player. Read it at /api/admin/metrics or on the host's Speed panel; the event log has a line
 * for each buzz decision and each clue (docs/BUZZER.md).
 *
 * Series in use (ms unless it says bytes):
 *   wire.<out|in>.<role>.<message>   bytes of each message, by who it went to
 *   handle.<event>                   a client event, from arriving to answered
 *   broadcast                        building and sending the state to every screen
 *   buzz.wait                        first press arriving -> who got in decided
 *   buzz.credit                      how far before its arrival a press was dated
 *   buzz.held                        presses in one decision
 *   open.late                        buzzers opened this long after the planned moment
 *   open.lead                        advance notice given before the buzzers opened
 *   rtt.<role>                       round trip to a screen, measured from here
 *   client.<role>.openLag            the server opened -> that screen showed it (told by the screen)
 *   client.player.ack|result|paint   press -> answer landed / result known / on the glass
 *   client.player.input              how long the page kept a press waiting before handling it
 *   static.brotli.saved              bytes saved on a static file by packing it with brotli
 *   loop.lag                         how late the server's own timers ran: the worst in each two seconds
 *   client.<role>.clockErr           how well a screen knows the server's clock
 */

const RING = 512;

export interface Summary {
  n: number;
  mean: number;
  p50: number;
  p90: number;
  p99: number;
  max: number;
  /** Sum of everything added (total bytes, for the wire series). */
  sum: number;
}

/** A run of numbers: totals for all of it, percentiles over the latest few hundred. */
export class Series {
  n = 0;
  sum = 0;
  max = 0;
  private ring: number[] = [];
  private at = 0;

  add(v: number) {
    if (!Number.isFinite(v)) return;
    this.n++;
    this.sum += v;
    if (v > this.max) this.max = v;
    if (this.ring.length < RING) this.ring.push(v);
    else {
      this.ring[this.at] = v;
      this.at = (this.at + 1) % RING;
    }
  }

  /** The largest of the latest `k`. */
  recentMax(k: number): number {
    const n = this.ring.length;
    let m = 0;
    for (let i = 1; i <= Math.min(k, n); i++) m = Math.max(m, this.ring[(n < RING ? n - i : this.at - i + RING) % RING]);
    return round(m);
  }

  summary(): Summary {
    const s = [...this.ring].sort((a, b) => a - b);
    const p = (q: number) => (s.length ? round(s[Math.min(s.length - 1, Math.floor(q * s.length))]) : 0);
    return { n: this.n, mean: this.n ? round(this.sum / this.n) : 0, p50: p(0.5), p90: p(0.9), p99: p(0.99), max: round(this.max), sum: round(this.sum) };
  }
}

const round = (n: number) => Math.round(n * 10) / 10;

export class Metrics {
  private series = new Map<string, Series>();
  since = Date.now();

  observe(name: string, value: number) {
    let s = this.series.get(name);
    if (!s) {
      // Never let the list of series grow without end, whatever is passed in.
      if (this.series.size >= 400) return;
      this.series.set(name, (s = new Series()));
    }
    s.add(value);
  }

  /** Time a piece of work: `const done = metrics.timer("broadcast"); ...; done();` */
  timer(name: string): () => number {
    const t0 = performance.now();
    return () => {
      const ms = performance.now() - t0;
      this.observe(name, ms);
      return ms;
    };
  }

  /**
   * One Socket.IO message as it goes on (or comes off) the wire. `known`: the names to keep
   * apart. What a client sends can carry any name at all; made-up ones are counted together,
   * so they cannot use up the room there is for series.
   */
  wire(dir: "out" | "in", role: string, data: unknown, known?: ReadonlySet<string>) {
    if (typeof data !== "string") return;
    const name = messageName(data);
    this.observe(`wire.${dir}.${role}.${!known || name === "ack" || known.has(name) ? name : "other"}`, Buffer.byteLength(data) + 1);
  }

  get(name: string): Summary | null {
    return this.series.get(name)?.summary() ?? null;
  }

  /** The largest of the latest `k` in that series (0 when it has none). */
  recentMax(name: string, k: number): number {
    return this.series.get(name)?.recentMax(k) ?? 0;
  }

  snapshot(prefix = ""): Record<string, Summary> {
    const out: Record<string, Summary> = {};
    for (const name of [...this.series.keys()].sort()) if (name.startsWith(prefix)) out[name] = this.series.get(name)!.summary();
    return out;
  }

  reset() {
    this.series.clear();
    this.since = Date.now();
  }
}

/** The event a Socket.IO packet carries, read from its first few characters: `2["state",...` or `23["rtt"` or `3` + id (an answer). */
export function messageName(data: string): string {
  const type = data.charCodeAt(0) - 48;
  if (type === 3) return "ack";
  if (type !== 2) return "other";
  const open = data.indexOf('["', 1);
  if (open < 0 || open > 12) return "other";
  const close = data.indexOf('"', open + 2);
  if (close < 0 || close - open > 40) return "other";
  return data.slice(open + 2, close);
}

/**
 * How late the server's own timers run. Everything about a buzz passes through one thread: a
 * slow piece of work anywhere (a big save, a page render) delays every press behind it by as
 * much. A timer is set for every `every` ms and its lateness noted; the worst of each
 * `report` ms goes into `loop.lag`. Returns a function that stops it.
 */
export function watchEventLoop(m: Metrics = metrics, every = 10, report = 2000): () => void {
  let last = performance.now();
  let worst = 0;
  const tick = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last - every);
    last = now;
  }, every);
  const tell = setInterval(() => {
    m.observe("loop.lag", Math.max(0, worst));
    worst = 0;
  }, report);
  tick.unref?.();
  tell.unref?.();
  return () => {
    clearInterval(tick);
    clearInterval(tell);
  };
}

// One per process. Next's routes and the socket server are separate bundles of this file, so it lives on globalThis.
const g = globalThis as unknown as { __jpMetrics?: Metrics };
export const metrics: Metrics = (g.__jpMetrics ??= new Metrics());
