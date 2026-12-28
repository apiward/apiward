# Who can call what

`apiward access` lists what each operation of an OpenAPI description needs: which are public, and which security schemes and scopes the others ask for. An operation can have its own `security`, or that of the whole API. The list has the result, so you don't have to work it out.

With `--base`, it also shows what a change opened. `apiward diff` doesn't fail for that: an operation that needs no credentials any more breaks no client.

```bash
npx apiward access openapi.yaml                     # one file
npx apiward access --base origin/main               # the APIs in .apiward.yaml, and what changed
npx apiward access --format json --output access.json   # for scripts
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

| In text | `access` in JSON | Meaning |
|---|---|---|
| `public` | `public` | The contract says that no credentials are needed: `security: []` |
| `public, or with …` | `optional` | It works without credentials, and with them |
| `no word about security` | `unsaid` | Neither the operation nor the API has a `security`. Nobody can tell whether that is intended |
| the schemes | `protected` | One of the ways is needed. Schemes with `and` between them are needed together |

Public isn't wrong, so the exit code doesn't depend on it. Compare the list with what you intended, or write that down.

## Say what is intended

With `access` in `.apiward.yaml`, `apiward check` reports each operation that asks for less than it should, as `apiward/access-policy`. You choose the names of the classes:

```yaml
# .apiward.yaml
access:
  open:  { paths: [/health, "/items/**"], methods: [GET], needs: nothing }
  admin: { tags: [admin], needs: [{ oauth: [admin] }] }
  rest:  { needs: credentials }
```

Here, `GET /items` may be public, and everything else needs credentials. If somebody makes `GET /orders` public:

```text
openapi.yaml:9:37  error  GET /orders is "rest" in the access policy, which needs credentials, but it is public  apiward/access-policy
```

The first class that fits an operation counts, so begin with the special ones. An operation that fits none is reported too: end with a class without filters, or leave it out to decide about each new operation.

| Field | What it takes |
|---|---|
| `paths` | As in the description, without the path of the server. `*` stands for one part of a path or for some of it, `**` for any number of parts: `/admin/**` is `/admin` and all below. The names of parameters don't matter: `/orders/{id}` is `/orders/{orderId}` too |
| `methods` | Such as `[GET, HEAD]`. Left out: all |
| `tags` | One of them is enough. Whoever writes the description chooses the tags, so `paths` are safer for what may be public |
| `apis` | Names of APIs in the config, such as `[shop, "*-internal"]`. A request to [`apiward serve`](service.md) has to have `api` then |
| `needs` | `nothing`: it may be public, and doesn't have to be. `credentials`: any, but not optional. Or a list like `security` in OpenAPI, with the names of the schemes |

All filters of a class have to fit.

With `needs: [{ oauth: [admin] }, { key: [], mtls: [] }]`, each way that the operation offers has to have the scope `admin` of `oauth`, or both `key` and `mtls`. It can ask for more.

The policy is for all OpenAPI descriptions of the config, whatever [rule set](configuration.md#rule-sets) they use. It is an error like any other:

- `rules:` can make it a warning.
- A [waiver](configuration.md#waivers) can accept one operation, or a path if it has a `$ref` to its operations.
- With a [gate](service.md#decide-what-is-mandatory), it has to be in `mandatory` to fail.

## What changed

With `--base`, the APIs in `.apiward.yaml` are compared with that revision. `⚠` marks an operation that needed credentials and doesn't any more. It also finds changes that are easy to miss in a review, such as a changed default of the whole API, or a scheme that keeps its name and moves its key from a header into the address.

An operation is the same if its method and path are, whatever its path parameters are called. A scheme that only gets another name isn't a change, but another address to get tokens from is: somebody else is trusted then. An API that is no longer in the config is named too.

If the old version refers to a file that git doesn't have, the APIs can't be compared, and the exit code is 3.

## JSON

| Each API has | |
|---|---|
| `operations` | `method`, `path`, `id` and `access` of each. `requirement` is the position in `requirements`. `inherited` says whether it comes from the whole API |
| `requirements` | Each different one, once: `access` and `ways`. One of the `ways` is enough, and needs all its schemes with their `scopes` |
| `schemes` | What the names mean: `about`, and the `addresses` that give credentials. `null` if the contract doesn't describe the scheme |
| `problems` | Why the list can be wrong or lack something, such as scopes that aren't a list, or a path that can't be read. Look at these before a tool relies on the list |
| `against` | With `--base`, for a new API that `supersedes` another one: the API that it is compared with |
| `changes` | With `--base`: the `operation` and its `kind`, which is `opened`, `closed`, `changed`, `added` or `removed`. `before` and `after` are for people, so long ones are cut |

Webhooks and callbacks aren't listed: the provider calls those. At most 50,000 operations are listed, and `problems` says how many are left out. Then a comparison can name operations that only moved.
