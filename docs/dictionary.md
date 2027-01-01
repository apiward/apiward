# Names that all APIs share

When one API has `customerId` as a number and another as a text, everybody who uses both needs code to translate. `apiward dictionary` finds such names in your project:

```bash
npx apiward dictionary
```

```text
✖ customerId: another type in another API
    string (uuid): orders, invoices
      apis/orders.yaml#/components/schemas/Order/properties/customerId
    integer: support
      apis/support.yaml#/components/schemas/Ticket/properties/customerId

✖ createdAt: written in different ways
    createdAt: orders, invoices
      apis/orders.yaml#/components/schemas/Order/properties/createdAt
    created_at: support
      apis/support.yaml#/components/schemas/Ticket/properties/created_at

3 APIs share 41 names: 2 differences
```

What most of the APIs have comes first. It takes no settings, only an [`.apiward.yaml`](configuration.md) with more than one API. Without one, name the files: `npx apiward dictionary orders.yaml support.yaml`.

## What counts

It compares the properties of all schemas, and the parameters in paths, queries and forms.

| Difference | |
|---|---|
| **Types** that no value can have together, such as `string` and `integer`, or a `uuid` and a `date`. Formats that can overlap or that only you know, such as `uri` and `url`, don't count | Reported |
| **Spelling:** `customerId` and `customer_id`. Properties are compared with properties, and parameters with parameters, as a team can write the two in different ways | Reported |
| `null` in one of them, `integer` and `number`, or a format that only one has | Not reported |
| Types that have one in common, such as a text or an object here and an object there | Not reported |
| Lengths, patterns, the values of an `enum`, and what the items of a list are | Not reported |
| Differences inside one API, or between it and the one that it [`supersedes`](configuration.md) | Not reported |

## Names that may differ

`status` can be the state of an order in one API and an HTTP status in another. Say so in `.apiward.yaml`, with the reason:

```yaml
dictionary:
  mayDiffer:
    status: The state of an order, and the HTTP status in errors
    id: Each kind of resource has its own
```

