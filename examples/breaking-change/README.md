# Find a breaking change

The new version of an API has another name for a field, and a parameter that is required from now on. Both look harmless, and both break the clients that are there.

```console
$ npx apiward diff old/openapi.yaml new/openapi.yaml
new/openapi.yaml  3.1.0 → 3.1.0
  ✖ breaking Required query parameter "region" was added to GET /orders  request-parameter-required-added  new/openapi.yaml:9:11
      instead:   Add it as optional, and let the server choose a value when it is missing.
      to accept: - { change: request-parameter-required-added, api: new/openapi.yaml, subject: "GET /orders query region", reason: "…" }
  ✖ breaking Response property "total" of schema "Order" was removed  required-property-removed  new/openapi.yaml:18:5
      instead:   Keep it and mark it `deprecated: true`. Remove it in a new major version.
      to accept: - { change: required-property-removed, api: new/openapi.yaml, subject: "response schema Order total", reason: "…" }
  2 breaking, 0 risky, 1 safe (--show-safe to list)

✖ 2 breaking changes fail this check
[exit code 2]
```

The same as a changelog:

```console
$ npx apiward diff old/openapi.yaml new/openapi.yaml --format markdown
# new/openapi.yaml

2 breaking · 0 risky · 1 safe

## Breaking changes (2)

### `GET /orders`

- Required query parameter "region" was added to GET /orders

### `schema Order`

- Response property "total" of schema "Order" was removed

## Safe changes (1)

### `schema Order`

- Response property "amount" of schema "Order" was added
[exit code 2]
```

In a project, `npx apiward diff --base origin/main` compares with the main branch. What is intended gets a [waiver](../../docs/breaking-changes.md).
