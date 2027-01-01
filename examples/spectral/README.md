# Bring a Spectral ruleset

[Converting it](../../docs/from-spectral.md#convert-it) writes the rules in Apiward's own form, and an `.apiward.yaml`:

```console
$ npx apiward import spectral .spectral.yaml --namespace shop
Wrote spectral-rules/apiward-pack.yaml
  ✔ 1 rule converted
Wrote .apiward.yaml with 1 API
Next: apiward check
```

After that, the rules run like all others:

```console
$ npx apiward check
openapi.yaml
  openapi.yaml:6:7  error  Every GET needs a summary  shop/get-has-summary

✖ 1 error in 1 API
[exit code 1]
```

Apiward can also [use the ruleset as it is](../../docs/from-spectral.md#use-it-as-it-is).
