import { Client } from "pg";
import { dbSettings } from "./dbAdapter";
import { logEvent } from "./log";

/**
 * One copy of the server per database.
 *
 * A running game lives in this process's memory (the buzz queue, timers, who is connected),
 * and so do the rate limits. Two copies serving one database would each hold their own half
 * of a game: players split between them, two sets of timers, saves overwriting each other.
 * Nothing in the app shares that state between processes, so a second copy must not serve.
 *
 * The guard is a Postgres advisory lock held on a connection of its own for as long as the
 * process lives. Postgres frees it the moment that connection ends, however the process dies.
 *
 *  - The copy that holds the lock serves as normal.
 *  - A copy that starts while another holds it is a standby: it answers /healthz, says so on
 *    /readyz, refuses everything else, and takes over within seconds once the lock is free
 *    (for example while a new version starts as the old one stops).
 *  - A copy that held the lock and lost its connection (Postgres restarted) keeps serving its
 *    games from memory and takes the lock back. If another copy got it first, both are now
 *    serving: that is logged as server.twoCopies and /readyz reports not ok until one is gone.
 *
 * ALLOW_SECOND_COPY=1 switches the guard off.
 */

/** Any fixed number; the two-integer form keeps clear of single-key locks other tools may take. */
const LOCK = [0x7470, 0x6c6f636b] as const; // "tp", "lock"
const RETRY_MS = 3_000;

export type CopyState = "only" | "standby" | "twoCopies" | "off";

/** What the guard needs from a database connection; `pg.Client` in the server, a fake in tests. */
export interface LockConn {
  connect(): Promise<unknown>;
  query(text: string, values: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<unknown>;
  on(event: "error" | "end", fn: () => void): unknown;
}

export class SingleCopy {
  private conn: LockConn | null = null;
  private holding = false;
  /** True once this copy has ever held the lock: from then on it serves, whatever happens. */
  private served = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private lastSaid: CopyState | null = null;

  constructor(
    private open: () => LockConn,
    private retryMs = RETRY_MS,
    private off = process.env.ALLOW_SECOND_COPY === "1",
  ) {}

  get state(): CopyState {
    if (this.off) return "off";
    if (this.holding) return "only";
    if (!this.served) return "standby";
    // Lost the connection and has not got the lock back: another copy holds it only if a try failed.
    return this.contended ? "twoCopies" : "only";
  }
  private contended = false;

  /** True when this copy may serve requests and sockets. */
  get serving(): boolean {
    return this.state !== "standby";
  }

  /** Tries once now, then keeps trying in the background. Resolves after the first try. */
  async start(): Promise<CopyState> {
    if (this.off) return "off";
    await this.attempt();
    return this.state;
  }

  private async attempt(): Promise<void> {
    if (this.stopped || this.holding) return;
    let conn: LockConn | null = null;
    try {
      conn = this.open();
      const lost = () => {
        if (this.conn !== conn) return;
        this.conn = null;
        this.holding = false;
        this.again();
      };
      conn.on("error", lost);
      conn.on("end", lost);
      await conn.connect();
      const { rows } = await conn.query("SELECT pg_try_advisory_lock($1, $2) AS got", [...LOCK]);
      if (rows[0]?.got === true) {
        this.conn = conn;
        this.holding = true;
        this.served = true;
        this.contended = false;
        this.say();
        return;
      }
      this.contended = true;
      await conn.end().catch(() => {});
    } catch {
      // The database is away: not evidence of another copy. Keep the last answer and try again.
      await conn?.end().catch(() => {});
    }
    this.say();
    this.again();
  }

  private again() {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.attempt();
    }, this.retryMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  /** One log line each time the answer changes, not one per try. */
  private say() {
    const state = this.state;
    if (state === this.lastSaid) return;
    const before = this.lastSaid;
    this.lastSaid = state;
    if (state === "standby") {
      console.warn("[startup] another copy of the server is running on this database. This copy is on standby and will take over when the other one stops.");
      logEvent("server.standby", {});
    } else if (state === "twoCopies") {
      console.error("[server] TWO COPIES of the server are serving this database. Games will misbehave: stop one of them.");
      logEvent("server.twoCopies", {});
    } else if (before === "standby") {
      console.log("[startup] the other copy has stopped; this copy is serving now.");
      logEvent("server.tookOver", {});
    } else if (before === "twoCopies") {
      logEvent("server.oneCopyAgain", {});
    }
  }

  /** Lets go of the lock (on shutdown), so the next copy does not wait for the connection to drop. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    const conn = this.conn;
    this.conn = null;
    this.holding = false;
    await conn?.end().catch(() => {});
  }
}

/** The guard for this process, on the database in DATABASE_URL. */
export function singleCopy(url = process.env.DATABASE_URL): SingleCopy {
  return new SingleCopy(() => {
    const { connectionString } = dbSettings(url);
    return new Client({ connectionString, application_name: "triviapig-single-copy", keepAlive: true, connectionTimeoutMillis: 5_000 }) as unknown as LockConn;
  });
}
