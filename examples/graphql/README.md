# Check a GraphQL schema

`files` in `.apiward.yaml` names the files of the schema. There are rules for what the specification requires, for good descriptions, and for schemas that AI agents use:

```console
$ npx apiward check
schema.graphql
  schema.graphql:3:3  warn   Query.order has no description  apiward/operation-description
    Without a description, readers of the schema and generated clients only see a name; they have to guess what the operation does.
    How to fix: Add a description above the field that says in a few words what it does, such as """The orders of a customer, the newest first""".
  schema.graphql:4:3  warn   Query.orders has no description  apiward/operation-description
  schema.graphql:4:23  error  Default value of argument Query.orders(first): "ten" isn't an Int: expected a whole number  graphql/default-values-valid
    A default value must be valid for its type (the spec's input coercion rules); otherwise every request that relies on the default fails, or servers disagree on what it means.
    How to fix: Change the default to a value of the argument's type, or correct the type.
  schema.graphql:7:6  info   type Mutation isn't fully described: there is no description of createOrder(input)  agents/type-described
    Agents learn a schema by introspection: names and descriptions are all they have to choose a field and to fill in an argument.
    How to fix: Add descriptions in """ above the type, its fields and their arguments. Say what the name doesn't: units, formats, limits, and when the value is null.
  schema.graphql:8:3  warn   Mutation.createOrder has no description  apiward/operation-description
  schema.graphql:11:6  info   type Order isn't fully described: it has no description, and neither have total_cents, shipping_fee, status, note, customer  agents/type-described
  schema.graphql:14:3  info   Nothing says which currency Order.shipping_fee is in  agents/money-has-currency
    Without a currency, an agent has to guess whether 1000 means dollars, cents or yen, and it guesses about somebody's money.
    How to fix: Add a field `currency` next to the amount, with a code of ISO 4217 such as `EUR`. If it is always the same one, name it in the description, such as "In euro cents".
  schema.graphql:14:3  info   Order.shipping_fee is money as a floating point number, which can't hold every amount exactly  agents/money-is-exact
    `Float` is a binary floating point number, which can't hold 0.1 exactly, so sums are off by a cent sooner or later.
    How to fix: In a new schema, use an `Int` in the smallest unit, such as cents, or a scalar such as `Decimal` that is sent as text. Another type breaks the clients of an existing one, so turn this rule off there.
  schema.graphql:16:9  error  Unknown type "Strng" (used by Order.note)  graphql/known-types
    A type that is referenced but never defined makes the schema impossible to build.
    How to fix: Correct the name if it is misspelled. Otherwise define the type, or load the file that defines it.
  schema.graphql:17:13  error  Unknown type "Customer" (used by Order.customer)  graphql/known-types
  schema.graphql:18:3  error  Field "Order.status" is defined more than once  graphql/unique-names
    Every type, field, argument, enum value and directive needs a unique name; with duplicates, tools silently keep one and drop the other.
    How to fix: Rename or remove one of them. To add fields to a type from another file, use `extend type`.
  schema.graphql:21:6  info   enum OrderStatus isn't fully described: it has no description  agents/type-described
  schema.graphql:26:7  info   input CreateOrderInput isn't fully described: it has no description, and neither has items  agents/type-described
  schema.graphql:27:10  error  Unknown type "LineItemInput" (used by CreateOrderInput(items))  graphql/known-types

✖ 5 errors, 3 warnings, 6 info in 1 API
[exit code 1]
```

[Breaking changes](../../docs/breaking-changes.md) and the [data dictionary](../../docs/dictionary.md#graphql) work for GraphQL as well.
