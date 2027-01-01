# AI agents (MCP)

`apiward mcp` gives AI agents the same checks that you and CI use, over the [Model Context Protocol](https://modelcontextprotocol.io). An agent that writes an API description can check it, see what a change would break, and correct it before you look.

## Setup

It needs Node 24 or later. In Claude Code, in the project's folder:

```bash
claude mcp add apiward -- npx -y apiward mcp
```

Most other clients have a file with their servers:

```json
{
  "mcpServers": {
    "apiward": { "command": "npx", "args": ["-y", "apiward", "mcp", "/path/to/your/project"] }
  }
}
```

The outer name can differ, such as `servers` in VS Code: the documentation of your client says it. The folder at the end is your project. Without it, it is the folder that the client starts the server in, which isn't your project in every client.

To give the agent the version that the project uses, install Apiward there (`npm i -D apiward`) and leave out `-y`.

The project needs an [`.apiward.yaml`](configuration.md) for most of this. If it has none, run `npx apiward init` first.

## Try it

Ask your agent, for example:

> Add a `status` filter to `GET /orders` in our API description. Check it, and make sure that nothing breaks compared with origin/main.

It should call `check` and `diff`, and correct what they find. The server also tells the agent when to use them, and not to accept a breaking change or turn off a rule without asking you.

## Tools

| Tool | What it does | Arguments |
|---|---|---|
| `check` | Checks the project's APIs with the rules in `.apiward.yaml`, or files with the built-in rules | `files`, or `apis`; `limit` |
| `diff` | Breaking changes since a git revision, or between two files, with a way to avoid each | `base` and `apis`, or `old` and `new`; `includeSafe`, `limit` |
| `explain` | What a rule checks, why, and how to fix it. Also for the rules of the project and its packs, with the file that has them | `rule` |
| `dictionary` | What the names in the [data dictionary](dictionary.md#look-a-name-up) mean, and whether a new property, parameter or header can have a name | `names`, `limit` |

Each runs the command of the same name (`dictionary` runs `dictionary show`), so the results are those of the command line. What fails comes first: mandatory rules, errors and breaking changes. The first 50 are listed and all are counted; with `limit`, up to 1,000 are listed.

`check` uses the severities of the context `ci`, so its `pass` is what [CI](ci.md) with `--context ci` says. If `.apiward.yaml` sets another `context` than `dev`, it uses that one. To choose, start the server with `--context <name>`.

If a part that several operations share has changed, such as a schema, `usedBy` names the operations.

A change that was accepted only until a day that is over has `expired`, with the day (`on`), the reason, and the `places` if it was accepted for some of them only.

If the project has a [`gate`](service.md#decide-what-is-mandatory), `mandatoryRulesThatFail` lists what makes it fail. A mandatory rule can also fail where an issue was accepted; `acceptedIn` then says where that was.

## Does it help?

In [a test with 52 runs](benchmarks/2026-12-agents.md), an agent with these tools reviewed new versions of an API in about a quarter less time. It got the same results without them: with a shell, it found every breaking change by itself.

## What it can't do

- The tools don't write files, also not `apiward.lock`. The agent edits the description itself, with your client's own rules for that.
- Files that the agent names have to be in the project's folder. Nothing in the project can lead out of it either, such as a `$ref`, a link, or a path in the config: the file isn't read, and the answer says so. Only rule packs from npm can be installed in a folder above. If the project's `.apiward.yaml` is in a folder above, all of that folder is the project. For schemas or rules in `../shared` without one, start the server for the folder that has both.
- It doesn't use the network. Remote references aren't followed.
- A check that takes longer than two minutes is stopped.

Your client starts and stops the server. Its exit code is 0 then, and 3 if it couldn't start, such as for a folder that isn't there.

Rules in TypeScript or JavaScript [run in the sandbox](rules.md), as always.

It speaks version 2026-07-28 of the protocol, and 2025-11-25, 2025-06-18 and 2024-11-05 for earlier clients.

If agents also use your API itself, see [APIs that AI agents use](agents.md).
