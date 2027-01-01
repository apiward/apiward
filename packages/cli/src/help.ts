/** What `--help` prints: all commands, or one with what belongs to it. AI agents read it before they use a command, so each has only its own. */

import { guide } from "@apiward/engine";

type Option = readonly [flag: string, about: string];

export interface CommandHelp {
  /** What follows the name. */
  readonly takes?: string;
  /** For the list of all commands. */
  readonly short: string;
  readonly about?: string;
  readonly options?: readonly Option[];
  readonly examples: readonly (readonly [command: string, about: string])[];
  readonly exit: string;
  /** Its guide in `docs/`, and the place in it: "configuration#waivers". */
  readonly guide: string;
}

const API: Option = ["--api <id>", "Only this API from .apiward.yaml (repeatable)"];
const CONFIG: Option = ["--config <file|folder>", "Use this config instead of searching for .apiward.yaml"];
const CONTEXT: Option = ["--context <name>", "Severity context, e.g. dev or ci (default: from config, else dev)"];
const HOST: Option = ["--host <address>", "Default: 127.0.0.1, which only this computer can reach"];
const TO_FILE: Option = ["--output <file>", "Write the result to a file instead of stdout"];
const TRACE: Option = ["--trace", "With --format json: also which operations lead to each place, and through\nwhich references"];
const RUNS = "0 stopped · 3 tool, input or config error";

