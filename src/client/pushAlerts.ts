"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { Ack, ClientEvent, ClientPayload } from "@/shared/protocol";

type Emit = <E extends ClientEvent>(event: E, payload: ClientPayload<E>) => Promise<Ack>;

/**
 * off: the server has no keys. unsupported: no Web Push in this browser. install: iPhone/iPad in
 * the browser, where push only works for the Home Screen app. ready: can be turned on.
 */
export type PushStatus = "checking" | "off" | "unsupported" | "install" | "ready" | "denied" | "on" | "error";

let status: PushStatus = "checking";
let message: string | null = null;
const listeners = new Set<() => void>();
function set(next: PushStatus, msg: string | null = null) {
  status = next;
  message = msg;
  for (const l of listeners) l();
}

let keyP: Promise<string | null> | null = null;
function serverKey(): Promise<string | null> {
  keyP ??= fetch("/api/push")
    .then((r) => (r.ok ? r.json() : { key: null }))
    .then((d: { key?: string | null }) => d.key ?? null)
    .catch(() => {
      keyP = null;
      return null;
    });
  return keyP;
}

export function isIos(): boolean {
  const n = navigator as Navigator & { standalone?: boolean };
  return /iPad|iPhone|iPod/.test(n.userAgent) || (n.platform === "MacIntel" && n.maxTouchPoints > 1);
}

export function isStandalone(): boolean {
  return (navigator as Navigator & { standalone?: boolean }).standalone === true || !!window.matchMedia?.("(display-mode: standalone)").matches;
}

function supported(): boolean {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

function toKey(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function asJson(sub: PushSubscription) {
  const j = sub.toJSON();
  return { endpoint: sub.endpoint, keys: { p256dh: j.keys?.p256dh ?? "", auth: j.keys?.auth ?? "" } };
}

async function existing(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration("/");
  return (await reg?.pushManager.getSubscription()) ?? null;
}

let refreshing: Promise<void> | null = null;
/** Work out where this phone stands, and hand an existing subscription to the server again (it keeps them in memory only). */
function refresh(emit: Emit): Promise<void> {
  refreshing ??= check(emit).finally(() => (refreshing = null));
  return refreshing;
}

async function check(emit: Emit) {
  if (!(await serverKey())) return set("off");
  if (!supported()) return set(isIos() && !isStandalone() ? "install" : "unsupported");
  if (Notification.permission === "denied") return set("denied");
  const sub = Notification.permission === "granted" ? await existing().catch(() => null) : null;
  if (!sub) return set("ready");
  const r = await emit("player:push", { subscription: asJson(sub) });
  set(r.ok ? "on" : "error", r.ok ? null : r.error);
}

/** Must run straight from a tap: iOS only shows the permission prompt for a user gesture. */
export async function turnOn(emit: Emit) {
  try {
    const perm = await Notification.requestPermission();
    if (perm !== "granted") return set(perm === "denied" ? "denied" : "ready");
    const key = await serverKey();
    if (!key) return set("off");
    await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(key) }));
    const r = await emit("player:push", { subscription: asJson(sub) });
    set(r.ok ? "on" : "error", r.ok ? null : r.error);
  } catch (e) {
    set("error", e instanceof Error ? e.message : "Couldn't turn on alerts");
  }
}

export async function turnOff(emit: Emit) {
  const sub = await existing().catch(() => null);
  await sub?.unsubscribe().catch(() => {});
  await emit("player:push", { subscription: null });
  set("ready");
}

/** Lock-screen alert state for this phone; re-checked (and re-sent to the server) on every reconnect. */
export function usePushAlerts(emit: Emit, online: boolean): { status: PushStatus; message: string | null } {
  const s = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => status,
    () => "checking" as PushStatus,
  );
  useEffect(() => {
    if (online) void refresh(emit);
  }, [emit, online]);
  return { status: s, message };
}

// ---- Home Screen app: it always opens at "/", so remember which game to go back to.

const LAST_GAME = "tp:lastGame";

export function rememberGame(code: string | null) {
  try {
    if (code) localStorage.setItem(LAST_GAME, code);
    else localStorage.removeItem(LAST_GAME);
  } catch {}
}

/** The last game this phone had a seat in, over or not: its secret opens the same seat in a rematch (see getPlayerToken in useGame.ts). */
export function rememberSeat(code: string) {
  try {
    localStorage.setItem("tp:lastSeat", code);
  } catch {}
}

export function lastGame(): string | null {
  try {
    return localStorage.getItem(LAST_GAME);
  } catch {
    return null;
  }
}
