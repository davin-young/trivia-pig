import type { GameView } from "@/engine/views";
import type { Drawing } from "./strokes";

/**
 * Handwriting on the wire.
 *
 * A screen that shows every player (the host's, the big screen) used to be sent every signature
 * again with each change of state: hundreds of KB a message where a phone got a few. Those
 * screens heard "buzzers open" later than the phones did, and redrew every signature each time.
 *
 * Now a drawing travels whole only when the state before it did not have it. After that the
 * state carries its number, and the screen uses the copy it kept. Both ends follow one rule:
 * a screen keeps exactly the drawings of the last state it was sent.
 *
 * Only for screens that say they understand it (WIRE_LEVEL in the handshake), so a tab left
 * open from before an update keeps getting whole drawings.
 */
export const WIRE_LEVEL = 3;
/** From this level a screen keeps the drawings it was sent and takes their numbers after that. */
export const WIRE_INK = 2;
/**
 * From this level a screen takes patches in place of whole states (shared/patch.ts), reads the
 * server's clock, lights the buzzer at a moment named in advance and stamps its presses.
 */
export const WIRE_PATCH = 3;

/** A drawing the screen already has: its number alone. */
interface InkRef {
  i: number;
}
/** What stands where a drawing was, in a view on its way to a screen. */
type InkOnWire = InkRef | (Drawing & InkRef);
/** A view on the wire has the shape of a view; only its drawings are InkOnWire. */
const onWire = (ink: InkOnWire) => ink as unknown as Drawing;

/** Visit every drawing in a view, in one fixed order, and put what `fn` returns in its place. */
function mapInk(view: GameView, fn: (d: Drawing) => Drawing | null): GameView {
  const one = (d: Drawing | null) => (d ? fn(d) : d);
  const many = (all: Record<string, Drawing>) => {
    const out: Record<string, Drawing> = {};
    for (const [key, d] of Object.entries(all)) {
      const next = fn(d);
      if (next) out[key] = next;
    }
    return out;
  };
  const out: GameView = { ...view, players: view.players.map((p) => (p.signature || p.avatar ? { ...p, signature: one(p.signature), avatar: one(p.avatar) } : p)) };
  if (view.clue?.allPlay) out.clue = { ...view.clue, allPlay: { ...view.clue.allPlay, answers: many(view.clue.allPlay.answers) } };
  if (view.final) out.final = { ...view.final, answers: many(view.final.answers) };
  if (view.me) out.me = { ...view.me, finalAnswer: one(view.me.finalAnswer), allPlayAnswer: one(view.me.allPlayAnswer) };
  return out;
}

// ------------------------------------------------------------------ server

let lastInkId = 0;
const inkIds = new WeakMap<Drawing, number>();

/** The number of a drawing. The game keeps one object for each drawing, so the object is its identity. */
function inkId(d: Drawing): number {
  let id = inkIds.get(d);
  if (!id) inkIds.set(d, (id = ++lastInkId));
  return id;
}

/**
 * Prepare a view for one screen. `had` is what `has` was the last time (empty for a screen that
 * has just connected): drawings in it go as their number, the rest whole. The view itself is
 * not changed, so one view can be prepared for many screens.
 */
export function encodeInk(view: GameView, had: ReadonlySet<number>): { view: GameView; has: Set<number>; whole: number } {
  const has = new Set<number>();
  /** How many drawings went whole this time. */
  let whole = 0;
  const wire = mapInk(view, (d) => {
    const i = inkId(d);
    // Also a number when it is already earlier in this same state (your Final answer, say).
    const known = had.has(i) || has.has(i);
    has.add(i);
    if (!known) whole++;
    return onWire(known ? { i } : { ...d, i });
  });
  return { view: wire, has, whole };
}

// ------------------------------------------------------------------ screen

/**
 * Turn a received view back into one with whole drawings. `kept` is what `keep` was the last
 * time. A number with no kept drawing means this screen lost its place: `missing` is true, that
 * drawing is left out, and the screen should ask for the state again.
 *
 * A drawing that was kept comes back as the very same object, so nothing that shows it has to
 * draw it again.
 */
export function decodeInk(view: GameView, kept: ReadonlyMap<number, Drawing>): { view: GameView; keep: Map<number, Drawing>; missing: boolean; whole: number } {
  const keep = new Map<number, Drawing>();
  let missing = false;
  /** How many drawings came whole in this view. */
  let whole = 0;
  const out = mapInk(view, (sent) => {
    const { i, ...rest } = sent as unknown as InkOnWire;
    // No number: a server that sends every drawing whole.
    if (typeof i !== "number") return sent;
    // Whole in this state wins over a kept copy: after a server restart the numbers start again.
    if ("strokes" in rest) whole++;
    const d = keep.get(i) ?? ("strokes" in rest ? (rest as Drawing) : kept.get(i));
    if (!d) {
      missing = true;
      return null;
    }
    keep.set(i, d);
    return d;
  });
  return { view: out, keep, missing, whole };
}

/**
 * A received view with every whole drawing cut down to its number. A screen that takes patches
 * keeps the state in this form, the same form the server keeps for it: the drawings themselves
 * live in what decodeInk kept, so they stay the very same objects from one patch to the next.
 */
export function inkAsRefs(view: GameView): GameView {
  return mapInk(view, (sent) => {
    const { i } = sent as unknown as InkOnWire;
    return typeof i === "number" && "strokes" in sent ? onWire({ i }) : sent;
  });
}