export const COMMANDS: Readonly<Record<string, CommandHelp>> = {
  init: {
    short: "Find API descriptions and write .apiward.yaml",
    about: "Looks for OpenAPI and GraphQL descriptions in this folder and below, and lists them in .apiward.yaml. Commands\nwithout file names use that list. Test data, templates and copies of older releases are left out, and it says so.",
    options: [["--force", "Overwrite an existing .apiward.yaml"]],
    examples: [["apiward init", "Then run: apiward check"], ["apiward init --force", "Write the list again; what you changed in the file is lost"]],
    exit: "0 written · 3 there is a config already, or it can't be written",
    guide: "getting-started",
  },
  check: {
    takes: "[files...]",
    short: "Validate the project's APIs (or the given files)",
    about: "Checks OpenAPI, Swagger 2.0 and GraphQL SDL files: the specification, the recommended rules and your own.\nAn API that is larger than its tools.maxCharacters in .apiward.yaml fails too.",
    options: [
      API,
      ["--format <text|json|sarif|junit>", "Output format (default: text)"],
      ["--output <file>", "Write the report to a file instead of stdout"],
      ["--base <git-ref>", "Only the APIs that changed since this revision (e.g. origin/main)"],
      ["--compare <file>", 'Show what changed since an earlier "check --format json", such as with\nan older version of Apiward (text or json; the exit code is 0 for any result)'],
      TRACE,
      CONTEXT,
      CONFIG,
      ["--strict-config", "Fail if something in the config or a waiver does nothing, such as a misspelled rule"],
      ["--no-recommended", "Files named here: only the checks of the specification"],
      ["--watch, -w", "Check again whenever a file changes"],
      ["--fix", "Correct what has only one sensible answer, such as a misspelled field"],
      ["--dry-run", "With --fix: show the changes without writing them"],
      ["--all", "List every issue in text output (normally the first few of each rule), unless a rule finds more than fits"],
      ["--show-suppressed", "Also list baselined and waived issues"],
      ["--no-color", "Disable colors (also: NO_COLOR environment variable)"],
    ],
    examples: [["apiward check openapi.yaml", "One file, without a config"], ["apiward check --context ci --format sarif --output report.sarif", "The project, in CI"]],
    exit: "0 no errors · 1 rule violations · 3 tool, input or config error",
    guide: "getting-started",
  },
  baseline: {
    short: "Accept current issues; later runs fail only on new ones",
    about: "Records the issues that each API has today in .apiward/baselines/. Commit these files, so that your team and the\npipeline have the same ones. Run it again after fixing something, to take that out of the list.",
    options: [API, CONTEXT, CONFIG],
    examples: [["apiward baseline", "All APIs of the project"], ["apiward baseline --api orders", "Writes .apiward/baselines/orders.json"]],
    exit: "0 written · 3 tool, input or config error",
    guide: "configuration#baselines",
  },
  "rules test": {
    short: "Run the tests declared on the project's custom rules",
    about: "A rule can name files in which it must find nothing, and files with the places that it must report. One that is\nmissing fails the test, and so does one more.",
    options: [CONFIG],
    examples: [["apiward rules test", "Runs tests: { pass: [...], fail: [...] } of each rule"], ["apiward rules test --config api-rules", "The rules in api-rules/.apiward.yaml"]],
    exit: "0 all passed · 1 a test failed · 3 tool, input or config error",
    guide: "rules#testing-rules",
  },
  "import spectral": {
    takes: "[ruleset]",
    short: "Convert a Spectral ruleset into an Apiward rule pack",
    about: "Writes your rules as YAML that is yours to edit, and lists what it can't convert. Without an .apiward.yaml, it\nwrites one. Your ruleset isn't changed. Apiward can also use it as it is, without an import.",
    options: [["--output <folder>", "Where to write the pack (default: spectral-rules)"], ["--namespace <name>", "Prefix for the rule IDs (default: spectral)"], ["--force", "Overwrite an earlier import"]],
    examples: [["apiward import spectral", "Reads .spectral.yaml in this folder"], ["apiward import spectral .spectral.yaml --namespace acme", "Writes spectral-rules/apiward-pack.yaml"]],
    exit: "0 written · 3 tool, input or config error",
    guide: "from-spectral#convert-it",
  },
  lock: {
    short: "Re-pin npm rule packs in apiward.lock after an update",
    about: "apiward.lock pins the npm packs that .apiward.yaml extends. When one of them changes, check stops until you have\nreviewed the change and run this. Commit the file.",
    options: [CONFIG],
    examples: [["apiward lock", "After npm update; review the changes of the pack first"], ["apiward lock --config api-rules", "The packs of api-rules/.apiward.yaml"]],
    exit: "0 written · 3 tool, input or config error",
    guide: "rules#sharing-rules",
  },
  diff: {
    takes: "<old> <new> | --base <git-ref>",
    short: "Breaking changes between two files, or since a git revision",
    about: "Says of each change whether it breaks the clients that are there, and what to do instead. With --base, intended\nchanges that are in .apiward/waivers.yaml don't fail.",
    options: [
      ["--base <git-ref>", "Compare with this revision (e.g. origin/main); needs .apiward.yaml"],
      API,
      ["--successor", "Two files are different API versions: report breaks, don't fail"],
      ["--format <text|json|markdown|junit>", "Output format (markdown: a changelog)"],
      TO_FILE,
      ["--descriptions", "Also list changed summaries and descriptions of an OpenAPI file, and its\nsize as tools, for AI agents (always, if the project extends apiward:agents)"],
      ["--traffic <file>", "Also say how often recorded requests and answers use what changed: a HAR\nfile, or a request with its answer per line (repeatable, OpenAPI only)"],
      ["--server <url>", "With --traffic: where the API was called, as in apiward verify"],
      TRACE,
      ["--show-safe", "Also list safe changes in text output"],
      CONFIG,
    ],
    examples: [["apiward diff --base origin/main", "The project's APIs, before a merge"], ["apiward diff old.yaml new.yaml --format markdown", "Two files, as a changelog"]],
    exit: "0 nothing breaks · 2 breaking changes · 3 tool, input or config error, or no recorded request fits",
    guide: "breaking-changes",
  },
  verify: {
    takes: "<recording...> | --proxy <url>",
    short: "Whether a running API does what its contract says",
    about: "Compares recorded requests and answers with the OpenAPI descriptions in .apiward.yaml: statuses, media types,\nheaders and bodies, wrong requests that were accepted, and what no request covered. With GraphQL schemas, it\ncompares queries, variables and data. A recording is a HAR file, or has one request with its answer per line.\nWith --proxy, it forwards the requests of your tests to the API, and compares them until it is stopped (OpenAPI only).",
    options: [
      ["--spec <file>", "Compare with this description, without a config (repeatable)"],
      API,
      ["--server <url>", "Where the API was called, if it isn't at the path that the contract says,\nsuch as http://localhost:3000, or http://localhost:3000/query for GraphQL;\nrequests to other addresses are left out"],
      ["--proxy <url>", "Forward requests to the API at this address, without changing them"],
      ["--port <number>", "With --proxy: where it listens (default: APIWARD_PORT, or 4020)"],
      ["--host <address>", "With --proxy: default 127.0.0.1, which only this computer can reach"],
      ["--max-body <MB>", "With --proxy: larger bodies are forwarded, but not looked into (default: 10)"],
      ["--write-baseline", "Accept what is wrong now; later runs fail only on new problems"],
      ["--format <text|json|sarif|junit>", "Output format (default: text)"],
      ["--output <file>", "Write the report to a file instead of stdout"],
      CONTEXT,
      CONFIG,
      ["--all", "List every issue in text output (normally the first few of each rule), unless a rule finds more than fits"],
      ["--show-suppressed", "Also list baselined and waived issues"],
      ["--no-color", "Disable colors (also: NO_COLOR environment variable)"],
    ],
    examples: [["apiward verify traffic.har", "The APIs of the project"], ["apiward verify traffic.jsonl --spec openapi.yaml --server http://localhost:3000", "One file, and an API that tests started"], ["apiward verify --proxy http://localhost:3000", "Let your tests call http://127.0.0.1:4020 instead; Ctrl-C shows the report"]],
    exit: "0 no errors · 1 the API breaks its contract · 3 tool, input or config error",
    guide: "verify",
  },
  retirement: {
    takes: "<recording...>",
    short: "Who still calls a deprecated API, by recorded traffic",
    about: "Shows what recorded requests say about each API with status: deprecated in .apiward.yaml: calls by operation\nand answer, when the last one was, what was not called, and the same for the API that supersedes it. A recording\nonly has the clients that called while it was made, so this never says that an API can go. It changes nothing.",
    options: [
      ["--api <id>", "This API, whatever its status is (repeatable; default: all that are deprecated)"],
      ["--format <text|json>", "Output format (default: text)"],
      TO_FILE,
      ["--all", "List every operation in text output (normally the first 10 of each list)"],
      CONFIG,
    ],
    examples: [["apiward retirement traffic.har", "All deprecated APIs"], ["apiward retirement monday.jsonl tuesday.jsonl --api orders-v1", "One API, and several recordings"]],
    exit: "0 there is a report, whatever it says · 3 tool, input or config error",
    guide: "retirement",
  },
  attest: {
    short: "Write down exactly what passed, to attach to a release",
    about: "Checks the APIs in .apiward.yaml, compares them with --base, and writes a manifest if everything passes: a hash\nof each file, the rules that were used, the commit, and how many issues and changes there were. It has nothing\nof what the descriptions say. The same files, rules and version of Apiward give the same manifest. Sign it with\na tool of your choice.",
    options: [
      ["--base <git-ref>", "Also compare with this revision, such as the last release, and fail if\nsomething breaks"],
      API,
      ["--output <file>", "Write the manifest to a file instead of stdout"],
      CONTEXT,
      CONFIG,
    ],
    examples: [["apiward attest", "Shows the manifest"], ["apiward attest --base v1.4.0 --context ci --output apiward-manifest.json", "In the pipeline of a release"]],
    exit: "0 there is a manifest · 1 rule violations · 2 breaking changes · 3 tool, input or config error",
    guide: "attest",
  },
  "attest verify": {
    takes: "<manifest> [folder]",
    short: "Whether the files of a release are those that passed",
    about: "Compares the files in a folder (default: the current one) with a manifest of apiward attest. It runs no rules and\nneeds no config or git. Whether the manifest itself is genuine is up to your signature: check that first.",
    options: [
      ["--api <id>", "Only this API of the manifest (repeatable)"],
      ["--policy", "Also compare the config, waivers, baselines and own rules"],
      ["--format <text|json>", "Output format (default: text)"],
      TO_FILE,
    ],
    examples: [["apiward attest verify apiward-manifest.json release/", "Before a deployment"], ["apiward attest verify apiward-manifest.json --policy", "In the repository: also whether the rules are the same"]],
    exit: "0 the files are the same · 1 they are not · 3 tool or input error, or not a manifest",
    guide: "attest",
  },
  drift: {
    takes: "<url> [file]",
    short: "Whether a published description is the one you reviewed",
    about: "Fetches the description that a portal, a gateway or the API itself publishes, and compares it with your file.\nRedirects aren't followed, and files that it refers to aren't fetched.",
    options: [
      ["--api <id>", "Compare with this API from .apiward.yaml, instead of a file"],
      ["--header <name>=<variable>", "Send this header, with its value from an environment variable, such as\nAuthorization=PORTAL_AUTH (repeatable)"],
      ["--allow-http", "Also take an http:// address of another computer"],
      ["--ignore <pointer>", "Leave out what differs on purpose, such as /info/version (repeatable)"],
      ["--format <text|json>", "Output format (default: text)"],
      TO_FILE,
      CONFIG,
    ],
    examples: [["apiward drift https://api.example.com/openapi.json openapi.yaml", "After a deployment, or every night"], ["apiward drift https://api.example.com/openapi.json --api orders --ignore /info/version", "With an API of the project, whatever its version says"]],
    exit: "0 the same · 1 it differs · 3 it can't be fetched or read, or a config error",
    guide: "drift",
  },
  access: {
    takes: "[files...]",
    short: "Which operations are public, and what the others need",
    about: "Lists the security schemes and scopes that each operation of an OpenAPI description asks for, with what it\ninherits from the whole API. With --base, it also says what changed. Public isn't wrong: it is for you to compare\nwith what you intended.",
    options: [
      API,
      ["--base <git-ref>", "Also what changed since this revision (e.g. origin/main); needs .apiward.yaml"],
      ["--format <text|json>", "Output format (default: text)"],
      TO_FILE,
      CONFIG,
    ],
    examples: [["apiward access openapi.yaml", "One file"], ["apiward access --base origin/main", "The project's APIs, before a merge"]],
    exit: "0 listed · 3 tool, input or config error",
    guide: "access",
  },
  dictionary: {
    takes: "[files...]",
    short: "Names that have another type or spelling in another API",
    about: "Compares the properties and parameters of the project's APIs with each other. It reports a name that is a\nnumber in one API and a text in another, or customerId here and customer_id there. Differences that a client\ndoesn't notice don't count, such as null or a missing format. .apiward.yaml can say which names may differ.",
    options: [
      API,
      ["--format <text|json>", "Output format (default: text)"],
      TO_FILE,
      CONFIG,
    ],
    examples: [["apiward dictionary", "The project's APIs"], ["apiward dictionary orders.yaml customers.yaml", "Two files"]],
    exit: "0 no differences · 1 names differ · 3 tool, input or config error",
    guide: "dictionary",
  },
  "dictionary show": {
    takes: "[names...]",
    short: "What the names in your data dictionary mean",
    about: "Lists the registered names with their meanings and types. With names or words, it lists those that have one of\nthem in the name or the meaning, and says if a name can't be used, and what is right instead. It doesn't read\nyour APIs.",
    options: [["--format <text|json>", "Output format (default: text)"], TO_FILE, CONFIG],
    examples: [["apiward dictionary show", "All names"], ["apiward dictionary show custId", "What to call it, before you write it"]],
    exit: "0 shown · 3 there is no dictionary, or the config or the dictionary has an error",
    guide: "dictionary#look-a-name-up",
  },
  "dictionary write": {
    takes: "[files...]",
    short: "Write a data dictionary from your APIs, or add new names",
    about: "Registers all names that the APIs have, with their types, and their descriptions as the meaning. What you\nwrote stays as it is: later runs only add names that are new. apiward check then reports names that aren't\nregistered, if .apiward.yaml has dictionary.file.",
    options: [
      API,
      ["--output <file>", "Where to write it (default: dictionary.file of the config, or dictionary.yaml)"],
      CONFIG,
    ],
    examples: [["apiward dictionary write", "From all APIs of the project"], ["apiward dictionary write orders.yaml --output names.yaml", "From one file"]],
    exit: "0 written · 3 tool, input or config error",
    guide: "dictionary#write-it-from-your-apis",
  },
  cases: {
    takes: "[files...]",
    short: "Requests to test an API with, made from its contract",
    about: "Makes requests at the limits of an OpenAPI description: valid ones, some that break one thing, and some that\nthe contract doesn't define. Each is a line of JSON with what to expect. It sends nothing: your tests do.",
    options: [
      API,
      ["--operation <name>", 'Only this operation: its operationId, or such as "GET /orders" (repeatable)'],
      ["--seed <number>", "Other generated data; the same seed gives the same cases (default: 1)"],
      TO_FILE,
      ["--all", "List everything that there is no case for (normally the first 10)"],
      CONFIG,
    ],
    examples: [["apiward cases", "All APIs of the project"], ["apiward cases openapi.yaml --operation createOrder --output cases.jsonl", "One operation, into a file"]],
    exit: "0 done, also if an API has no cases · 3 tool, input or config error",
    guide: "cases",
  },
  tools: {
    takes: "[files...]",
    short: "How large the APIs are as tools for an AI agent",
    about: "Counts the characters of each operation's name, texts and input schema as JSON. If all operations are tools, an\nagent reads that with each request.",
    options: [
      API,
      ["--format <text|json>", "Output format (default: text)"],
      TO_FILE,
      ["--max-characters <number>", "Exit code 1 if an API is larger (default: tools.maxCharacters of the API, if set)"],
      ["--compare <file>", 'Show which operations changed since an earlier "tools --format json"'],
      ["--all", "List every operation (normally the 10 largest)"],
      CONFIG,
    ],
    examples: [["apiward tools", "The project's APIs, with their largest operations"], ["apiward tools openapi.yaml --max-characters 40000", "Fails if the API is larger"]],
    exit: "0 within the limit, or without one · 1 larger than the limit · 3 tool, input or config error",
    guide: "agents#the-size-of-the-api",
  },
  upgrade: {
    takes: "[files...]",
    short: "Write APIs in a later OpenAPI version, with their comments",
    about: "Goes from Swagger 2.0 to OpenAPI 3.0, 3.1 and 3.2. Comments, quotes and order stay, so that you can review the\nchange. It compares the result with the original, and says what would change for clients. Without --output, it\nwrites into the same file.",
    options: [["--to <version>", "3.0, 3.1 or 3.2 (default: the next one)"], API, ["--output <file>", "Write the result to another file"], ["--dry-run", "Say what would happen without writing anything"], CONFIG],
    examples: [["apiward upgrade openapi.yaml --dry-run", "What would happen"], ["apiward upgrade swagger.json --to 3.1 --output openapi.json", "Keeps the old file"]],
    exit: "0 written · 1 the result has new errors · 3 tool, input or config error",
    guide: "upgrading",
  },
  explain: {
    takes: "[rule-id|apiward:<pack>] [--api <id>]",
    short: "Show what a rule checks and why, or which rules an API gets",
    about: "Without a rule ID, it lists all rules; with a pack, such as apiward:agents, its rules. With --api, it shows what check uses for that API: the rules that run\nwith their severities, where both come from, the gate, the baseline and the waivers.",
    options: [
      ["--api <id>", "What applies to this API from .apiward.yaml (repeatable);\nwith a rule ID, only what becomes of that rule"],
      ["--format <text|json>", "With --api: output format (default: text)"],
      ["--output <file>", "With --api: write the result to a file instead of stdout,\nwith all rules as for --all"],
      ["--context <name>", "With --api: severity context (default: from config, else dev)"],
      ["--all", "With --api: also list the built-in rules that the project didn't change"],
      CONFIG,
    ],
    examples: [["apiward explain oas3.1/path-params-declared", "Why it matters and how to fix it"], ["apiward explain apiward:agents", "The rules of a pack, and their severities"], ["apiward explain --api orders --context ci", "What check --context ci uses for this API"]],
    exit: "0 shown · 3 there is no such rule or API, its description can't be read, or the config has an error",
    guide: "configuration#what-applies-to-an-api",
  },
  serve: {
    short: "HTTP service: the checks for other systems, with your rules",
    about: "For a pipeline that deploys to a gateway, a developer portal, or a tool without Node: they send a description, and\nget the issues and breaking changes. It stores nothing.",
    options: [
      ["--port <number>", "Default: APIWARD_PORT, or 8080"],
      HOST,
      ["--config <file|folder>", "The rules to use; changes are picked up without a restart"],
      ["--context <name>", "Severity context (default: from config, else dev)"],
      ["--timeout <seconds>", "Stop a request that takes longer (default: 30)"],
      ["--max-body <MB>", "Largest request (default: 32)"],
      ["--max-batch <number>", "Most APIs in one POST /v1/precheck/batch (default: 50)"],
      ["--workers <number>", "How many requests are checked at the same time"],
      ["--docs", "Show the service at /docs, with a form to try it"],
      ["--metrics", "Numbers for Prometheus at /metrics: requests, workers, state of the rules"],
      ["APIWARD_TOKEN", 'If this variable is set, requests need "Authorization: Bearer <token>"\n(for OAuth 2, use service.oauth2 in the config)'],
    ],
    examples: [["apiward serve", "On http://127.0.0.1:8080, with the recommended rules"], ["apiward serve --config rules --docs", "With the rules in rules/.apiward.yaml"]],
    exit: RUNS,
    guide: "service",
  },
  mock: {
    takes: "[apis or files...]",
    short: "HTTP server that answers as the OpenAPI descriptions say",
    about: "Answers with the examples of a description, or with data made from its schemas, and refuses requests that\nbreak the contract. Without names, it serves all OpenAPI APIs in .apiward.yaml.",
    options: [
      ["--port <number>", "Default: APIWARD_PORT, or 4010"],
      HOST,
      ["--seed <number>", "Other generated data; the same seed gives the same data (default: 1)"],
      ["--invalid-status <400-499>", "Status for a request that breaks the contract (default: 422, or what the API has for it)"],
      ["--strict", "Also refuse query parameters and properties that aren't in the contract"],
      ["--max-body <MB>", "Largest request (default: 10)"],
      CONFIG,
      ["--drop <operation:count>", 'Give no answer to the first valid requests for an operation, to test retries;\nan operationId or "POST /orders" (repeatable)'],
      ["--state", 'Remember what a POST made, so that GET, PUT, PATCH and DELETE find it;\n"Prefer: session=<name>" keeps tests apart'],
      ["--docs", "Show the APIs at /docs, with a form that calls their mocks"],
      ["--uploads <folder>", "Take descriptions over HTTP (PUT /mocks/<name>) and keep them here"],
      ["--keep <days>", "With --uploads: delete what isn't uploaded again (default: 30)"],
      ["--timeout <seconds>", "With --uploads: stop a request that takes longer (default: 30)"],
      ["APIWARD_TOKEN", 'With --uploads: uploads need "Authorization: Bearer <token>"'],
      ["APIWARD_MOCK_TOKEN", 'With --uploads: the mocks need "X-Mock-Token: <token>"'],
    ],
    examples: [["apiward mock openapi.yaml", "On http://127.0.0.1:4010"], ["apiward mock openapi.yaml --drop create_order:1", "To test whether a client tries again safely"], ["apiward mock openapi.yaml --state", "To test a flow: create an order, get it, delete it"]],
    exit: RUNS,
    guide: "mock",
  },
  lsp: {
    short: "Language server for editors (LSP over stdin and stdout)",
    about: "Shows issues as you type, explains rules, corrects what has one sensible answer, and follows references. VS Code\nhas an extension that brings its own; other editors start this one.",
    options: [["--stdio", "What editors pass; it is the only way, so it changes nothing"]],
    examples: [["apiward lsp", "An editor starts it"], ["apiward lsp --stdio", "The same, for editors that always pass this"]],
    exit: "0 stopped by the editor · 1 the editor went away without saying so · 3 tool, input or config error",
    guide: "editors#other-editors",
  },
  mcp: {
    takes: "[folder]",
    short: "Tools for AI agents (MCP over stdin and stdout)",
    about: "The tools check, diff, explain and dictionary can read the files in the folder (default: the current one), and write nothing.",
    options: [["--context <name>", "Severity context for the tools (default: from config if it isn't dev, else ci)"]],
    examples: [["claude mcp add apiward -- npx -y apiward mcp", "For Claude Code"], ["apiward mcp contracts", "With the files in contracts/ only"]],
    exit: RUNS,
    guide: "mcp",
  },
};

