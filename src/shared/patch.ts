/**
 * Sending only what changed.
 *
 * Every change of state used to travel whole to every screen: a phone got the full board, every
 * player and every setting again because one person buzzed. A patch names only the parts that
 * are different from the last state that screen was sent, so a buzz is a few dozen bytes.
 *
 * A patch has the shape of the thing it changes. For each key:
 *
 *     [value]   put this value here (also for a new key)
 *     []        this key is gone
 *     { ... }   go inside and patch that object or list the same way
 *
 * A list is patched by position, with "#" for its new length when it got shorter. A list where
 * most positions changed is sent whole, because that is the smaller message.
 *
 * `applyPatch` never changes what it is given: untouched parts of the result are the very same
 * objects as before, so a screen only redraws what moved.
 */

export type Patch = { [key: string]: Patch | [unknown] | [] };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const has = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);

/**
 * Set `key` as a plain property of its own. A key named "__proto__" is legal in JSON and
 * arrives as an ordinary key, but assigning to it would swap the object's prototype instead:
 * the value would be lost and the object would not be a plain one any more.
 */
function put(o: Record<string, unknown>, key: string, value: unknown) {
  if (key === "__proto__") Object.defineProperty(o, key, { value, enumerable: true, writable: true, configurable: true });
  else o[key] = value;
}

/** What turns `from` into `to`, or null when they are the same. */
export function diff(from: unknown, to: unknown): Patch | [unknown] | null {
  if (from === to) return null;
  if (Array.isArray(from) && Array.isArray(to)) return diffList(from, to);
  if (isObject(from) && isObject(to)) return diffObject(from, to);
  return [to];
}

function diffObject(from: Record<string, unknown>, to: Record<string, unknown>): Patch | null {
  let out: Patch | null = null;
  for (const key of Object.keys(to)) {
    const next = to[key];
    // JSON drops undefined, so to the other side that key is not there.
    if (next === undefined) continue;
    const d = has(from, key) && from[key] !== undefined ? diff(from[key], next) : [next];
    if (d) put((out ??= {}), key, d);
  }
  for (const key of Object.keys(from)) {
    if (from[key] !== undefined && (!has(to, key) || to[key] === undefined)) put((out ??= {}), key, []);
  }
  return out;
}

function diffList(from: unknown[], to: unknown[]): Patch | [unknown] | null {
  let out: Patch | null = null;
  let changed = 0;
  for (let i = 0; i < to.length; i++) {
    const d = i < from.length ? diff(from[i], to[i]) : [to[i]];
    if (d) {
      (out ??= {})[i] = d as Patch | [unknown];
      changed++;
    }
  }
  if (to.length < from.length) (out ??= {})["#"] = [to.length];
  if (!out) return null;
  // Mostly different (a reordered list, a window that slid along): the whole list is shorter than the patch.
  if (to.length > 3 && changed > to.length / 2) return [to];
  return out;
}

/** `base` with `patch` applied, sharing every part the patch did not touch. */
export function applyPatch<T>(base: T, patch: Patch | [unknown]): T {
  if (Array.isArray(patch)) return patch[0] as T;
  if (Array.isArray(base)) {
    const out = base.slice();
    for (const key of Object.keys(patch)) {
      const p = patch[key];
      if (key === "#") out.length = (p as [number])[0];
      else if (Array.isArray(p)) out[Number(key)] = p[0];
      else out[Number(key)] = applyPatch(out[Number(key)], p);
    }
    return out as T;
  }
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const key of Object.keys(patch)) {
    const p = patch[key];
    if (Array.isArray(p)) {
      if (p.length) put(out, key, p[0]);
      else delete out[key];
    } else put(out, key, applyPatch(has(out, key) ? out[key] : undefined, p));
  }
  return out as T;
}
