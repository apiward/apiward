# Getting started

Apiward checks API descriptions: Swagger 2.0, OpenAPI 3.0, 3.1 and 3.2, and GraphQL schemas. It answers two questions:

- **Is the description correct and complete?** `apiward check`
- **Does this change break the people who use the API?** `apiward diff`

You need [Node.js](https://nodejs.org) 24 or later. To look around without installing anything, use the [playground](https://apiward.github.io/apiward/playground/): it runs in your browser and uploads nothing.

## 1. Set up your project

This page uses a small API with a few mistakes, so that you can compare the results. To follow along, make a folder called `bookshop` and save the example in it as `openapi.yaml`. Or use your own repository right away.

<details><summary>The example: openapi.yaml</summary>

```yaml
openapi: 3.1.0
info:
  title: Bookshop
  version: 1.0.0
paths:
  /books/{bookId}:
    get:
      summary: One book
      responses:
        "200":
          description: The book
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Book" }
  /books:
    get:
      responses:
        "200": { description: All books }
components:
  schemas:
    Book:
      type: object
      required: [id, title]
      properties:
        id: { type: string }
        title: { type: string }
```

</details>

In that folder, run:

```bash
npx apiward init
```

```
Wrote .apiward.yaml with 1 API:
  bookshop                 openapi.yaml  (openapi 3.1.0)
Next: apiward check
```

`init` finds the API descriptions, OpenAPI and GraphQL, and lists them in `.apiward.yaml`. It leaves out test data, templates and copies of older releases, and says so. Open the file and give your APIs names that you recognise, because results, baselines and waivers use them:

```yaml
# .apiward.yaml
extends:
  - apiward:recommended

apis:
  bookshop:
    entry: openapi.yaml
```

- List only the **entry** file of each API. Files that it refers to with `$ref` are checked along with it.
- If you keep a bundled copy next to the source, list only one of them, or every problem is reported twice.
- A GraphQL API lists its files instead: `catalog: { format: graphql, files: ["schema/**/*.graphql"] }`.

> To keep everyone on the same version, install it in the project with `npm install --save-dev apiward`. `npx apiward` then uses that version.

## 2. Check it

```bash
npx apiward check
```

```
openapi.yaml
  …
  openapi.yaml:7:5  error  GET /books/{bookId} uses {bookId} but declares no "in: path" parameter named "bookId"  oas3.1/path-params-declared
    Every {variable} in a path must be declared as a required path parameter, …
    How to fix: Declare each {variable} of the path under `parameters` with the same name, `in: path` and `required: true`. …
  …
  openapi.yaml:16:5  warn   GET /books has no summary or description  apiward/operation-description
    Without a summary or description, readers of the docs and generated SDKs only see a method and a path; …
    How to fix: Add a `summary` that says in a few words what it does, such as "List the pets of a store". …
  …

✖ 1 error, 7 warnings, 6 info in 1 API
```

Each problem has its place, how serious it is, what is wrong and the name of the rule. Why it matters and how to fix it come below, once for each rule. For more about a rule, run `npx apiward explain oas3.1/path-params-declared`.

If a rule finds many problems, only the first few are listed, with a count of the rest. `--all` lists them.

There are two kinds of rules:

| Rules | Check | Can you turn them off? |
|---|---|---|
| `swagger2/…`, `oas3.0/…`, `oas3.1/…`, `oas3.2/…`, `graphql/…` | The specification itself | No, but you can [waive](configuration.md#waivers) a single problem |
| `apiward/…` | Good practice: descriptions, error responses, security | Yes |

Only **errors** make the command fail, with exit code 1. To change how serious a rule is, set it in `.apiward.yaml`:

```yaml
# .apiward.yaml
apis:
  bookshop: { entry: openapi.yaml }
rules:
  apiward/operation-description: error
  apiward/info-license: off
```

### While you edit

```sh
npx apiward check --watch
```

It checks again each time you save a file the project uses, and says how many problems are new or fixed. In VS Code you can have [the results in the editor](editors.md) instead.

### Fix the simple ones

```sh
npx apiward check --fix --dry-run   # show what would change
npx apiward check --fix             # change the files
```

`--fix` corrects what has only one sensible answer and doesn't change what the API means:

- misspelled fields and values, such as `sumary`
- a `$ref` that differs from a definition only in capital letters
- path parameters that aren't marked `required: true`
- quotes around YAML text that some tools read as something else, such as `NO` or `16:9`
- in GraphQL, type names that differ only in capital letters, and default values with missing or extra quotes

It keeps your comments and formatting, changes only files in the project, and skips waived and baselined problems. Everything else needs a decision from you; the [VS Code extension](editors.md) and the [playground](https://apiward.github.io/apiward/playground/) offer fixes for some of it. The playground's **Fix all** makes the ones that are most likely right, and can be undone.

To see only what breaks the specification, without our recommendations, name the file: `npx apiward check openapi.yaml --no-recommended`. Output without colors comes with `--no-color`, or `NO_COLOR=1` in the environment.

## 3. Already have a long list of problems?

You don't have to fix an existing API before you can use Apiward. Record today's problems once, and only new ones count from then on:

```bash
npx apiward baseline
```

```
✔ bookshop: 14 issues recorded in .apiward/baselines/bookshop.json
```

Commit that file. `check` now passes and says `14 baselined`. As you fix problems, run `baseline` again to shrink the list.

## 4. Find breaking changes

This compares with an earlier version in git. Commit your API to `main`, with `.apiward.yaml`. Then change it on a branch, for example by removing `title` from `Book` (and from its `required` list), and compare:

```bash
npx apiward diff --base main
```

```
bookshop  3.1.0 → 3.1.0
  ✖ breaking Response property "title" of GET /books/{bookId} was removed  required-property-removed  openapi.yaml:21:5
      instead:   Keep it and mark it `deprecated: true`. Remove it in a new major version.
      to accept: - { change: required-property-removed, api: bookshop, subject: "GET /books/{} response 200 application/json title", reason: "…" }
  1 breaking, 0 risky, 0 safe

✖ 1 breaking change fails this check
```

If you meant to do it, add the `to accept` line to `.apiward/waivers.yaml` with your reason. That is a **waiver**: this one change passes, and the reason stays with the code. See [Breaking changes](breaking-changes.md).

Without git, compare two files: `npx apiward diff old.yaml new.yaml`.

## 5. Run it on every pull request

On GitHub, add `.github/workflows/apiward.yml`:

```yaml
name: API contracts
on: pull_request

permissions:
  contents: read
  pull-requests: write   # for the comment

jobs:
  apiward:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: apiward/apiward/action@v0.77
```

It runs both checks and writes one comment if something fails or the contract changed, as on this [example pull request](https://github.com/apiward/apiward-demo/pull/1). For GitLab and other systems, see [CI](ci.md).

## Next steps

| You want to | Command | Guide |
|---|---|---|
| See which command is for what | | [Flows](flows.md) |
| Let clients start before the API exists | `npx apiward mock openapi.yaml` | [Mocks](mock.md) |
| Check that the real API does what the contract says | `npx apiward verify traffic.har` | [Verify a running API](verify.md) |
| Test the API at the limits of its contract | `npx apiward cases openapi.yaml` | [Test cases](cases.md) |
| See which operations are public | `npx apiward access openapi.yaml` | [Who can call what](access.md) |
| See whether what you publish is what you reviewed | `npx apiward drift https://api.example.com/openapi.json openapi.yaml` | [What is published](drift.md) |
| Show the API to its readers | | [Embedded docs](embed.md) |
| Turn your API style guide into rules | `npx apiward rules test` | [Writing rules](rules.md) |
| Use or convert a Spectral ruleset | `npx apiward import spectral` | [Spectral rulesets](from-spectral.md) |
| Look up a field of `.apiward.yaml` | | [Configuration](configuration.md) |

## If something goes wrong

| You see | What to do |
|---|---|
| `no .apiward.yaml found here or in a parent folder` | Run `npx apiward init`, or name a file: `npx apiward check openapi.yaml` |
| An API is missing after `init` | Add it under `apis:`. AsyncAPI isn't supported yet |
| `"origin/main" is not a git revision here` in CI | The checkout has no history. Fetch the base branch first: see [CI](ci.md) |
| Custom rules in TypeScript are refused | They need Node 26 or later. Rules in YAML work on Node 24 |
| Exit code 3 | Nothing was checked: the configuration or a file is wrong. The message says where |

Still stuck, or is a result wrong? [Open an issue](https://github.com/apiward/apiward/issues) with a small example.
