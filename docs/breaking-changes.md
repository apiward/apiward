# Breaking changes

`apiward diff` compares two versions of an API and tells you which changes can break the clients that use it.

```bash
npx apiward diff --base origin/main      # your working copy against a branch, tag or commit
npx apiward diff old.yaml new.yaml       # two files
npx apiward diff --base v1.4.0 --format markdown   # a changelog
```

With `--base`, all the APIs in [`.apiward.yaml`](configuration.md) are compared, including changes that you haven't committed yet. Nothing is checked out, so your files stay as they are. For example, after a property was removed:

```text
bookshop  3.1.0 → 3.1.0
  ✖ breaking Response property "title" of schema "Book" was removed (used by GET /books/{bookId}, other schemas)  required-property-removed  openapi.yaml:20:5
      instead:   Keep it and mark it `deprecated: true`. Remove it in a new major version.
      to accept: - { change: required-property-removed, api: bookshop, subject: "response schema Book title", reason: "…" }
  1 breaking, 0 risky, 0 safe

✖ 1 breaking change fails this check
```

From here, either [avoid the break](#avoiding-the-break), or [accept it](#accepting-an-intended-change) if you mean it. The exit code is 2 if something breaks, 0 if not, and 3 if the versions can't be compared.

To compare each pull request, see [CI](ci.md). The [VS Code extension](editors.md#breaking-changes) shows breaking changes while you edit. To try it without installing anything, open the [example in the playground](https://apiward.github.io/apiward/playground/?sample=changes), or load your own old and new version there under **Compare versions**; they stay in your browser.

## What counts as breaking

Every change gets one of three levels:

| Level | Meaning | Fails the command? |
|---|---|---|
| **breaking** | Existing clients can fail | Yes, with exit code 2 |
| **risky** | Clients can fail if they made assumptions, such as handling every enum value | No |
| **safe** | Existing clients keep working. Listed with `--show-safe` | No |

Direction matters. **Requests** may accept more than before, and **responses** may promise more than before, but not the other way around:

| Change | In a request | In a response |
|---|---|---|
| New optional property | safe | safe |
| New required property | breaking | safe |
| Optional property becomes required | breaking | safe |
| Required property becomes optional | safe | breaking |
| Optional property removed | risky | risky |
| Required property removed | risky | breaking |
| New enum value | safe | risky |
| Enum value removed | breaking | safe |
| Property removed from an object with `additionalProperties: false` | breaking | breaking or risky |

**Callbacks and webhooks** are requests that the API sends, so what clients receive is their body. Removing one, or its body, is breaking. If it was marked `deprecated: true` before, removing it is risky. The responses are the other way around: receivers send them, so a status that the API no longer accepts, or a property that it now requires in them, is breaking.

**Servers:** when an address is removed or changed (`/v1` to `/v2`), that is risky and not breaking: the old one can still work, for example with a redirect, and a description can't say that. Variables count with each value in their `enum`; without one, they can have any value.

[Kinds of changes](change-kinds.md) lists every one, for OpenAPI and GraphQL.

An API can be split into several files. Moving a part to another file, or renaming a file together with the references to it, isn't a change. When a `$ref` no longer leads anywhere, nobody can tell what changed behind it, so that is reported as breaking (`reference-lost`). One that was broken before too is listed once as risky (`reference-unresolved`) when anything in the files changed, because what is behind it wasn't compared. A remote file that isn't loaded is only mentioned when its address changes.

A path can have a `$ref` and more next to it, such as `parameters` or an operation. Both count. If both have the same operation or parameter, the one next to the `$ref` counts and the other one is ignored: `apiward diff` compares it, and the mock, test cases, recorded traffic and the documentation use it too. OpenAPI leaves open which one counts, so tools can differ: better have it in one place only.

The two versions of the API don't need the same version of OpenAPI. Only what clients send and receive counts, so a Swagger 2.0 file can be compared with the OpenAPI 3 file that replaces it, to see whether the conversion changed the API. ([`apiward upgrade`](upgrading.md) does both.)

```bash
npx apiward diff swagger.yaml openapi.yaml
```

## Avoiding the break

Each breaking change comes with an `instead` line: how to get what you want without breaking clients. For example, when a property changes its type, keep it as it is, add a new one with the new type, and mark the old one `deprecated: true`. The pull request comment, VS Code and the playground show the same advice.

## Accepting an intended change

Each breaking change comes with a `to accept` line, and in VS Code with a [quick fix](editors.md#breaking-changes) that does this for you. Add it to the list in `.apiward/waivers.yaml` with a reason, in the same pull request. Create the file if you don't have one. On one line or on several, it means the same:

```yaml
- change: operation-removed
  api: bookshop
  subject: "GET /books/{}/legacy"
  reason: Announced in October; no calls in the last 30 days
  owner: "@books-team"
  expires: 2027-03-31
```

`subject` is the exact text from the report, or its beginning followed by `*`. `owner` and `expires` are optional. After the expiry date the change fails again if it is still in the comparison, and the report says until when it was accepted, and why.

A change to a shared schema is reported once, with the places that use it. Accepting the schema's subject (`response schema Book title`) covers all of them. Accepting one operation's subject covers only that operation.

## A new version of an API

A new major version is allowed to break things. Say which API it replaces:

```yaml
# .apiward.yaml
apis:
  books-v1: { entry: v1/openapi.yaml, status: deprecated }
  books-v2: { entry: v2/openapi.yaml, supersedes: books-v1 }
```

While `books-v2` is new, it is compared with `books-v1`: the differences are listed but don't fail. Once it is on the base branch, it is compared with itself like any other API, and breaking changes fail again. For two files, use `--successor`.

## Removing an API

Taking an API out of `.apiward.yaml` is a breaking change too. To remove one:

1. Mark it `status: deprecated`, and see [who still calls it](retirement.md).
2. When nobody does, set `status: retired` and merge that.
3. Remove it from `.apiward.yaml`.

## Changed descriptions

An AI agent chooses an operation, and fills in its fields, by their `summary` and `description`. A changed text can change what it does, although nothing in the API changed. Most teams don't want to see these, so they are only listed when you ask for them:

```bash
npx apiward diff --base origin/main --descriptions
```

If an API in `.apiward.yaml` extends [`apiward:agents`](agents.md), its changed descriptions are always listed, also in the pull request comment.

They are **risky** (`description-changed`), so they never fail the command, and they come after the other risky changes. The pull request comment has them in a list of their own.

Next to them is [how much text the API is as tools](agents.md#the-size-of-the-api) for an agent, if that changed.

The texts of operations, parameters, request bodies, responses, headers and all parts of schemas are compared, also in the requests of webhooks and callbacks, but not in what receivers answer to those. A shared text is listed once. The message shows where the old and the new text differ; `--format json` has both under `text`, up to 10,000 characters each. Other line breaks and spaces don't count. This works for OpenAPI and Swagger 2.0, not for GraphQL, and editors don't show it.

Two things aren't looked at: the parameters that all requests of a callback share, and what is behind a `$dynamicRef` that can mean several schemas if only one of the versions has it. If more than 25,000 texts changed, `diff` says so in one line and lists none of them.

## What your clients use

A change can break clients in general and still be fine for those you have. Or a waiver accepts it, although one of them needs what it removes. If your clients say what they use, Apiward tells you which of them a change breaks.

Each client has a small OpenAPI description, or a GraphQL schema for a GraphQL API, with only what it uses:

```yaml
# consumers/billing.yaml
openapi: 3.1.0
info: { title: What billing uses, version: "1" }
paths:
  /books:
    get:
      responses:
        "200":
          description: The books
          content:
            application/json:
              schema:
                type: array
                items:
                  type: object
                  required: [title, price]
                  properties:
                    title: { type: string }
                    price: { type: number }
```

List them for the API:

```yaml
# .apiward.yaml
apis:
  shop:
    entry: openapi.yaml
    consumers:
      billing: consumers/billing.yaml
      reader: consumers/reader.yaml
```

`apiward diff --base origin/main` then says it for each client, after the general result:

```text
shop, as billing uses it (consumers/billing.yaml)
  ✖ breaking Response property "price" of schema "Book" changed type from number to string  type-changed  openapi.yaml:63:9
  to accept: change consumers/billing.yaml once those who look after billing agree

shop, as reader uses it (consumers/reader.yaml)
  ✔ What it uses still fits
```

- **It fails the check, also if a waiver accepts the change.** The client's file is the agreement: when its team no longer needs something, it is removed there.
- **Only what held before the change counts.** What a client leaves out, such as how to sign in, isn't reported. If something in its file didn't fit the API before either, a line says so. What a shared schema of the client says counts once for all other schemas that refer to it.
- **What no client lists can still be in use.** So it stays a breaking change in the general result.
- **The file has to be valid.** With an error in it, such as a `$ref` that leads nowhere, a break could be missed, so the run stops with exit code 3.
- **The client writes what it needs:** `required` in an answer for what it can't do without, and in a request for what it always sends.
- A new API, and [a new version of one](#a-new-version-of-an-api), has no clients to break yet, so their files aren't compared.

**GraphQL clients** can list their queries instead, so nobody has to write a schema for this:

```yaml
# .apiward.yaml
apis:
  shop:
    files: ["schema/*.graphql"]
    consumers:
      app: app/src/**/*.graphql
      web: web/persisted-queries.json
```

That takes `.graphql` files, which share their fragments, and the manifests of persisted queries that Apollo and Relay make. A change is reported if a query uses what changed. The values of variables aren't in these files, so a change that depends on them, such as a removed field of an input type, is shown as `risky` and doesn't fail.

The client's team can keep the file in its own repository and check it there: `npx apiward diff billing.yaml openapi.yaml` compares the two, and also names what the client left out.

In JSON, each client is an entry of its own in `apis`, with `consumer` and `file`.

## What recorded traffic uses

A change can be breaking, and still hit something that nobody calls. If you have a recording of real requests, `diff` can say what they used of the old version:

```bash
npx apiward diff --base origin/main --traffic traffic.har
```

```
  ✖ breaking Response property "title" of GET /books/{bookId} was removed  required-property-removed  openapi.yaml:21:5
      recorded:  seen in 42 of 50 answers
```

The [same recordings](verify.md#recordings) work as for `apiward verify`: HAR files, or one request with its answer per line. `--traffic` can be repeated, and `--server` says where the API was called, if the contract doesn't.

| Recorded | Meaning |
|---|---|
| `seen in 42 of 50 answers` | 42 have the property, parameter, value or whatever changed. 50 could have it: here, those with the object that the property is in |
| `what it belongs to was seen in 4 of 4 requests` | The change is about a part of what was counted: something new, such as a required parameter, or a limit, a type or null that is no longer accepted. How many requests it hits isn't known |
| `missing in 8 of 50 requests` | Something became required, and 8 don't have it. Those are the ones that break |
| `not seen in 50 answers that could have it` | There was traffic for it, and none used it |
| `no traffic for it, so nothing is known` | No recorded request or answer had the place where it could be, such as the operation, the status or the object around it |
| `unknown: …` | The recording can't tell, for example because it leaves out bodies or cookies |

**This never makes a change safe.** The level of a change is the same with and without a recording, and so is the exit code of a comparison. Only a recording that can't be read, or that has no request for any of the APIs, ends with exit code 3 and without a report: otherwise a recording from the wrong place would look like an API that nobody uses. A client that wasn't recorded, such as one that runs once a month, can still use what wasn't seen.

Requests are counted, and not objects: a list with 100 orders is one answer. A shared schema is counted in all operations that use it, and requests and answers are counted apart. The output has numbers and names from the contract, and nothing that was sent.

What can't be told, and is `unknown`: streams (`itemSchema`), bodies in a media type that the contract doesn't have, webhooks and callbacks, servers and security schemes, media types of Swagger 2.0, and parts of a schema that depend on a condition (`if`, `not`, `patternProperties`, `dependentSchemas` and similar).

**GraphQL:** a request says itself what it uses, so the fields, arguments, input fields, enum values, fragments and directives of its query and variables are counted, and always as requests. A field that is asked for through an interface counts for the types that implement it, too. What is in the answers isn't looked at: for a new enum value, the report says how many requests get that enum. If some requests can't be read, such as those with only the ID of a persisted query, a field that wasn't seen is `unknown`. So are subscriptions, which recordings rarely have. For an argument that becomes required, or whose default changes, the report counts the requests that leave it out somewhere.

<details><summary>The same for scripts, with --format json</summary>

Each change has `observed`:

| Field | |
|---|---|
| `status` | `seen`, `not-seen`, `unobserved` or `unknown` |
| `in` | `requests` or `answers` |
| `count`, `of` | How many use it, and how many could |
| `operations` | If several operations use what changed: how many of them have traffic |
| `around` | `true`: the count is for what the change is in |
| `missing` | `true`: the count is of those without something that became required |

Things that were added to the API as a whole, such as an operation, have no `observed`.

Each API has `traffic`, with the number of requests, the operations that they were for, and when the first and last one were sent if the recording says it. An API that can't be counted, such as one whose old description can't be read, has none.

</details>

## Old and new values for scripts

With `--format json`, many changes have their values under `details`, so that a script doesn't have to read the `message`, whose wording can change:

```json
{
  "kind": "constraint-tightened",
  "message": "The maximum of the query parameter \"limit\" of GET /books was lowered from 100 to 50",
  "details": { "field": "maximum", "before": 100, "after": 50 }
}
```

`before` or `after` is missing if there was no value, or there is none any more. A value that is `null` is there as `null`.

<details><summary>All fields and the kinds of changes that have them</summary>

| `field` | Kinds of changes | Values |
|---|---|---|
| `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minLength`, `maxLength`, `minItems`, `maxItems`, `minProperties`, `maxProperties`, `minContains`, `maxContains`, `uniqueItems` | `constraint-tightened`, `constraint-loosened` | As in the description |
| `multipleOf` | `constraint-tightened`, `constraint-loosened`, `constraint-changed` | As in the description |
| `pattern` | `pattern-added`, `pattern-changed`, `pattern-removed` | As in the description |
| `format` | `format-added`, `format-changed`, `format-removed`, `number-format-widened`, `number-format-narrowed`, `number-format-described` | As in the description |
| `default` | `default-changed`, and in GraphQL `default-value-changed` | As in the description. In GraphQL, an enum value is a string |
| `enum` | `enum-value-added`, `enum-value-removed` | The one value that was added (`after`) or removed (`before`). Each value is a change of its own |
| `enum` | `enum-added`, `enum-removed` | The whole list. `const` counts as a list with one value |
| `x-extensible-enum` | `enum-value-removed` | The one value that was removed |
| `serialization` | `request-parameter-style-changed`, `form-field-style-changed` | `{ "style": "form", "explode": true }`, with the defaults filled in, or `{ "contentType": "application/json" }` |
| `allowReserved` | `request-parameter-encoding-changed` | As in the description |
| `status` | `response-status-added`, `response-status-removed`, `response-success-status-removed`, `receiver-status-added`, `receiver-status-removed` | A string such as `"200"`, `"4XX"` or `"default"` |
| `mediaType` | `media-type-added`, `media-type-removed`, `media-type-parameters-changed` | The name, such as `"application/json"` |

</details>

Other kinds have no `details`. These can be without them too, so be ready for that: some limits aren't a single value, such as two patterns in an `allOf` that both apply. Values are also left out, and never cut off, when

- the two are longer than 10,000 characters together, or have more than 10 levels of lists and objects,
- a number can't be given exactly, such as a whole number above 9,007,199,254,740,991,
- all values in one comparison are longer than 2,000,000 characters. The first changes in the list, which are the worst, keep theirs.

For Swagger 2.0, `collectionFormat` is given as the `style` and `explode` that mean the same (`tsv` as `tabDelimited`).

To see how an operation gets to a changed schema that is behind several references, add [`--trace`](ci.md#how-a-definition-is-reached).

## Files that can't be compared

For some files, nobody can say what they had before. If the earlier version of an API is one of these or refers to one, `diff --base` ends with exit code 3 and says which:

| File | What to do |
|---|---|
| Git ignores it, such as a generated description | Commit it |
| It is in a submodule whose earlier commit isn't fetched | Fetch submodules with their history: `git submodule update --init` and `git fetch --recurse-submodules` |
| It is outside of the repository | Move it into the repository |

Or compare two files with `npx apiward diff old.yaml new.yaml`. Links and submodules are followed otherwise.

## Very large schemas

A schema can have up to 2,000 parts: its `allOf` members and what they refer to, all together. When there are more, or when very many schemas share such parts or have to be compared each with each other, `diff` doesn't report changes for that API. It says which limit was reached and ends with exit code 3, so that a change is never missed without a word. If you get there, split the schema up, or replace long `allOf` lists with `properties`.

The same goes for very large APIs, far beyond real ones:

| Message | What to do |
|---|---|
| `the operations have too many … in common to compare them all` | Thousands of operations share an answer, body or path with very many headers, media types or parameters, and it changed. Make the shared part smaller, or split the API |
| `there are more than 1,000,000 changes, …` | Compare versions that are closer to each other, or change shared parts one at a time |
| `the schemas lead to each other in chains that are too long …` | Hundreds of schemas each define a property several times that leads to the next one. Define it once |
