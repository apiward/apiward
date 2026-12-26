import { parseWaivers, type ChangeWaiver, type Host, type ProjectConfig } from "@apiward/engine";
import { diffProject, type ApiDiff, type DiffChoices, type GitRevisionHost } from "./diff.ts";
import { allowBreaking, comparesMandatory, gateFor } from "./gate.ts";
import { displayPath, readOptional } from "./project.ts";
import { host, packs, resolveViews } from "./runner.ts";

/** `apiward diff --base`: the project's APIs, with its waivers and its gate. Notes go to stderr. */
export async function diffWithBase(config: ProjectConfig, base: GitRevisionHost, options: { readonly only: readonly string[]; readonly descriptions?: boolean; readonly head?: Host; readonly choices: DiffChoices }): Promise<ApiDiff[]> {
  let acknowledgements: ChangeWaiver[] = [];
  const file = await readOptional(host, config.waivers, config.root);
  if (file.error !== undefined) process.stderr.write(`apiward: waivers ignored: ${file.error}\n`);
  if (file.text !== undefined) {
    const parsed = parseWaivers(file.text, config.waivers);
    acknowledgements = parsed.changes;
    for (const p of parsed.problems) process.stderr.write(`apiward: ignored waiver: ${p.message} (${displayPath(p.source.replace(/ \[\d+\]$/, ""), process.cwd())})\n`);
  }
  // An API for agents, by its own rule set
  const forAgents = new Set(options.descriptions === true ? [] : await apisForAgents(config));
  const diffs = await diffProject(config, packs, options.head ?? host, base, options.only, acknowledgements, (id) => options.descriptions === true || forAgents.has(id), options.choices);
  return diffs.map((d) => (d.result !== undefined && !comparesMandatory(gateFor(config, d.api)) ? { ...d, result: allowBreaking(d.result) } : d));
}

/** The APIs whose rules include `apiward:agents`. A rule pack that can't be read doesn't stop the comparison. */
async function apisForAgents(config: ProjectConfig): Promise<string[]> {
  const found: string[] = [];
  let problem: string | undefined;
  try {
    for (const v of await resolveViews(config)) {
      if (v.packSet.optional.includes("agents")) found.push(...v.config.apis.map((a) => a.id));
      else problem ??= v.packSet.errors[0]?.message;
    }
  } catch (err) {
    problem = err instanceof Error ? err.message : String(err);
  }
  if (problem !== undefined) process.stderr.write(`apiward: a rule pack can't be read, so changed descriptions may only be listed with --descriptions: ${problem}\n`);
  return found;
}
