/** Plain values from requests and examples. All functions but `mend` leave them as they are, and give a new one. */
import { decodePointer, type PointerSegment, type SchemaError } from "@apiward/engine";
import { isObj, type Obj } from "./place.ts";

export const has = (value: unknown, key: PointerSegment): value is Obj => typeof value === "object" && value !== null && Object.hasOwn(value, key);

/** As deep as a body can be for an answer to take something over from it, and as what a session remembers. */
const DEEPEST = 40;

export function isDeep(value: unknown): boolean {
  let level = [value];
  for (let depth = 0; depth <= DEEPEST; depth++) {
    level = level.flatMap((v) => (typeof v === "object" && v !== null ? Object.values(v) : []));
    if (level.length === 0) return false;
  }
  return true;
}

/** Undefined if there is nothing. */
export function at(value: unknown, path: readonly PointerSegment[]): unknown {
  let here = value;
  for (const key of path) {
    if (!has(here, key)) return undefined;
    here = here[key];
  }
  return here;
}

export const pathOf = (pointer: string): readonly string[] => decodePointer(pointer) ?? [];

/** The same with another value there, if there is one. */
export function withAt(value: unknown, path: readonly PointerSegment[], put: unknown): unknown {
  const [key, ...rest] = path;
  if (key === undefined) return put;
  if (!has(value, key)) return value;
  if (Array.isArray(value)) return value.map((v, i) => (String(i) === String(key) ? withAt(v, rest, put) : v));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === String(key) ? withAt(v, rest, put) : v]));
}

/** RFC 7396. `gone` gets the places of what `null` removed. The values are at most as deep as the mock takes from a request. */
export function mergePatch(value: unknown, patch: unknown, gone: PointerSegment[][] = [], here: readonly PointerSegment[] = []): unknown {
  if (!isObj(patch)) return patch;
  const out = new Map(Object.entries(isObj(value) ? value : {}));
  for (const [key, change] of Object.entries(patch)) {
    if (change !== null) out.set(key, mergePatch(out.get(key), change, gone, [...here, key]));
    else if (out.delete(key)) gone.push([...here, key]);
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

const HIDDEN: ReadonlySet<string> = new Set(["writeOnly", "additionalProperties", "unevaluatedProperties"]);
/** What is right for one error can be wrong for another. */
const MOST_ROUNDS = 4;

/**
 * The value with as little changed as its schema asks for: what must not be there goes, and what is missing or wrong comes
 * from `other`. Undefined if that isn't enough.
 */
export function mend(value: unknown, check: (value: unknown) => readonly SchemaError[], other: () => unknown): { readonly value: unknown; readonly errors: readonly SchemaError[] } | undefined {
  let errors = check(value);
  if (errors.every((e) => e.unchecked === true)) return { value, errors };
  const out: unknown = JSON.parse(JSON.stringify(value));
  const whole = other();
  // Lists can be longer than the generator makes them, and all items have the same schema
  const from = (path: readonly PointerSegment[]) => at(whole, path) ?? at(whole, path.map((key) => (typeof key === "number" ? 0 : key)));
  for (let round = 0; round < MOST_ROUNDS; round++) {
    for (const { keyword, message, instancePointer: path, unchecked } of errors) {
      if (unchecked === true) continue;
      if (keyword === "required") {
        const [here, there] = [at(out, path), from(path)];
        if (!isObj(here) || !isObj(there)) continue;
        const key = nameIn(message);
        if (key !== undefined && !Object.hasOwn(here, key) && Object.hasOwn(there, key)) put(here, key, there[key]);
        continue;
      }
      const above = at(out, path.slice(0, -1));
      const key = path.at(-1);
      if (key === undefined || !has(above, key)) continue;
      const better = HIDDEN.has(keyword) ? undefined : from(path);
      if (better !== undefined) put(above, key, better);
      else if (!Array.isArray(above)) delete (above as Record<string, unknown>)[key];
    }
    errors = check(out);
    if (errors.every((e) => e.unchecked === true)) return { value: out, errors };
  }
  return undefined;
}

/** The property that `missing required property "id"` is about. */
export function nameIn(message: string): string | undefined {
  try {
    return String(JSON.parse(message.slice(message.indexOf('"'))));
  } catch {
    return undefined;
  }
}

/** Not with `=`, which would do something else for `__proto__`. */
export const put = (to: Obj, key: PointerSegment, value: unknown) => void Object.defineProperty(to, key, { value, writable: true, enumerable: true, configurable: true });
