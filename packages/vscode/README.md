# Apiward for VS Code

Checks Swagger 2.0, OpenAPI 3.0, 3.1 and 3.2 and GraphQL contracts as you type, with the same rules, baselines and waivers as `apiward check` in your CI.

- **In a project** (a folder with `.apiward.yaml`), you see exactly what CI reports, across every file of the API, including unsaved edits.
- **Without one**, an OpenAPI file is checked against the specification and the recommended rules. Other YAML and JSON files are left alone.
- **Breaking changes** underlined as you make them, compared with your main branch.
- **Quick fixes** for misspelled fields and references, undeclared path parameters, missing `operationId`s and more. Your comments and formatting stay as they are.
- **`$ref`** and the names of GraphQL types: Go to Definition and a preview on hover, in the same file and across files. Find All References shows what uses a definition.
- **Data dictionary**: point at the name of a property, parameter or header to see what it means.

Nothing else to install, and nothing leaves your computer: Apiward makes no network requests.

## Settings

| Setting | Default | |
|---|---|---|
| `apiward.enable` | `true` | Check files in this folder |
| `apiward.compareWith` | the main branch | What [breaking changes](https://apiward.github.io/apiward/guides/editors.html#breaking-changes) are compared with: a branch, tag or commit, or `off` |
| `apiward.nodePath` | empty | Node.js to run Apiward with. Empty uses the one in VS Code. [Rules written in TypeScript or JavaScript](https://apiward.github.io/apiward/guides/rules.html) need Node 26 or later and are skipped without it |

Commands: **Apiward: Restart Language Server** and **Apiward: Show Output**.

[Documentation](https://apiward.github.io/apiward/guides/) · [Report a problem](https://github.com/apiward/apiward/issues)
