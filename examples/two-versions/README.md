# Compare two versions that are both in use

Version 2 of a coffee shop's API next to version 1. Before clients move, they want to know what is different:

```console
$ npx apiward diff coffee-shop/v1/openapi.yaml coffee-shop/v2/openapi.yaml
coffee-shop/v2/openapi.yaml  3.1.0 → 3.1.0
  ✖ breaking Schema "Money" (in responses) no longer has a minimum of 0  constraint-loosened  coffee-shop/v2/openapi.yaml:129:5
      instead:   Keep responses within the old limits, or put the larger values in a new property.
      to accept: - { change: constraint-loosened, api: coffee-shop/v2/openapi.yaml, subject: "response schema Money", reason: "…" }
  ✖ breaking Schema "Money" (in responses) changed type from number to object  type-changed  coffee-shop/v2/openapi.yaml:129:5
      instead:   Keep the old type. Add a property or parameter with a new name for the new type, and mark the old one `deprecated: true`.
      to accept: - { change: type-changed, api: coffee-shop/v2/openapi.yaml, subject: "response schema Money", reason: "…" }
  ⚠ risky    Server https://api.coffee.example.com/v1 was removed  server-removed  coffee-shop/v2/openapi.yaml:1:1
  ⚠ risky    GET /menu was removed (it was deprecated)  deprecated-operation-removed  coffee-shop/v1/openapi.yaml:28:5
  ⚠ risky    Response property "status" of schema "Order" now allows the value "cancelled" (used by GET /orders/{orderId}, POST /orders)  enum-value-added  coffee-shop/v2/openapi.yaml:157:9
  2 breaking, 3 risky, 2 safe (--show-safe to list)

✖ 2 breaking changes fail this check
[exit code 2]
```

In a project, [`supersedes`](../../docs/breaking-changes.md) says which API follows which.
