/**
 * What `?sample=<name>` opens in the playground: the samples with a button, and every example that has a page.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { exampleNames } from "./examples.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** Those with a button: name → folder or file. */
export const WITH_BUTTON: ReadonlyMap<string, string> = new Map([
  // These two are downloaded from there by what the README on npm says. They can move right before a release
  ["coffee", "packages/web/samples/coffee-3.1.yaml"],
  ["changes", "packages/web/samples/changes"],
  ...Object.entries({ trains: "no-problems", petstore: "first-check", orders: "several-files", versions: "two-versions", cinema: "openapi-3-2", swagger: "swagger", graphql: "graphql", kong: "rules-for-kong", agents: "rules-for-agents", secrets: "leaked-credentials", spectral: "spectral", dictionary: "data-dictionary" }).map(([name, folder]): [string, string] => [name, `examples/${folder}`]),
]);

const EXAMPLES: ReadonlyMap<string, string> = new Map(exampleNames().map((example) => {
  const path = `examples/${example}`;
  return [example, [...WITH_BUTTON].find(([, p]) => p === path)?.[0] ?? example];
}));

/** The sample that opens an example: the one of its button if it has one. */
export const sampleOf = (example: string): string => EXAMPLES.get(example) ?? example;

/** All of them: name → folder or file. */
export const SAMPLES: ReadonlyMap<string, string> = new Map([...WITH_BUTTON, ...[...EXAMPLES].map(([example, sample]): [string, string] => [sample, `examples/${example}`])]);
for (const [example, sample] of EXAMPLES) if ((WITH_BUTTON.get(sample) ?? `examples/${example}`) !== `examples/${example}`) throw new Error(`examples/${example} has the name of another sample`);

/** Path → text, without the page about it. Only what is in git: who tries the commands of an example leaves files there. */
export function filesOfSample(name: string): Record<string, string> {
  const source = SAMPLES.get(name);
  if (source === undefined) throw new Error(`there is no sample ${name}`);
  const read = (path: string) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");
  const path = join(ROOT, source);
  if (statSync(path).isFile()) return { [basename(source)]: read(path) };
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: path, encoding: "utf8" }).split("\0").filter((f) => f !== "" && !f.endsWith(".md")).sort();
  return Object.fromEntries(files.map((f) => [f, read(join(path, f))]));
}
