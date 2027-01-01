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

The spelling doesn't matter there. When a name doesn't differ any more, the result says that you can take it out.

## In a pipeline

The exit code is `1` if names differ that may not, and `3` if a file can't be read. `--format json` has all differences, also those that are allowed, with their `reason`.

A tool can compare names and types, but not whether two teams mean the same by a word. For the style of names in each API, [write a rule](rules.md) with the function `casing`.

GraphQL schemas aren't compared so far.

In 0.68, the command was `apiward names`, and the field of `.apiward.yaml` was `names`. Both still work until the next major version.
