# Editors

See the same results as in CI while you type, including edits you haven't saved.

## VS Code

Install [Apiward from the Marketplace](https://marketplace.visualstudio.com/items?itemName=apiward.apiward-vscode), or search for "Apiward" in the Extensions view, or run:

```sh
code --install-extension apiward.apiward-vscode
```

Each [release](https://github.com/apiward/apiward/releases) also has the same extension as `apiward-vscode.vsix`, for computers without access to the Marketplace.

It needs nothing else: Apiward is inside it and runs on VS Code's own Node.js. Open an OpenAPI or GraphQL file to see the results, underlined in the file and listed under **Problems**.

| | |
|---|---|
| Folder with `.apiward.yaml` | The project's rules, baselines and waivers, on every file its APIs use. Mistakes in the configuration are shown in it |
| Any other OpenAPI file | The specification's rules and `apiward:recommended` |
| Breaking changes | Compared with the main branch, where you make them |
| `$ref` | Go to Definition, also into other files. Hover to see the definition. The same for `$dynamicRef`, for what a `discriminator` or a security requirement names, and for an `operationRef` into a file that the API loads |
| The name of a type or directive in a GraphQL schema | Go to Definition, in all files of the schema. Hover to see the definition. A type that is only extended here leads to its first `extend` |
| A schema, a GraphQL type, or anything else that is referred to | Find All References, in all files of every API of the project that uses the file |
| Quick fixes | For the problems below, on the light bulb (<kbd>⌘.</kbd> or <kbd>Ctrl+.</kbd>) |
| Names of properties, parameters and headers | Hover to see what one means, if it is in your [data dictionary](dictionary.md#register-the-names), and which name to use instead of another one |
| Rule names in `.apiward.yaml` | Hover to see what a rule checks, why, and how to fix it |

Quick fixes are offered for:

- a misspelled field, value or `$ref`
- a path parameter that isn't declared or isn't marked `required`
- a missing or duplicate `operationId`, a misspelled security scheme, or a tag that isn't in the top-level list
- an operation without a security requirement that is meant to be public
- a server that uses `http`, and YAML values that need quotes
- in GraphQL: a misspelled type, directive, argument or enum value, a field or argument that an interface asks for, and default values with wrong quotes
- a breaking change that is intended, in a project

A fix changes only what it says: your comments and formatting stay. Every other problem says how to fix it.

### Settings

| Setting | Default | |
|---|---|---|
| `apiward.enable` | `true` | Check the files in this folder |
| `apiward.compareWith` | the main branch | What [breaking changes](#breaking-changes) are compared with: a branch, tag or commit, or `off` |
| `apiward.nodePath` | VS Code's own | The Node.js that runs Apiward |

Rules written in TypeScript or JavaScript run in a sandbox that needs Node 26 or later. Until VS Code includes it, set `apiward.nodePath` to a Node 26 to see them; otherwise they are skipped in the editor and still run in CI. They never run in a folder you haven't trusted.

### Breaking changes

In a git repository, an edit that can break clients is underlined as you make it: breaking changes as warnings, risky ones as information. Something you removed is marked at the closest thing around it that is still there.

- The comparison is with the commit where your branch left the main branch, so what others merged since doesn't count as yours. To compare with another branch, tag or commit, set `apiward.compareWith`, for example to `origin/develop`. Set it to `off` to turn this off.
- If a breaking change is intended, choose **Accept this breaking change** on the light bulb. It adds an entry to [`.apiward/waivers.yaml`](breaking-changes.md#accepting-an-intended-change). Write the reason and save: the problem stays until there is one.
- It needs `git`, and doesn't run in a folder you haven't trusted.

### If you see no results

Run **Apiward: Show Output** from the Command Palette. It says whether Apiward started, what your edits are compared with, and which mistakes are in the configuration. **Apiward: Restart Language Server** starts it again.

## Playground

The editor of the [playground](https://apiward.github.io/apiward/playground/) follows references in OpenAPI files and the names of types in GraphQL schemas too:

| | Button | Keys |
|---|---|---|
| To the definition | **Go to definition**, with the cursor on a reference or the name of a type | <kbd>F12</kbd>, or <kbd>Ctrl</kbd> and a click (<kbd>⌘</kbd> on a Mac) |
| Back, step by step | **← Back** | <kbd>Alt+←</kbd> (<kbd>Ctrl+-</kbd> on a Mac) |
| All that refers to the definition at the cursor | **Find uses** | <kbd>Shift+F12</kbd> |

**Docs** leads to the text too: the name of a schema opens its definition in the editor, and **Open in editor** the operation. **Open in Docs** goes the other way.

**Collapse all** leaves the paths, operations and schemas of a long description, each in one line. The arrow next to a line number opens or collapses one block, and so do Ctrl+Shift+`[` and `]` (on a Mac, Cmd+Option+`[` and `]`). The check, Copy, Download and Share always use the whole text.

## Other editors

Without any setup, `npx apiward check --watch` in a terminal checks again each time you save.

Any editor with a Language Server Protocol client can run the server in the npm package:

```sh
npx apiward lsp
```

It speaks LSP over stdin and stdout, with or without `--stdio`. The exit code is 0 when the editor stops it, and 1 when the editor goes away without saying so. Start it for YAML, JSON and GraphQL files. For example, in Neovim 0.11 or later, with `npm install --global apiward`:

```lua
vim.lsp.config("apiward", {
  cmd = { "apiward", "lsp" },
  filetypes = { "yaml", "json", "graphql" },
  root_markers = { ".apiward.yaml", ".git" },
})
vim.lsp.enable("apiward")
```

`initializationOptions` can have:

- `compareWith`: the same as `apiward.compareWith` above
- `trusted`: send `false` for folders you don't trust, to skip TypeScript rules and the comparison, which runs `git`
