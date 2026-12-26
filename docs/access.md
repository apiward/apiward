# Who can call what

`apiward access` lists what each operation of an OpenAPI description needs: which are public, and which security schemes and scopes the others ask for. An operation can have its own `security`, or that of the whole API. The list has the result, so you don't have to work it out.

```bash
npx apiward access openapi.yaml                     # one file
npx apiward access --base origin/main               # the APIs in .apiward.yaml, and what changed
npx apiward access --format json --output access.json   # for a gateway or a review tool
```

```
shop: 4 operations, 1 public

  public
    GET /items

  oauth (OAuth 2): orders:read
    GET /orders

  key (API key in header "X-Key"), or oauth (OAuth 2): orders:write
    POST /orders
    DELETE /orders/{id}

  Changed since origin/main:
    ⚠ GET /items: oauth (OAuth 2): items:read → public
```

It reads the contract only. Whether the API really refuses a request without credentials is for [recorded traffic](verify.md) and [test cases](cases.md) to show.

## What the words mean

| In text | `access` in JSON | |
|---|---|---|
| `public` | `public` | The contract says that no credentials are needed: `security: []` |
| `public, or with …` | `optional` | It works without credentials, and with them |
| `no word about security` | `unsaid` | Neither the operation nor the API has a `security`. Nobody can tell whether that is intended |
| the schemes | `protected` | One of the ways is needed. Schemes with `and` between them are needed together |

Public isn't wrong, so the exit code doesn't depend on it. Compare the list with what you intended.

## What changed

With `--base`, the APIs in `.apiward.yaml` are compared with that revision. `⚠` marks an operation that needed credentials and doesn't any more. It also finds changes that are easy to miss in a review, such as a changed default of the whole API, or a scheme that keeps its name and moves its key from a header into the address.

An operation is the same if its method and path are, whatever its path parameters are called.

## JSON

Each API has `operations` (`method`, `path`, `id`, `access`, `ways`, and `inherited` if the operation has it from the whole API), `schemes` with what their names mean, and `problems`, such as a scheme that isn't described. With `--base`, `changes` has the operations with `kind`: `opened`, `closed`, `changed`, `added` or `removed`.

At most 50 ways are listed for an operation, and 50 schemes or scopes for each. `problems` says so if there are more. Webhooks and callbacks aren't listed: the provider calls those.