/** Two columns; what doesn't fit in the first is on a line of its own. */
function columns(rows: readonly (readonly [string, string])[]): string {
  const width = Math.min(30, Math.max(...rows.map(([first]) => first.length)));
  return rows
    .map(([first, second]) => {
      const lines = second.split("\n");
      const rest = lines.map((l) => `${" ".repeat(width + 4)}${l}`);
      return first.length > width ? [`  ${first}`, ...rest].join("\n") : [`  ${first.padEnd(width)}  ${lines[0]}`, ...rest.slice(1)].join("\n");
    })
    .join("\n");
}

/** The command that these words start with: `rules test`, and also `rules`. */
export function commandIn(words: readonly string[]): string | undefined {
  const [first, second] = words;
  if (first === undefined) return undefined;
  // What 0.68 called it
  if (first === "names") return "dictionary";
  const names = Object.keys(COMMANDS);
  return names.find((n) => n === `${first} ${second}`) ?? names.find((n) => n === first) ?? names.find((n) => n.startsWith(`${first} `));
}

export function helpFor(name: string): string {
  const { takes, short, about, options = [], examples, exit, guide: place } = COMMANDS[name] as CommandHelp;
  return [
    `apiward ${name}: ${short}`,
    ...(about !== undefined ? ["", about] : []),
    "",
    "Usage:",
    `  apiward ${name}${takes !== undefined ? ` ${takes}` : ""}${options.length > 0 ? " [options]" : ""}`,
    ...(options.length > 0 ? ["", "Options:", columns(options)] : []),
    "",
    `Example${examples.length === 1 ? "" : "s"}:`,
    ...examples.flatMap(([command, what]) => [`  ${command}`, `      ${what}`]),
    "",
    `Exit codes: ${exit}`,
    `Guide: ${guide(...(place.split("#") as [string, string?]))}`,
    "",
  ].join("\n");
}

export function helpForAll(version: string): string {
  return `apiward ${version}: API contract validator (Swagger 2.0, OpenAPI 3.0/3.1/3.2, GraphQL SDL)

Usage: apiward <command> [options]

Commands:
${columns(Object.entries(COMMANDS).map(([name, { short }]) => [name, short]))}

Each command has its own help, with its options and examples: apiward <command> --help
apiward --version prints the version.

Exit codes: 0 no errors · 1 rule violations · 2 breaking changes · 3 tool, input or config error
Guide: ${guide("getting-started")}
`;
}
