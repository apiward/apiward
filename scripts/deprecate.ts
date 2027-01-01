#!/usr/bin/env node
// Mark the versions on npm that SECURITY.md calls too old. They still install, with a warning.
// .github/workflows/deprecate.yml runs this after each release.
//
//   npm run deprecate                by hand, with your own login: npm asks for your second factor
//   npm run deprecate -- --dry-run   show what would be marked; changes nothing
import { execFileSync } from "node:child_process";
import { npmCommand } from "../packages/cli/src/programs.ts";

/** As SECURITY.md says: the newest minor release and the 4 before it have no warning. */
const KEPT = 5;
const MESSAGE = "This version is outdated and gets no fixes. Update with: npm install -D apiward@latest. What changed: https://github.com/apiward/apiward/releases";

/** What npm says about the package: each version, with its warning if it has one. */
export interface Published {
  readonly "dist-tags": { readonly latest: string };
  readonly versions: Readonly<Record<string, { readonly deprecated?: string }>>;
}

/** The versions that are too old and have no warning yet. One with another warning keeps it: it says what is wrong with that version. */
export function outdated({ "dist-tags": { latest }, versions }: Published): string[] {
  const parts = (version: string) => version.split(".", 2).map(Number) as [number, number];
  const [major, minor] = parts(latest);
  if (minor < KEPT) return []; // right after 1.0.0, the releases before it are still new
  return Object.keys(versions).filter((version) => {
    const [a, b] = parts(version);
    return (a < major || (a === major && b <= minor - KEPT)) && !versions[version]?.deprecated;
  });
}

async function main(args: readonly string[]): Promise<void> {
  const unknown = args.find((a) => a !== "--dry-run");
  if (unknown !== undefined) throw new Error(`there is no option ${unknown}; there is --dry-run`);
  const answer = await fetch("https://registry.npmjs.org/apiward", { signal: AbortSignal.timeout(30_000) });
  if (!answer.ok) throw new Error(`npm answered HTTP ${answer.status}`);
  const old = outdated((await answer.json()) as Published);
  if (old.length === 0) return console.log("No more versions are too old");
  console.log(`Too old: ${old.join(", ")}`);
  if (args.includes("--dry-run")) return;
  try {
    const [npm, first] = npmCommand();
    execFileSync(npm, [...first, "deprecate", `apiward@${old.join(" || ")}`, MESSAGE], { stdio: "inherit" });
  } catch {
    throw new Error("npm refused (see above). If the token of the workflow has expired, CONTRIBUTING.md says how to make a new one. Until then: npm run deprecate");
  }
  console.log(`✔ ${old.length} ${old.length === 1 ? "version has" : "versions have"} a warning now`);
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (err) {
    console.error(`${process.env["GITHUB_ACTIONS"] === "true" ? "::error::" : "✖ "}${(err as Error).message}`);
    process.exitCode = 1;
  }
}
