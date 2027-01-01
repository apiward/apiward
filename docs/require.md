# What every operation needs

Some things belong in every operation: a header to follow a request, a team that owns it, a code in each error. With `require` in [`.apiward.yaml`](configuration.md), `apiward check` reports the operations that don't have them, as `apiward/required`. You choose the names of the entries:

```yaml
# .apiward.yaml
require:
  tracing:
    except: { paths: [/health] }
    header: [X-Request-Id]
    message: Support can't follow a request without it
  lists:
    only: { methods: [GET], tags: [list] }
    query: [limit, cursor]
  errors:
    responses: [4XX, 5XX]
    property: [code, message]
    responseHeader: [X-Request-Id]
  ownership:
    field: [x-owner, summary]
    severity: warn
```

```text
openapi.yaml:9:5  error  GET /orders needs the header X-Request-Id, as require.tracing says: Support can't follow a request without it  apiward/required
```

An operation has to fulfil every entry that it fits.

## For which operations

Without `only` and `except`, an entry is for all operations. Both take the same filters, and all filters of one have to fit:

| Filter | What it takes |
|---|---|
| `paths` | Such as `/orders/{id}` or `/admin/**`. `*` stands for one part of a path or for some of it, `**` for any number of parts |
| `methods` | Such as `[GET, HEAD]` |
| `tags` | One of them is enough |
| `apis` | Names of APIs in the config, such as `[shop, "*-internal"]`. A request to [`apiward serve`](service.md) has to have `api` then |

To check what your API sends to others, say `in`:

```yaml
require:
  signed:
    in: [webhooks, callbacks]
    header: [X-Signature]
    required: true
```

`in` takes `paths`, `webhooks` and `callbacks`. Without it, an entry is only for `paths`: others implement the rest, and seldom need the same. For a webhook or a callback, the filter `paths` takes its name with a `/` before it, such as `paths: [/orderShipped]`.

## What they need

| Field | Where it has to be |
|---|---|
| `header`, `query`, `path`, `cookie` | In the parameters of the operation, or of its path. The case of a header doesn't matter |
| `field` | In the operation itself, and not empty: `summary`, `operationId`, or one of your own such as `x-owner` |
| `property` | In the body of the request, or of the answers in `responses` |
| `responseHeader` | In the headers of all answers, or of those in `responses` |
| `responses` | Which answers: a status such as `404`, all of a kind such as `4XX`, or `default`. `404` also means a `4XX` in the description, if there is no `404` beside it |

It follows every `$ref`. A property can be in `properties`, `required` or `patternProperties`. It can come from `allOf`, has to be in each variant of `oneOf` and `anyOf`, and in the items if the body is a list. Only JSON, XML and forms have properties, so an image is fine without them.

`required: true` asks for more: a header, query parameter or cookie has to be required then, and not only described.

Two more fields help those who read the finding: `message` says why it matters, and `severity` is `error` (default), `warn`, `info` or `off`.

**What can't be read isn't reported:** if a parameter or a schema is on another server, nobody can tell what it has. If a whole path is there, you get one finding that says so. Neither is a property that only `then`, `else` or `dependentSchemas` have. Variants that can't have properties, such as `null`, don't count. A body without a schema is reported.

**What isn't there isn't checked:** an operation without a request body needs no property in it, and an operation that doesn't describe a `4XX` isn't reported for that. Parameters count too if they are optional, unless the entry has `required: true`.

**What operations share** is reported once. If fifty operations use `components/responses/Error`, and it has no `code`, that is one finding at the answer.

## Credentials

Don't require `Authorization` as a `header`: OpenAPI 3 ignores a parameter with this name, and `apiward check` says so. `Accept` and `Content-Type` are ignored too. In Swagger 2.0, all three count. Which operations need credentials is in their `security`, and [`access`](access.md#say-what-is-intended) checks that:

```yaml
access:
  health: { paths: [/health], needs: nothing }
  rest: { needs: credentials }
```

## When something else is needed

A [waiver](configuration.md#waivers) can accept a single operation, and a [baseline](configuration.md#baselines) all that are there today. For everything that `require` doesn't have, [write a rule](rules.md). Which names are right at all is a matter of the [data dictionary](dictionary.md).

## GraphQL

With `query`, `mutation` or `subscription` in `in`, an entry is for the operations of your GraphQL schemas:

```yaml
require:
  protected:
    in: [mutation]
    except: { paths: [/login] }
    directive: [auth]
  paged:
    in: [query]
    only: { paths: ["/list*"] }
    argument: [first]
    required: true
  described:
    in: [query, mutation, subscription]
    field: [description]
    severity: warn
```

| Field | Where it has to be |
|---|---|
| `directive` | On the operation, or on the whole type, such as `type Mutation @auth` |
| `argument` | In the arguments of the operation. With `required: true`, it needs a `!` and no default value |
| `field` | Only `description` |

`paths` takes the name of an operation with a `/` before it. An entry is either for OpenAPI or for GraphQL.
