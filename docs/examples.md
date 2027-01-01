# Examples

Small projects to copy. Each page has the files, the commands and what they print. A test runs them all, so they are true for the newest code.

| | Commands |
|---|---|
| [Check a description](../examples/first-check/README.md) | `check` |
| [A description without problems](../examples/no-problems/README.md) | `check`, `access` |
| [An API in several files](../examples/several-files/README.md) | `check` |
| [One data dictionary for several APIs](../examples/data-dictionary/README.md) | `dictionary`, `check`, `dictionary show` |
| [A header in every operation but the health check](../examples/required-header/README.md) | `check`, `access` |
| [Find a breaking change](../examples/breaking-change/README.md) | `diff` |
| [Compare two versions that are both in use](../examples/two-versions/README.md) | `diff` |
| [A rule of your own, with a test](../examples/own-rule/README.md) | `rules test`, `check` |
| [Bring a Spectral ruleset](../examples/spectral/README.md) | `import spectral`, `check` |
| [Find leaked credentials](../examples/leaked-credentials/README.md) | `check` |
| [Rules for APIs that AI agents use](../examples/rules-for-agents/README.md) | `check` |
| [Rules for APIs behind Kong](../examples/rules-for-kong/README.md) | `check` |
| [Check a GraphQL schema](../examples/graphql/README.md) | `check` |
| [Check a Swagger 2.0 description](../examples/swagger/README.md) | `check` |
| [What is new in OpenAPI 3.2](../examples/openapi-3-2/README.md) | `check` |
| [Go to a later OpenAPI version](../examples/upgrade/README.md) | `upgrade`, `diff` |
| [An API to try the mock and the docs with](../examples/mock-and-docs/README.md) | `check`, `mock` |
| [Test cases from a contract](../examples/test-cases/README.md) | `cases` |
| [How much an AI agent has to read](../examples/tools-for-agents/README.md) | `tools` |
| [Start with an API that has problems already](../examples/baseline/README.md) | `check`, `baseline` |

Each page can also open its files in the [playground](https://apiward.github.io/apiward/playground/), to try them in the browser.

To run the commands, clone the [repository](https://github.com/apiward/apiward), copy the folder of the example, and run the commands in the copy. Some of them write files.
