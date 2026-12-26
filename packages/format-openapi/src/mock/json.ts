/** Changes to plain values, which stay as they are: each gives a new one. */
import { decodePointer } from "@apiward/engine";
import { isObj, type Obj } from "./place.ts";

/** Undefined if there is nothing. */
export function at(value: unknown, pointer: string | undefined): unknown {
  let here = value;
  for (const key of pointer === undefined ? [] : (decodePointer(pointer) ?? [])) {
    if (typeof here !== "object" || here === null || !Object.hasOwn(here, key)) return undefined;
    here = (here as Obj)[key];
  }
  return pointer === undefined ? undefined : here;
}

/** The same with another value there, if there is one. */
export function withAt(value: unknown, pointer: string, put: unknown): unknown {
  const set = (here: unknown, [key, ...rest]: readonly string[]): unknown => {
    if (key === undefined) return put;
    if (typeof here !== "object" || here === null || !Object.hasOwn(here, key)) return here;
    if (Array.isArray(here)) return here.map((v, i) => (String(i) === key ? set(v, rest) : v));
    return Object.fromEntries(Object.entries(here).map(([k, v]) => [k, k === key ? set(v, rest) : v]));
  };
  return set(value, decodePointer(pointer) ?? []);
}

/** RFC 7396. The values are at most as deep as the mock takes from a request. */
export function mergePatch(value: unknown, patch: unknown): unknown {
  if (!isObj(patch)) return patch;
  const out = new Map(Object.entries(isObj(value) ? value : {}));
  for (const [key, change] of Object.entries(patch)) {
    if (change === null) out.delete(key);
    else out.set(key, mergePatch(out.get(key), change));
  }
  return Object.fromEntries(out);
}

/** Each is a question to a schema. */
const MOST_QUESTIONS = 30;

/** Without these properties, as far as `isFine` with that. Asks about many at once, as mostly all of them can go. */
export function leaveOut(value: Obj, keys: readonly string[], isFine: (value: Obj) => boolean): Obj {
  let out = value;
  let asked = 0;
  const left = [keys];
  for (let some = left.pop(); some !== undefined; some = left.pop()) {
    if (some.length === 0 || asked++ >= MOST_QUESTIONS) continue;
    const names = new Set(some);
    const less = Object.fromEntries(Object.entries(out).filter(([key]) => !names.has(key)));
    if (isFine(less)) out = less;
    else if (some.length > 1) left.push(some.slice(some.length / 2), some.slice(0, some.length / 2));
  }
  return out;
}
