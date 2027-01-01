# How much an AI agent has to read

If the operations of an API are an agent's tools, it reads their names, texts and parameters with each request:

```console
$ npx apiward tools openapi.yaml
openapi.yaml: 2 operations, 356 characters
  195  55%  GET /orders  listOrders
  161  45%  DELETE /orders/{id}  cancelOrder

This is the JSON of each operation's name, texts and input schema. If all of them are tools,
an agent reads it with each request. How many tokens that is depends on the model.
```

With [a limit](../../docs/agents.md#a-limit-for-ci), a pipeline fails when the API gets too large:

```console
$ npx apiward tools openapi.yaml --max-characters 300
openapi.yaml: 2 operations, 356 characters
  ✖ larger than the limit of 300 characters, by 56
  195  55%  GET /orders  listOrders
  161  45%  DELETE /orders/{id}  cancelOrder

This is the JSON of each operation's name, texts and input schema. If all of them are tools,
an agent reads it with each request. How many tokens that is depends on the model.
[exit code 1]
```
