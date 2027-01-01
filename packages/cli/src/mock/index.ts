/** `apiward mock`: APIs that answer as their descriptions say. */
import { existsSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { createMockServer, isLocal, problem, Sessions, type MockHead, type Mount } from "@apiward/mock";
import { closest, loadDictionary, meaningsFor, type Dictionary, type Meaning, type MockAnswer, type MockListing, type MockOptions, visible } from "@apiward/engine";
import { decoded, DocsPage, filesOf, type DescribedFiles } from "../docs-page.ts";
import { ConfigProblem, displayPath, readConfig, readOptional } from "../project.ts";
import { host as disk } from "../runner.ts";
import { Inputs, nextChange } from "../watch.ts";
import { answerAboutSessions, isAboutSessions } from "./sessions.ts";
import { listen, say, warn } from "./listen.ts";
import { loadApi, MockProblem, type LoadedApi, type MockCommand, type Source } from "./load.ts";

export { MockProblem };

type Described = DescribedFiles & { readonly meanings: readonly Meaning[] };
type Drop = NonNullable<MockCommand["drop"]>[number];
const isNamed = (name: string, { id, method, path }: Pick<MockListing, "id" | "method" | "path">) => name === id || name === `${method} ${path}`;

/** Counts for each API, also when a file is loaded again. */
class Drops {
  private readonly wanted: readonly Drop[];
  private readonly counts = new Map<string, number>();

  constructor(wanted: readonly Drop[]) {
    this.wanted = wanted;
  }

  of(api: string): NonNullable<MockOptions["drops"]> {
    return (operation) => {
      const most = this.wanted.find((d) => isNamed(d.operation, operation))?.count;
      if (most === undefined) return false;
      const key = `${api} ${operation.method} ${operation.path}`;
      const count = (this.counts.get(key) ?? 0) + 1;
      this.counts.set(key, count);
      return count <= most;
    };
  }

  /** A name with a typo would drop nothing, and nobody would know. */
  verify(apis: readonly LoadedApi[]): void {
    const operations = apis.flatMap((a) => a.mock.operations);
    for (const { operation } of this.wanted) {
      if (operations.some((o) => isNamed(operation, o))) continue;
      const near = closest(operation, operations.flatMap((o) => [...(o.id !== undefined ? [o.id] : []), `${o.method} ${o.path}`]));
      throw new MockProblem(`--drop: there is no operation "${operation}"${near.length > 0 ? `; did you mean ${near.map((n) => `"${n}"`).join(" or ")}?` : '. It takes an operationId, or a method and a path: --drop "POST /orders:1"'}`);
    }
  }
}

/** Runs until the process is told to stop. */
export async function mock(command: MockCommand): Promise<number> {
  const cwd = process.cwd();
  const stop = new AbortController();
  const drops = new Drops(command.drop ?? []);
  let described = new Map<string, Described>();
  const page = command.docs === true ? openPage() : undefined;
  // Kept when a file is loaded again
  const sessions = command.state === true ? new Sessions(say) : undefined;
  const own = (head: MockHead, mounts: readonly Mount[]) => (page !== undefined && DocsPage.has(head.path) ? pageFile(page, head, mounts, described) : sessions !== undefined && isAboutSessions(head.path) ? answerAboutSessions(sessions, head) : undefined);
  const { server, use } = createMockServer({ own, keys: true, localOnly: isLocal(command.host.includes(":") ? `[${command.host}]` : command.host), maxBody: command.maxBody, log: say, error: (text) => warn(`internal error: ${text}`) });
  let address = "";
  let shown = "";

  const load = async (inputs: Inputs) => {
    const { apis, notes, dictionary } = await loadApis(command, inputs, cwd, drops, sessions);
    const files = page === undefined ? [] : await Promise.all(apis.map(async (a) => [a.id, { ...(await filesOf(a)), meanings: dictionary === undefined ? [] : meaningsFor(dictionary, a.names()) }] as const));
    const mounts = use(apis);
    described = new Map(files);
    return () => {
      const lines = [
        ...notes.map((n) => `apiward: ${n}`),
        ...mounts.map(({ api, base }) => `  ${api.id}: ${address}${base} (${api.mock.operations.length} operation${api.mock.operations.length === 1 ? "" : "s"}${api.deprecated ? ", deprecated" : ""})`),
        ...(sessions !== undefined ? remembered(apis) : []),
        ...(page !== undefined ? [`  Documentation: ${address}/docs/`] : []),
      ].join("\n");
      if (lines !== shown) say(lines);
      shown = lines;
    };
  };

  const follow = async (inputs: Inputs) => {
    for (;;) {
      const changed = await nextChange(inputs, stop.signal);
      const before = inputs.now();
      inputs = new Inputs();
      const what = changed.map((p) => displayPath(pathToFileURL(p).href, cwd)).slice(0, 3).join(", ");
      try {
        const show = await load(inputs);
        say(`Loaded again: ${what} changed`);
        show();
      } catch (err) {
        if (stop.signal.aborted) return;
        warn(`${what} changed and has a mistake, so the mock stays as it was:\n${explain(err, cwd)}`);
        inputs.include(before); // it stopped early: what it used last time still matters
      }
    }
  };

  const inputs = new Inputs();
  const show = await load(inputs).catch((err: unknown) => {
    throw err instanceof MockProblem || err instanceof ConfigProblem ? err : new MockProblem(explain(err, cwd));
  });
  const { address: at, stopped } = await listen(server, command);
  address = at;
  show();
  follow(inputs).catch((err: unknown) => void (stop.signal.aborted || warn(`changes are no longer picked up: ${String(err)}`)));

  await stopped(() => stop.abort());
  return 0;
}

const MOST_SHOWN = 10;

/** What makes resources, or nobody would know why a request isn't remembered. */
function remembered(apis: readonly LoadedApi[]): string[] {
  const all = apis.flatMap(({ id, mock }) => (mock.remembers ?? []).map(({ by, at, link, lists }) => visible(`    ${apis.length > 1 ? `${id}: ` : ""}${by} makes ${at}${link === undefined ? "" : ` (link "${link}")`}${lists === undefined ? "" : `, and ${lists} lists them`}`)));
  if (all.length === 0) return ["  --state: nothing to remember, as no POST leads to a path with one more name, such as /orders/{id}, and no PUT makes one"];
  return ["  Remembers, for each session apart:", ...all.slice(0, MOST_SHOWN), ...(all.length > MOST_SHOWN ? [`    and ${all.length - MOST_SHOWN} more`] : [])];
}

export function openPage(): DocsPage {
  try {
    return new DocsPage();
  } catch (err) {
    throw new MockProblem(err instanceof Error ? err.message : String(err));
  }
}

/** Methods other than GET don't get this far in a browser, except by mistake. */
export const onlyGet = ({ method, path }: MockHead): MockAnswer | undefined => (method === "GET" || method === "HEAD" ? undefined : problem(405, "METHOD_NOT_ALLOWED", "Method not allowed", `${path} takes GET, HEAD`, { allow: "GET, HEAD" }));

function pageFile(page: DocsPage, head: MockHead, mounts: readonly Mount[], described: ReadonlyMap<string, Described>): MockAnswer {
  const refused = onlyGet(head) ?? page.file(head.path);
  if (refused !== undefined) return refused;
  if (head.path === "/docs/apis.json") {
    const apis = [...described].map(([id, { entry, meanings }]) => ({ name: id, src: `api/${encodeURIComponent(id)}/${entry}`, mock: `..${mounts.find((m) => m.api.id === id)?.base ?? ""}`, ...(meanings.length > 0 ? { meanings } : {}) }));
    return page.list(apis);
  }
  const [, id = "", file = ""] = /^\/docs\/api\/([^/]+)\/(.+)$/s.exec(head.path) ?? [];
  // Only what the descriptions were made of
  const text = described.get(decoded(id))?.read(file);
  return text === undefined ? problem(404, "NOT_FOUND", "Not found", "the documentation has no such file") : page.description(text);
}

function explain(err: unknown, cwd: string): string {
  if (err instanceof ConfigProblem) return err.errors.map((e) => `  ${displayPath(e.uri, cwd)}${e.start ? `:${e.start.line}:${e.start.column}` : ""}: ${e.message}`).join("\n");
  return `  ${err instanceof Error ? err.message : String(err)}`;
}

async function loadApis(command: MockCommand, inputs: Inputs, cwd: string, drops: Drops, sessions: Sessions | undefined): Promise<{ readonly apis: LoadedApi[]; readonly notes: string[]; readonly dictionary?: Dictionary }> {
  const host = inputs.noting(disk);
  const notes: string[] = [];
  if (command.config !== undefined) inputs.addFile(pathToFileURL(command.config).href);
  // Files alone need no config, so a mistake in one is no problem for them
  const files = command.names.map((name) => ({ name, path: resolve(cwd, name) }));
  const config = command.config === undefined || (files.length > 0 && files.every((f) => /[./\\]/.test(f.name) && existsSync(f.path))) ? undefined : await readConfig(command.config);
  // For them it only has the meanings of names
  const project = config ?? (command.docs === true && command.config !== undefined ? await readConfig(command.config).catch((err: unknown) => {
    if (!(err instanceof ConfigProblem)) throw err;
    notes.push(`${displayPath(pathToFileURL(command.config as string).href, cwd)} has a mistake, so the documentation has no meanings from a data dictionary; apiward check shows why`);
    return undefined;
  }) : undefined);
  let sources: Source[];
  if (files.length === 0) {
    if (config === undefined) throw new MockProblem("no .apiward.yaml found; name a file, such as: apiward mock openapi.yaml");
    sources = config.apis.filter((a) => a.status !== "retired");
  } else {
    sources = files.map(({ name, path }) => {
      const known = config?.apis.find((a) => a.id === name);
      if (known !== undefined) return known;
      inputs.addFile(pathToFileURL(path).href);
      if (!existsSync(path)) throw new MockProblem(`there is no file ${name}${config === undefined ? "" : `, and no API with that name in ${displayPath(config.uri, cwd)}, which has ${config.apis.map((a) => a.id).join(", ") || "none"}`}`);
      const id = relative(cwd, path).split(sep).join("/").replace(/\.(?:json|ya?ml)$/i, "").replace(/[^\w.-]+/g, "-").replace(/^[-.]+/, "");
      return { id: id || "api", entry: pathToFileURL(path).href, status: "active" };
    });
  }
  const apis: LoadedApi[] = [];
  const ids = new Set<string>();
  for (const named of sources) {
    let source = named;
    for (let i = 2; ids.has(source.id); i++) source = { ...named, id: `${named.id}-${i}` };
    ids.add(source.id);
    const api = await loadApi(source, host, { ...command, drops: drops.of(source.id), ...(sessions !== undefined ? { sessions: (name: string) => sessions.of(source.id, name) } : {}) }, cwd);
    if (typeof api !== "string") apis.push(api);
    else if (files.length > 0) throw new MockProblem(api);
    else notes.push(`${api}, so it is left out`);
  }
  for (const { id, mock } of apis) {
    notes.push(...mock.problems.slice(0, 10).map((p) => `${displayPath(p.uri, cwd)}: ${p.message}`));
    if (mock.problems.length > 10) notes.push(`${id} has ${mock.problems.length - 10} more such problems; apiward check shows them`);
  }
  if (apis.length === 0) throw new MockProblem(["there is no API to mock", ...notes].join("\n  "));
  drops.verify(apis);
  if (command.docs !== true || project?.dictionary === undefined) return { apis, notes };
  const { text } = await readOptional(host, project.dictionary, project.root);
  const { dictionary } = text === undefined ? {} : loadDictionary(text, project.dictionary);
  if (dictionary !== undefined) return { apis, notes, dictionary };
  return { apis, notes: [...notes, `${displayPath(project.dictionary, cwd)} ${text === undefined ? "can't be read" : "has a mistake"}, so the documentation has no meanings from it; apiward check shows why`] };
}
