# Apiward documentation

Apiward checks API descriptions, OpenAPI and GraphQL: whether they are correct, and whether a change breaks the people who use the API. To try it without installing anything, use the [playground](https://apiward.github.io/apiward/playground/).

## Start here

- **[Getting started](getting-started.md)**: check your first API, adopt it on an existing one, and add it to CI
- **[Flows](flows.md)**: which command, when, from the first draft to the gateway
- [Examples](examples.md): small projects to copy, with the commands and what they print
- [Spectral rulesets](from-spectral.md): use yours as it is, or convert it

## Write and check

- [Editors](editors.md): results as you type in VS Code and others
- [CI](ci.md): GitHub, GitLab and others
- [Breaking changes](breaking-changes.md): what counts as breaking, accepting an intended change, API versions
- [Upgrading OpenAPI](upgrading.md): from Swagger 2.0 to 3.0, 3.1 and 3.2, keeping your comments
- [Writing rules](rules.md): your own rules in YAML or TypeScript, testing them, and sharing them

## Security

- [What is required](require.md): headers, parameters, properties and fields that every operation needs, except some
- [Who can call what](access.md): which operations are public, and which credentials the others need
- [Data dictionary](dictionary.md): properties and parameters that have another type or spelling in another API
- [Leaked credentials](secrets.md): finding API keys, passwords and private keys in descriptions

## Mock, test and show

- [Mocks](mock.md): a server that answers as your OpenAPI description says
- [Verify a running API](verify.md): does it do what its contract says? With recorded traffic, or a proxy for your tests
- [Test cases](cases.md): requests at the limits of a contract, to test an API with
- [Embedded docs](embed.md): your API in a page of yours, in three panels, with a mock to try it

## Release and retire

- [Prove what passed](attest.md): a manifest for a release, and whether the files that you deploy are the same
- [What is published](drift.md): whether the description at a public address is the one that you reviewed
- [Retire an API](retirement.md): who still calls a deprecated one, by recorded traffic

## For platform teams

- [Service](service.md): the checks over HTTP, for other systems such as a gateway pipeline
- [Gateways](gateways.md): checking APIs before they reach a gateway
- [Rules for Kong](kong.md): what decK and Kong need from a description

## AI agents

- [APIs that agents use](agents.md): rules for descriptions that become tools
- [Checks as tools](mcp.md): Apiward for Claude and others, over MCP

## Reference

- **[Manual](https://apiward.github.io/apiward/manual/)**: every command, with its options, examples and exit codes
- [Configuration](configuration.md): every field of `.apiward.yaml`, rule sets, waivers and baselines
- [Recommended rules](recommended.md): what each one finds and why, and how to turn it off
- [Built-in rules](reference.md): what each one finds, why, and how to fix it
- [Kinds of changes](change-kinds.md): which changes break clients, why, and what to do instead
- [GitHub Action inputs and outputs](../action/README.md)
- [Known bugs](https://github.com/apiward/apiward/issues?q=is%3Aissue+is%3Aopen+label%3Abug), on GitHub, with what to do until they are fixed

## How Apiward is designed

These describe the plan, including things that don't exist yet: [requirements](requirements.md), [architecture](architecture.md), [rule system](design/rules.md), [decision records](adr/), [landscape of other tools](landscape.md), [benchmarks](benchmarks/2026-12-baseline.md), [mockups](mockups/) and the [roadmap](../ROADMAP.md).
