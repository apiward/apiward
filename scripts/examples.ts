/**
 * The examples: a folder each in examples/, whose README.md has commands and what they print.
 * `npm run examples` writes what they print now, and a test compares it.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { program } from "../packages/cli/src/programs.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
export const EXAMPLES = join(ROOT, "examples");
const MAIN = join(ROOT, "packages/cli/src/main.ts");

/** The folders, in the order of their names. */
export const exampleNames = (): string[] => readdirSync(EXAMPLES, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(EXAMPLES, d.name, "README.md"))).map((d) => d.name).sort();
export const readmeOf = (name: string): string => readFileSync(join(EXAMPLES, name, "README.md"), "utf8").replace(/\r\n/g, "\n");

/** Its files without the README, with `/` in their paths. Only those in git: who tries the commands here leaves others. */
export function filesOf(name: string): string[] {
  const files = execFileSync(program("git"), ["ls-files", "-z"], { cwd: join(EXAMPLES, name), encoding: "utf8" }).split("\0").filter((f) => f !== "" && f !== "README.md").sort();
  if (files.length === 0) throw new Error(`examples/${name}: add its files to git first`);
  return files;
}

/** Its page on the website, next to the guides. */
export const fileOfExample = (name: string): string => `example-${name}.html`;

const BLOCK = /^```console\n\$ npx apiward ([^\n]*)\n[\s\S]*?^```$/gm;

/** The commands, without `npx apiward`. */
export const commandsOf = (readme: string): string[] => [...readme.matchAll(BLOCK)].map((m) => m[1] as string);

/** The examples that use a command: folder → title. */
export const examplesOf = (command: string): Map<string, string> =>
  new Map(exampleNames().map((name) => [name, readmeOf(name)] as const).filter(([, text]) => commandsOf(text).some((c) => `${c} `.startsWith(`${command} `))).map(([name, text]) => [name, /^# (.+)/.exec(text)?.[1] ?? name]));

/** The README with what its commands print now. They run one after the other in a copy of the folder. */
export function printed(name: string): string {
  const copy = mkdtempSync(join(tmpdir(), "apiward-example-"));
  try {
    for (const file of filesOf(name)) cpSync(join(EXAMPLES, name, file), join(copy, file));
    return readmeOf(name).replace(BLOCK, (_, command: string) => {
      if (/["'\\$|&;<>]/.test(command)) throw new Error(`examples/${name}: a command here can only have words: ${command}`);
      const { status, stdout, stderr } = spawnSync(process.execPath, [MAIN, ...command.split(" ").filter((w) => w !== "")], { cwd: copy, encoding: "utf8", input: "", env: { ...process.env, NO_COLOR: "1" } });
      const out = `${stdout}${stderr}`.replace(/\r\n/g, "\n").trimEnd().replace(/^\n+/, "");
      if (out.includes("```")) throw new Error(`examples/${name}: this can't be shown in Markdown: ${command}`);
      return `\`\`\`console\n$ npx apiward ${command}\n${out}\n${status === 0 ? "" : `[exit code ${status}]\n`}\`\`\``;
    });
  } finally {
    rmSync(copy, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}

if (import.meta.main) for (const name of exampleNames()) {
  const now = printed(name);
  if (now === readmeOf(name)) continue;
  writeFileSync(join(EXAMPLES, name, "README.md"), now);
  process.stdout.write(`examples/${name}/README.md\n`);
}
