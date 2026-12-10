import { sendNotification, setVapidDetails } from "web-push";
import { activePlayers, contestantIds, contestantOf } from "@/engine/reducer";
import type { GameState } from "@/engine/types";
import { gameNow } from "@/shared/clock";
import { env } from "./env";
import { logEvent } from "./log";

/**
 * Lock-screen alerts (Web Push) for players whose phone is not connected right now: a locked
 * iPhone drops the socket, so the in-page ping never reaches it. Subscriptions live in memory on
 * the live game; a phone sends its own again every time it reconnects.
 */

export interface PushSubscriptionJson {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushMessage {
  title: string;
  body: string;
  tag: string;
  /** Buzz again even when a notification with the same tag is still showing. */
  renotify?: boolean;
  url: string;
}

export interface Alert {
  playerId: string;
  /** Sent once per key per player (an undo and redo does not send it twice). */
  key: string;
  kind: "buzzers" | "dailyDouble" | "finalWager" | "ended";
  title: string;
  body: string;
}

/** At most one "buzzers are open" alert per player in this window. */
export const BUZZER_ALERT_GAP_MS = 20_000;

// Push services browsers use today. The server posts to whatever endpoint a phone sends, so only
// these hosts are accepted (otherwise a client could make the server call internal addresses).
const PUSH_HOSTS = ["fcm.googleapis.com", "push.apple.com", "push.services.mozilla.com", "notify.windows.com"];

export function isPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port) return false;
  return PUSH_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`));
}

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] ?? s[v] ?? s[0]);
}

/** Every alert the current state calls for, for every human player (connected or not). */
export function alertsFor(s: GameState): Alert[] {
  const out: Alert[] = [];
  const humans = activePlayers(s).filter((p) => !p.bot);
  const c = s.clue;
  if (s.phase === "clue" && c && !s.paused) {
    if (c.stage === "open" && !c.dailyDouble && !c.allPlay) {
      for (const p of humans) {
        const cid = contestantOf(s, p.id);
        if (!cid || (!s.settings.allowRebuzz && c.attempted.includes(cid))) continue;
        out.push({ playerId: p.id, key: `buzzers:${c.id}:${c.openedAt ?? 0}`, kind: "buzzers", title: "Buzzers are open", body: "Buzzers are open: get back in!" });
      }
    }
    if (c.dailyDouble && c.dailyDouble.wager === null && c.stage !== "revealed") {
      for (const p of humans) {
        if (contestantOf(s, p.id) !== c.dailyDouble.contestantId) continue;
        out.push({ playerId: p.id, key: `dd:${c.id}`, kind: "dailyDouble", title: "Daily Double!", body: "It's your Daily Double: time to wager." });
      }
    }
  }
  const f = s.final;
  if (s.phase === "final" && f && (f.stage === "category" || f.stage === "clue")) {
    for (const p of humans) {
      const cid = contestantOf(s, p.id);
      if (!cid || !f.eligible.includes(cid) || f.wagers[cid] !== undefined) continue;
      out.push({ playerId: p.id, key: "finalWager", kind: "finalWager", title: "Final round", body: "Time to place your final wager: get back in!" });
    }
  }
  if (s.phase === "finished") {
    const ranked = [...contestantIds(s)].sort((a, b) => (s.scores[b] ?? 0) - (s.scores[a] ?? 0));
    for (const p of humans) {
      const place = ranked.indexOf(contestantOf(s, p.id) ?? "") + 1;
      const body = place === 1 ? "You won! 🏆" : place ? `You finished ${ordinal(place)} of ${ranked.length}.` : "See the final scores.";
      out.push({ playerId: p.id, key: "ended", kind: "ended", title: "Game over", body });
    }
  }
  return out;
}

export type SendFn = (sub: PushSubscriptionJson, payload: string, ttlSec: number) => Promise<unknown>;

/** The push service says the subscription is gone for good. */
export function isGone(err: unknown): boolean {
  const code = (err as { statusCode?: number } | null)?.statusCode;
  return code === 404 || code === 410;
}

let vapidSet = false;
const sendWebPush: SendFn = (sub, payload, ttlSec) => {
  if (!vapidSet) {
    setVapidDetails(env.vapidSubject, env.vapidPublicKey, env.vapidPrivateKey);
    vapidSet = true;
  }
  return sendNotification(sub, payload, { TTL: ttlSec, urgency: "high" });
};

export class PushAlerts {
  private subs = new Map<string, PushSubscriptionJson>();
  private sent = new Set<string>();
  private lastBuzzerAt = new Map<string, number>();

  constructor(
    private readonly code: string,
    private readonly send: SendFn = sendWebPush,
    private readonly enabled = () => env.pushEnabled,
  ) {}

  subscribe(playerId: string, sub: PushSubscriptionJson | null) {
    if (sub) this.subs.set(playerId, sub);
    else this.subs.delete(playerId);
  }

  has(playerId: string) {
    return this.subs.has(playerId);
  }

  /** Called after every change: alerts players who have a subscription and no live connection. */
  notify(s: GameState, online: ReadonlySet<string | null | undefined>, now = gameNow()) {
    if (!this.enabled() || !this.subs.size) return;
    for (const a of alertsFor(s)) {
      const once = `${a.playerId}:${a.key}`;
      const sub = this.subs.get(a.playerId);
      // A connected phone gets the in-page alert. Not marked as sent: if it drops while the moment
      // still holds (a wager not yet placed), the next change reaches it.
      if (this.sent.has(once) || !sub || online.has(a.playerId)) continue;
      this.sent.add(once);
      if (a.kind === "buzzers") {
        if (now - (this.lastBuzzerAt.get(a.playerId) ?? -Infinity) < BUZZER_ALERT_GAP_MS) continue;
        this.lastBuzzerAt.set(a.playerId, now);
      }
      this.deliver(a, sub);
    }
    if (this.sent.size > 5000) this.sent.clear();
  }

  /** Fire and forget: a slow or failing push service never holds up the game. */
  private deliver(a: Alert, sub: PushSubscriptionJson) {
    const msg: PushMessage = { title: a.title, body: a.body, tag: `tp:${this.code}:${a.kind}`, renotify: a.kind === "buzzers", url: `/play/${this.code}` };
    // A buzzer alert is useless a minute later; a result can wait.
    const ttl = a.kind === "buzzers" ? 30 : a.kind === "ended" ? 3600 : 300;
    void this.send(sub, JSON.stringify(msg), ttl).then(
      () => logEvent("push.sent", { game: this.code, player: a.playerId, kind: a.kind }),
      (err: unknown) => {
        if (isGone(err) && this.subs.get(a.playerId) === sub) this.subs.delete(a.playerId);
        logEvent("push.failed", { game: this.code, player: a.playerId, kind: a.kind, status: (err as { statusCode?: number })?.statusCode, gone: isGone(err) || undefined });
      },
    );
  }
}
