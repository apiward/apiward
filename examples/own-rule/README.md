# A rule of your own, with a test

`.apiward.yaml` has a [rule](../../docs/rules.md): every GET needs a summary. Its test names a file in which it must find nothing, and one with the place that it must report:

```console
$ npx apiward rules test
✔ shop/get-has-summary  pass fixtures/good.yaml
✔ shop/get-has-summary  fail fixtures/bad.yaml

✔ All rule tests passed
```

What it finds in the API:

```console
$ npx apiward check
openapi.yaml
  openapi.yaml:10:7  error  Every GET needs a summary  shop/get-has-summary

✖ 1 error in 1 API
[exit code 1]
```
