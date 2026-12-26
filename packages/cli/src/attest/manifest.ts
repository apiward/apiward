/** What `apiward attest` writes: which files passed, by which rules, compared with what. It has hashes and counts, and nothing of what the files say. */
import { createHash } from "node:crypto";
import { compileSchema, encodePointer, parseJson, positionAt, toValue } from "@apiward/engine";
import { startOf } from "../project.ts";

export interface FileHash {
  /** From the folder that the manifest is about, with `/`. */
  readonly path: string;
  readonly sha256: string;
}

export interface CheckSummary {
  readonly errors: number;
  readonly warnings: number;
  readonly infos: number;
  /** Issues that a baseline or a waiver accepts. */
  readonly accepted: number;
}

export interface ChangeSummary {
  readonly breaking: number;
  readonly risky: number;
  readonly safe: number;
  /** Those of the breaking changes that a waiver accepts. */
  readonly accepted: number;
}

export interface AttestedApi {
  readonly id: string;
  /** What the description says, such as `info.version`. */
  readonly version?: string;
  readonly format: string;
  /** Such as "3.1.0" for OpenAPI. */
  readonly specification: string;
  readonly entry?: string;
  /** Instead of `entry`: which files belong to it, from the folder of the config. */
  readonly patterns?: readonly string[];
  /** All that were read for it, by path. */
  readonly files: readonly FileHash[];
  /** Files that were looked for and weren't there. With one of them, the API can mean something else. */
  readonly absent?: readonly string[];
  /** References to other servers. Nobody read what is there. */
  readonly remoteReferences?: number;
  readonly check: CheckSummary;
  /** Mandatory rules that only `apiward verify` can look at. */
  readonly notChecked?: readonly string[];
  /** With `--base`: the changes, or "new" for an API that wasn't there. */
  readonly diff?: "new" | (ChangeSummary & { /** The API that this one supersedes. */ readonly against?: string });
}

export interface Policy {
  /** Of all other fields here: the same rules have the same digest. */
  readonly digest: string;
  readonly context: string;
  readonly config: string;
  /** The config, `apiward.lock`, waivers, baselines, and the project's own rules. */
  readonly files: readonly FileHash[];
  readonly packs: readonly { readonly name: string; readonly version: string; readonly integrity: string }[];
}

export interface Manifest {
  readonly manifestVersion: 1;
  readonly apiward: string;
  /** Missing outside of git. */
  readonly source?: { readonly commit: string; /** Some of the files aren't as in this commit. */ readonly modified?: true };
  readonly base?: { readonly commit: string };
  readonly policy: Policy;
  readonly apis: readonly AttestedApi[];
  /** APIs that the base has and the project doesn't any more. */
  readonly removed?: readonly ({ readonly id: string } & ChangeSummary)[];
}

export const sha256 = (data: Uint8Array | string): string => createHash("sha256").update(data).digest("hex");

/** Whatever the order in which the fields were written. */
export const policyDigest = ({ context, config, files, packs }: Omit<Policy, "digest">): string =>
  sha256(JSON.stringify([context, config, files.map((f) => [f.path, f.sha256]), packs.map((p) => [p.name, p.version, p.integrity])]));

const text = { type: "string", minLength: 1, maxLength: 4096, pattern: "^[^\\u0000-\\u001f\\u007f-\\u009f]*$" };
const count = { type: "integer", minimum: 0 };
const hash = { type: "string", pattern: "^[0-9a-f]{64}$" };
const list = (items: object, more: object = {}) => ({ type: "array", items, ...more });
const record = (required: Record<string, object>, optional: Record<string, object> = {}) => ({ type: "object", required: Object.keys(required), properties: { ...required, ...optional } });
const files = list(record({ path: text, sha256: hash }), { minItems: 1 });
const changes = { breaking: count, risky: count, safe: count, accepted: count };
const commit = { type: "string", pattern: "^[0-9a-f]{40,64}$" };

const SCHEMA = record(
  {
    manifestVersion: { const: 1 },
    apiward: text,
    policy: record({ digest: hash, context: text, config: text, files, packs: list(record({ name: text, version: text, integrity: text })) }),
    apis: list(
      record(
        { id: text, format: text, specification: text, files, check: record({ errors: count, warnings: count, infos: count, accepted: count }) },
        { version: text, entry: text, patterns: list(text, { minItems: 1 }), absent: list(text), remoteReferences: count, notChecked: list(text), diff: { oneOf: [{ const: "new" }, record(changes, { against: text })] } },
      ),
      { minItems: 1 },
    ),
  },
  { source: record({ commit }, { modified: { const: true } }), base: record({ commit }), removed: list(record({ id: text, ...changes })) },
);

export class ManifestProblem extends Error {}

/** Whether a path stays in the folder, on every system. */
const isInside = (path: string) => !/^(?:[a-z]:|\/)|\\/i.test(path) && path.split("/").every((part) => part !== "" && part !== "." && part !== "..");

/** Reads a manifest, which can come from anywhere. Throws a ManifestProblem if it can't be used. */
export function parseManifest(source: string, name: string): Manifest {
  const { doc, diagnostics } = parseJson(source, name);
  if (doc === undefined || diagnostics.length > 0) throw new ManifestProblem(`${name} is not valid JSON: ${diagnostics[0]?.message ?? "it is empty"}`);
  const raw = toValue(doc.root) as Manifest;
  const { manifestVersion } = (raw ?? {}) as { manifestVersion?: unknown };
  if (typeof manifestVersion === "number" && manifestVersion > 1) throw new ManifestProblem(`${name} was made by a newer Apiward (manifestVersion ${manifestVersion}); update to verify it`);
  const [error] = compileSchema(SCHEMA, { dialect: "2020-12", baseUri: "urn:apiward:manifest" }).validate(doc.root);
  if (error !== undefined) throw new ManifestProblem(`${name} is not a manifest of apiward attest: line ${positionAt(doc, error.instance.range.start).line}, ${encodePointer(error.instancePointer) || "/"}: ${error.message}`);
  if (raw.policy.digest !== policyDigest(raw.policy)) throw new ManifestProblem(`${name} was changed: policy.digest doesn't fit the rest of policy`);
  for (const paths of [[raw.policy.config, ...raw.policy.files.map((f) => f.path)], ...raw.apis.map((a) => [...(a.entry !== undefined ? [a.entry] : []), ...a.files.map((f) => f.path), ...(a.absent ?? [])])]) {
    for (const path of paths) if (!isInside(path)) throw new ManifestProblem(`${name} has a path that leads out of the folder: ${path}`);
  }
  const ids = new Set<string>();
  for (const a of raw.apis) {
    if (ids.has(a.id)) throw new ManifestProblem(`${name} has the API ${a.id} twice`);
    ids.add(a.id);
    // Where a pattern starts is compared with the folder when it is used
    const wrong = a.patterns?.find((p) => /^(?:[a-z]:|\/)|\\/i.test(p) || /(?:^|[/,{(|])\.\.(?:[/,})|]|$)/.test(p.slice(startOf(p).length)));
    if (wrong !== undefined) throw new ManifestProblem(`${name} has a pattern that can lead out of the folder: ${wrong}`);
    const paths = new Set(a.files.map((f) => f.path));
    if (paths.size < a.files.length) throw new ManifestProblem(`${name} has a file of ${a.id} twice`);
    if ((a.entry === undefined) === (a.patterns === undefined) || (a.entry !== undefined && !paths.has(a.entry))) throw new ManifestProblem(`${name} doesn't say which file ${a.id} starts with`);
  }
  return raw;
}
