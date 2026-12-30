/** Changes to a resource as JSON Patch (RFC 6902). */
import { decodePointer, type PointerSegment } from "@apiward/engine";
import { at, has, put } from "./json.ts";
import { isObj, type Obj } from "./place.ts";

/** Each looks at a part of the resource. */
const MOST_OPERATIONS = 1000;
/** Characters of JSON that `copy` adds, as many as a body can bring: a few of them could double the resource each time. */
const MOST_COPIED = 100_000;

export type Patched =
  | { readonly value: unknown }
  /** Whether the patch is wrong itself, doesn't fit what is there, or is more than the mock takes. */
  | { readonly wrong: "patch" | "state" | "size"; readonly reason: string };

class Refusal extends Error {
  readonly wrong: "patch" | "state" | "size";

  constructor(wrong: "patch" | "state" | "size", reason: string) {
    super(reason);
    this.wrong = wrong;
  }
}

/** All of the operations, or none. `value` stays as it is. */
export function jsonPatch(value: unknown, patch: readonly unknown[]): Patched {
  if (patch.length > MOST_OPERATIONS) return { wrong: "size", reason: `the mock takes at most ${MOST_OPERATIONS} operations` };
  // Above it, so that the whole can be replaced like any other part
  const root: Obj = { "": JSON.parse(JSON.stringify(value)) };
  let copied = 0;
  for (const [i, operation] of patch.entries()) {
    try {
      copied += apply(root, operation, MOST_COPIED - copied);
    } catch (err) {
      if (!(err instanceof Refusal)) throw err;
      return { wrong: err.wrong, reason: `operation ${i + 1}: ${err.message}` };
    }
  }
  return Object.hasOwn(root, "") ? { value: root[""] } : { wrong: "state", reason: "the patch removes all of the resource" };
}

/** Changes `root`, and returns how much was copied. */
function apply(root: Obj, operation: unknown, room: number): number {
  if (!isObj(operation)) throw new Refusal("patch", "is not an object");
  const { op } = operation;
  const path = pathIn(operation, "path");
  switch (op) {
    case "add":
      add(root, path, valueIn(operation));
      return 0;
    case "replace":
      set(root, path, valueIn(operation));
      return 0;
    case "remove":
      remove(root, path);
      return 0;
    case "test":
      if (!isEqual(valueIn(operation), get(root, path))) throw new Refusal("state", `${shown(path)} has another value`);
      return 0;
    case "move": {
      const from = pathIn(operation, "from");
      if (from.length < path.length && from.every((key, i) => key === path[i])) throw new Refusal("patch", `${shown(from)} can't be moved into itself`);
      const moved = get(root, from);
      remove(root, from);
      add(root, path, moved);
      return 0;
    }
    case "copy": {
      const text = JSON.stringify(get(root, pathIn(operation, "from")));
      if (text.length > room) throw new Refusal("size", `the mock copies at most ${MOST_COPIED} characters`);
      add(root, path, JSON.parse(text));
      return text.length;
    }
    default:
      throw new Refusal("patch", `"op" has to be add, remove, replace, move, copy or test`);
  }
}

function pathIn(operation: Obj, name: "path" | "from"): readonly string[] {
  const pointer = Object.hasOwn(operation, name) ? operation[name] : undefined;
  const path = typeof pointer === "string" ? decodePointer(pointer) : undefined;
  if (path === undefined) throw new Refusal("patch", `"${name}" has to be a JSON Pointer, such as "/name"`);
  return ["", ...path.map(String)];
}

function valueIn(operation: Obj): unknown {
  if (!Object.hasOwn(operation, "value")) throw new Refusal("patch", `"value" is missing`);
  // An operation after this one can change it
  return JSON.parse(JSON.stringify(operation["value"]));
}

const shown = (path: readonly PointerSegment[]) => JSON.stringify(path.slice(1).map((key) => `/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`).join("").slice(0, 200));
const nothingAt = (path: readonly string[]) => new Refusal("state", `there is nothing at ${shown(path)}`);

/** Lists have a `length` too, but only their items count. */
const isKey = (above: unknown, key: string): above is Obj => has(above, key) && (!Array.isArray(above) || /^(?:0|[1-9]\d*)$/.test(key));

function get(root: Obj, path: readonly string[]): unknown {
  let here: unknown = root;
  for (const key of path) {
    if (!isKey(here, key)) throw nothingAt(path);
    here = here[key];
  }
  return here;
}

function set(root: Obj, path: readonly string[], value: unknown): void {
  get(root, path);
  put(at(root, path.slice(0, -1)) as Obj, path.at(-1) as string, value);
}

function add(root: Obj, path: readonly string[], value: unknown): void {
  const key = path.at(-1) as string;
  const above = path.length === 1 ? root : get(root, path.slice(0, -1));
  if (Array.isArray(above)) {
    const index = key === "-" ? above.length : /^(?:0|[1-9]\d*)$/.test(key) ? Number(key) : Infinity;
    if (index > above.length) throw new Refusal("state", `${shown(path)} is no place in the list`);
    above.splice(index, 0, value);
  } else if (isObj(above)) put(above, key, value);
  else throw nothingAt(path.slice(0, -1));
}

function remove(root: Obj, path: readonly string[]): void {
  get(root, path);
  const above = at(root, path.slice(0, -1));
  const key = path.at(-1) as string;
  if (Array.isArray(above)) above.splice(Number(key), 1);
  else delete (above as Record<string, unknown>)[key];
}

/** Whatever the order of the names is. */
function isEqual(a: unknown, b: unknown): boolean {
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  return Object.entries(a).every(([key, value]) => has(b, key) && isEqual(value, b[key])) && Object.keys(a).length === Object.keys(b).length;
}
