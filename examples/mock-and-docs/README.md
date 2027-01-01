# An API to try the mock and the docs with

A coffee shop with everything that a good description has: titles, examples, errors and a webhook. So the mock has real answers, and the docs have something to show.

```console
$ npx apiward check coffee-3.1.yaml
✔ No problems in 1 API
```

Start the [mock](../../docs/mock.md). It answers as the description says until you stop it with Ctrl-C:

```bash
npx apiward mock coffee-3.1.yaml
```

Ask it for something, from another terminal. The second request breaks the contract, and gets the error that the contract has for that:

```bash
curl http://127.0.0.1:4010/v1/drinks/flat-white
curl 'http://127.0.0.1:4010/v1/drinks?limit=500'
```

With `--docs`, the mock also shows the API [in a browser](../../docs/mock.md#see-it-in-a-browser).
