# Find a breaking change

The new version of a bookshop's API drops an operation, and changes what it takes and gives in others. Each change looks small, and some of them break the clients that are there.

```console
$ npx apiward diff old/bookshop-1.4.yaml new/bookshop-1.5.yaml
new/bookshop-1.5.yaml  3.1.0 → 3.1.0
  ✖ breaking The maximum of the query parameter "limit" of GET /books was lowered from 100 to 50  constraint-tightened  new/bookshop-1.5.yaml:30:11
      instead:   Keep accepting what was valid, and adjust it on the server, for example by using the highest value allowed.
      to accept: - { change: constraint-tightened, api: new/bookshop-1.5.yaml, subject: "GET /books query limit", reason: "…" }
  ✖ breaking GET /books/{id}/reviews was removed  operation-removed  old/bookshop-1.4.yaml:41:5
      instead:   Keep it, mark it `deprecated: true` and say what replaces it. Remove it when nobody calls it any more, or in a new major version.
      to accept: - { change: operation-removed, api: new/bookshop-1.5.yaml, subject: "GET /books/{}/reviews", reason: "…" }
  ✖ breaking Request property "quantity" of POST /orders became required  property-became-required  new/bookshop-1.5.yaml:72:9
      instead:   Keep it optional, and document the value used without it as its `default`.
      to accept: - { change: property-became-required, api: new/bookshop-1.5.yaml, subject: "POST /orders request application/json quantity", reason: "…" }
  ✖ breaking Response property "price" of schema "Book" changed type from number to string  type-changed  new/bookshop-1.5.yaml:63:9
      instead:   Keep the old type. Add a property or parameter with a new name for the new type, and mark the old one `deprecated: true`.
      to accept: - { change: type-changed, api: new/bookshop-1.5.yaml, subject: "response schema Book price", reason: "…" }
  ⚠ risky    Response property "format" of schema "Book" now allows the value "ebook"  enum-value-added  new/bookshop-1.5.yaml:64:9
  4 breaking, 1 risky, 1 safe (--show-safe to list)

✖ 4 breaking changes fail this check
[exit code 2]
```

The same as a changelog:

```console
$ npx apiward diff old/bookshop-1.4.yaml new/bookshop-1.5.yaml --format markdown
# new/bookshop-1.5.yaml

4 breaking · 1 risky · 1 safe

## Breaking changes (4)

### `GET /books`

- The maximum of the query parameter "limit" of GET /books was lowered from 100 to 50

### `GET /books/{id}/reviews`

- GET /books/{id}/reviews was removed

### `POST /orders`

- Request property "quantity" of POST /orders became required

### `schema Book`

- Response property "price" of schema "Book" changed type from number to string

## Changes that may affect clients (1)

### `schema Book`

- Response property "format" of schema "Book" now allows the value "ebook"

## Safe changes (1)

### `POST /orders`

- Request property "giftNote" of POST /orders was added
[exit code 2]
```

In a project, `npx apiward diff --base origin/main` compares with the main branch. What is intended gets a [waiver](../../docs/breaking-changes.md).