The spelling doesn't matter there. When a name doesn't differ any more, the result says that you can take it out. The [data dictionary](#register-the-names) still has to have such a name, but its type isn't checked.

## Register the names

A data dictionary says once what each name means and which type it has. `apiward check` then reports the names in your OpenAPI descriptions that aren't in it: all properties, and the parameters in paths, queries and forms, or [the places that you choose](#choose-the-places). It can be [for GraphQL](#graphql) too. Put it in a file of its own, and name that in `.apiward.yaml`:

```yaml
dictionary:
  file: dictionary.yaml
```

```yaml
# yaml-language-server: $schema=https://cdn.jsdelivr.net/npm/apiward/schema/dictionary-v1.json
terms:
  customerID:
    means: The customer in the CRM. Never changes
    schema: { type: string, format: uuid }
    insteadOf: [custId, clientNumber]
    extended: error
  displayName:
    means: What people see
    schema: { type: string }

allow:
  - { pattern: "^is[A-Z]", means: A yes or no }

flag:
  - any: ["(Str|Obj)$", "^tmp"]
    except: ["^tmpfs"]
    message: Leave the technical type out of the name
    flags: [nameStr, tmpOrder]
    passes: [tmpfsSize]
  - all: ["^customer", "Name$"]
    in: [property]
    severity: warn
    message: Customers have one name
    instead: displayName
```

| Field | |
|---|---|
| `in` | [The places](#choose-the-places) that the dictionary is for |
| `unregistered` | The severity for a name that is neither in `terms` nor fits `allow`: `error` (default), `warn`, `info` or `off`. Or one for each place |
| `terms` | The registered names, written exactly as they have to be. All fields of a term can be left out |
| `means` | For people. Nothing checks it. [Look it up](#look-a-name-up) in a terminal or an editor |
| `schema` | Its `type`, or a list of them, and its `format`. Only types that contradict it are reported, [as between APIs](#what-counts) |
| `insteadOf` | Other names for the same, which are reported with the right one |
| `extended` | The severity for longer names with this one in them, such as `customerIDName`, `oldCustomerID` and `customerIDs`. It compares whole words, so `customerIdentity` is fine. Default: `off`, because for `id` it would report `orderId` too |
| `allow` | Patterns of names that don't have to be registered |
| `flag` | Patterns of names that you don't want, each with your `message`, and if you like a `severity` and the registered name to use `instead` |

A name that is registered is always fine, also if a pattern fits it. So if `customerIDType` is right, register it. Other names get one finding: the first of `insteadOf`, `flag`, `extended` and `unregistered` that has something to say.

**Patterns** are regular expressions, such as `^tmp` or `/^tmp/i`. An entry has one of `pattern`, `any` (one of them fits) and `all` (each of them fits), and can have `except` (none of them fits) and `in` (only [these places](#choose-the-places)). With `flags` and `passes` you test an entry: Apiward tells you if it doesn't report the first ones, or reports one of the others.

### One dictionary for several APIs

All APIs in `.apiward.yaml` use the same dictionary, so one file is enough. [This example](../examples/data-dictionary/README.md) has two APIs that share one:

```yaml
# .apiward.yaml
dictionary:
  file: dictionary.yaml
apis:
  orders:  { entry: apis/orders.yaml }
  support: { entry: apis/support.yaml }
```

```yaml
# dictionary.yaml
terms:
  customerId:
    means: The customer in the CRM
    schema: { type: string, format: uuid }
    insteadOf: [custId]
```

`orders.yaml` has `customerId` as a `uuid`. `support.yaml` has it as a number, and also a `custId`, so `npx apiward check` says:

```text
apis/support.yaml
  apis/support.yaml:14:9  error  customerId is integer here, and string (uuid) in the data dictionary  apiward/dictionary
  apis/support.yaml:16:9  error  custId is called customerId in the data dictionary  apiward/dictionary

✖ 2 errors in 2 APIs
```

**APIs in different repositories** can share it too. Keep the dictionary in a repository of its own, and publish it as an npm package, for example. Each project installs the package and names the file in it:

```yaml
# .apiward.yaml of each project
dictionary:
  file: node_modules/@acme/api-dictionary/dictionary.yaml
```

The version in `package.json` then says which dictionary counts, so a change to it breaks no build before the project updates. Any other way that puts the file on the disk works as well, such as a Git submodule. It has to be a file: Apiward doesn't fetch it from a web address.

Add new names in the repository of the dictionary, not in the installed copy: the next install replaces that. To see what a project would add, let Apiward write to a copy:

```bash
cp node_modules/@acme/api-dictionary/dictionary.yaml new-names.yaml
npx apiward dictionary write --output new-names.yaml
```

### Choose the places

A team can write headers, query parameters and properties in different ways, or want a dictionary for some of them only:

```yaml
in: [property, query, header]

unregistered:
  property: error
  query: warn
  header: off

terms:
  customerID: { schema: { type: string, format: uuid } }
  X-Tenant: { in: [header], means: The customer's own area }

flag:
  - { pattern: "_", in: [property, query], message: We write camelCase }
  - { pattern: "/^(?!x-)/i", in: [header], except: ["/^(etag|location)$/i"], message: Our headers start with X- }
```

| Place | |
|---|---|
| `property` | Properties of all schemas, in requests and answers |
| `query`, `path`, `form` | Parameters. `parameter` is short for these three |
| `header` | Headers of requests and answers |
| `cookie` | Cookies of requests |
| `field` | GraphQL: fields of types and inputs |
| `argument` | GraphQL: arguments of fields |

- **`in` at the top** says what is checked at all. Without it: `[property, parameter]`. Headers and cookies have to be named, because many of them have standard names that no team chose. So do the fields and arguments of [GraphQL](#graphql).
- **`in` of a term, `allow` or `flag`** makes it count only there. Here, `X-Tenant` is right as a header, and not as a property.
- **`unregistered`** has one severity for everything, or one for each place. Places that it leaves out have `error`. With `off`, only `flag`, `insteadOf`, `extended` and the types count there.
- **The case of a header** doesn't matter, so `x-tenant` is `X-Tenant`. Patterns do see it, unless they are written as `/^x-/i`.
- **Not checked:** `Authorization`, `Accept` and `Content-Type` as headers in OpenAPI 3, which ignores them, and the names in security schemes.

### GraphQL

The same dictionary can be for GraphQL schemas too. Name their places in `in`:

```yaml
in: [property, parameter, field, argument]
terms:
  customerId: { means: The customer in the CRM, schema: { type: string } }
  customer_email: { in: [property, parameter] }
  customerEmail: { in: [field, argument] }
allow:
  - { pattern: "^(edges|node|pageInfo|cursor)$", in: [field] }
```

- **A term without `in`** is for all of them. Where REST and GraphQL write a name in different ways, register both, each with its places.
- **The fields of `Query`, `Mutation` and `Subscription`** aren't checked, as they are what an API can do, and not data. Their arguments are.
- **Types:** `Int` is `integer`, `Float` is `number`, an enum is `string`, and a list is `array`. `ID` and your own scalars fit every type.

### Try it

[Open an example in the playground](https://apiward.github.io/apiward/playground/?sample=dictionary): two APIs with one dictionary. **Docs** there shows the meanings. The same files are in [the example](../examples/data-dictionary/README.md).

### Look a name up

Before you add a field, ask what the dictionary has for it:

```bash
npx apiward dictionary show                     # all names, with their meanings and types
npx apiward dictionary show custId invoice      # names that you want to use, or words to look for
```

```text
customerID  string (uuid)
    The customer in the CRM. Never changes
    instead of custId, clientNumber

✖ custId is called customerID in the data dictionary
✖ invoice isn't in the data dictionary

1 name found in dictionary.yaml
```

If a name is only wrong in some places, such as in properties but not in headers, they are behind the message.

The documentation in [the playground](https://apiward.github.io/apiward/playground/) and in [`apiward mock --docs`](mock.md#see-it-in-a-browser) has the meanings too, for names that your description doesn't explain.

[Editors](editors.md) show the meaning when you point at a name, and [AI agents](mcp.md#tools) can look names up before they write.

### Write it from your APIs

Nobody has to type all names of the APIs that exist:

```bash
npx apiward dictionary write
```

This writes `dictionary.yaml` with every name, the type that most APIs give it, and its description as the meaning. Then go through it:

- **Fill in** the meanings that are still empty, and correct those that only fit one place.
- **Decide** where a comment says that other APIs have another type. The check reports those APIs until they agree, unless the name [may differ](#names-that-may-differ).
- **Spellings** that only a few APIs have are left out, so the check reports them.

Run it again whenever you like. It only adds names that are new, and lists those that no API has any more, if all APIs could be read completely. It also lists patterns in `except` that no API needs any more, so you can delete them, unless another project uses the same dictionary. One that an example in `passes` needs isn't listed. All that you wrote stays as it is. Names that `allow` or `flag` covers aren't added.

It follows [the places](#choose-the-places) of the file. To start with headers too, first make a `dictionary.yaml` that has only the line `in: [property, parameter, header]`. A name that is right in some places and reported in others gets an `in`. Places where `unregistered` is `off` are left out, unless it is `off` for all.

If you would rather register names one after the other, start with a [baseline](configuration.md#baselines), or with `unregistered: info`.

**Severity:** all findings belong to the rule `apiward/dictionary`. If you give it a severity under `rules`, that one counts for all of them.

## In a pipeline

For the dictionary file, `apiward check` is enough. For `apiward dictionary`, the exit code is `1` if names differ that may not, and `3` if a file can't be read. `--format json` has all differences, also those that are allowed, with their `reason`.

A tool can compare names and types, but not whether two teams mean the same by a word. For the style of names in each API, [write a rule](rules.md) with the function `casing`.

`apiward dictionary` without a file doesn't compare GraphQL schemas. [With a dictionary](#graphql), `apiward check` does.

In 0.68, the command was `apiward names`, and the field of `.apiward.yaml` was `names`. Both still work until the next major version.
