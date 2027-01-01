// Is this version slower than the last one on npm, or does it need more memory? `npm run release` asks that too.
// Runs both published packages in turn, each time as a new process, and compares the medians.
//
//   npm run bench:compare [-- --runs 7] [-- --with 0.75.0]
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { changed } from "./changed.ts";
import { median } from "./stopwatch.ts";
import { npmCommand } from "../packages/cli/src/programs.ts";

export interface Cost {
  readonly ms: number;
  readonly mb: number;
}

/** What got worse, in words. Both the share and the amount have to be more than what two runs of the same code differ by. */
export function worse(old: Cost, now: Cost): string[] {
  const more = (a: number, b: number, least: number) => b > a * 1.1 && b - a > least;
  const percent = (a: number, b: number) => `${Math.round((b / a - 1) * 100)}%`;
  return [...(more(old.ms, now.ms, 10) ? [`${percent(old.ms, now.ms)} slower`] : []), ...(more(old.mb, now.mb, 20) ? [`${percent(old.mb, now.mb)} more memory`] : [])];
}

/** A schema with many types that use each other. The specs in bench/specs are OpenAPI. */
function graphql(types: number): string {
  const type = (i: number) => `"Thing ${i}"\ntype T${i} {\n  "Its key"\n  id: ID!\n  "The next one"\n  next(first: Int = 10): T${(i * 7 + 1) % types}\n  "All of them"\n  all: [T${(i * 13 + 5) % types}!]!\n}\n`;
  return `type Query {\n  "The first one"\n  t: T0\n}\n${Array.from({ length: types }, (_, i) => type(i)).join("\n")}`;
}

// The process says itself what it needed: that works the same on each system
const TELL = `data:text/javascript,${encodeURIComponent('process.on("exit", () => process.stderr.write(`\\n${process.resourceUsage().maxRSS}`))')}`;

function run(program: string, args: readonly string[], cwd: string): Cost {
  const from = performance.now();
  const r = spawnSync(process.execPath, ["--import", TELL, program, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "ignore", "pipe"], maxBuffer: 1e9 });
  const ms = performance.now() - from;
  const mb = Number(r.stderr.trimEnd().split("\n").at(-1)) / 1024;
  // 1 and 2 are for errors and breaking changes, which are answers too
  if (r.status === null || r.status > 2 || !(mb > 0)) throw new Error(`apiward ${args.join(" ")} ended with ${r.status ?? r.signal}:\n${r.stderr.slice(0, 2000)}`);
  return { ms, mb };
}

function main(): void {
  const { values } = parseArgs({ options: { runs: { type: "string", default: "7" }, with: { type: "string", default: "latest" } } });
  const runs = Number(values.runs);
  if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs is a whole number from 1");
  const root = fileURLToPath(new URL("..", import.meta.url));
  for (const script of ["bench/fetch-specs.ts", "scripts/build.ts"]) execFileSync(process.execPath, [join(root, script)], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });

  const dir = mkdtempSync(join(tmpdir(), "apiward-compare-"));
  try {
    // Both in one folder: where a package is stored made a difference of 8% once
    mkdirSync(join(dir, "npm"));
    const [npm, first] = npmCommand();
    execFileSync(npm, [...first, "install", "--prefix", join(dir, "npm"), "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error", `apiward@${values.with}`], { cwd: dir, stdio: ["ignore", "ignore", "inherit"] });
    renameSync(join(dir, "npm/node_modules/apiward"), join(dir, "old"));
    cpSync(join(root, "build/apiward"), join(dir, "new"), { recursive: true });
    const main = (which: string) => {
      const { bin } = JSON.parse(readFileSync(join(dir, which, "package.json"), "utf8")) as { bin: Record<string, string> };
      return join(dir, which, bin["apiward"] as string);
    };
    const programs = { old: main("old"), new: main("new") };
    const { version } = JSON.parse(readFileSync(join(dir, "old/package.json"), "utf8")) as { version: string };

    const { specs } = JSON.parse(readFileSync(join(root, "bench/specs.json"), "utf8")) as { specs: { name: string }[] };
    const jobs: { readonly name: string; readonly args: readonly string[] }[] = [{ name: "start", args: ["--version"] }];
    for (const { name } of specs) {
      const path = join(root, `bench/specs/${name}.json`);
      const next = join(dir, `${name}-next.json`);
      writeFileSync(next, JSON.stringify(changed(JSON.parse(readFileSync(path, "utf8")))));
      jobs.push({ name: `check ${name}`, args: ["check", path, "--format", "json"] }, { name: `diff ${name}`, args: ["diff", path, next, "--format", "json"] });
    }
    writeFileSync(join(dir, "large.graphql"), graphql(3000));
    jobs.push({ name: "check graphql", args: ["check", "large.graphql", "--format", "json"] });

    const measure = (args: readonly string[], times: number) => {
      const costs: Record<"old" | "new", Cost[]> = { old: [], new: [] };
      // The first round only fills the caches of the system. Then each goes first as often as the other
      for (let i = -1; i < times; i++) {
        for (const which of i % 2 === 0 ? (["old", "new"] as const) : (["new", "old"] as const)) {
          const cost = run(programs[which], args, dir);
          if (i >= 0) costs[which].push(cost);
        }
      }
      const middle = (of: readonly Cost[]): Cost => ({ ms: median(of.map((c) => c.ms)), mb: median(of.map((c) => c.mb)) });
      return { old: middle(costs.old), new: middle(costs.new) };
    };
    const say = (c: Cost) => `${c.ms.toFixed(0)} ms, ${c.mb.toFixed(0)} MB`.padEnd(16);
    console.log(`${"".padEnd(14)}  ${version.padEnd(16)}  now`);
    let failed = false;
    for (const { name, args } of jobs) {
      let got = measure(args, runs);
      // Something else on the computer can be the reason: only what is there again counts
      if (worse(got.old, got.new).length > 0) got = measure(args, runs * 2 + 1);
      const problems = worse(got.old, got.new);
      failed ||= problems.length > 0;
      console.log(`${name.padEnd(14)}  ${say(got.old)}  ${say(got.new)}  ${problems.length > 0 ? `✖ ${problems.join(", ")}` : "✔"}`);
    }
    if (failed) {
      console.error(`\n✖ Worse than ${version}. npm run bench:profile -- check <file> shows where the time goes`);
      process.exitCode = 1;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main();
