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

export const without = (value: Obj, key: string): Obj => Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));
