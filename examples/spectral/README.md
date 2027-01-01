# Bring a Spectral ruleset

[Converting it](../../docs/from-spectral.md#convert-it) writes the rules in Apiward's own form, and an `.apiward.yaml`:

```console
$ npx apiward import spectral .spectral.yaml --namespace shop
Wrote spectral-rules/apiward-pack.yaml
  ✔ 2 rules converted
  ✔ 30 of Spectral's built-in rules covered
  ✖ 2 not imported (also listed in the file):
      no-$ref-siblings: in OpenAPI 3.1 most siblings of $ref are allowed, and Apiward doesn't check them for 3.0
      oas3_2-no-deprecated-xml-attribute: Apiward has no rule for the XML fields that OpenAPI 3.2 deprecates
Wrote .apiward.yaml with 1 API
Next: apiward check
```

After that, the rules run like all others:

```console
$ npx apiward check
library.yaml
  library.yaml:3:3  warn   info.x-owner is missing: who looks after this API?  shop/must-have-owner
    Every API names the team that owns it
  library.yaml:25:3  error  /overdueLoans should be in kebab-case  shop/paths-kebab-case
    Paths are written in kebab-case
  library.yaml:26:5  warn   GET /overdueLoans has no operationId  apiward/operation-id
    SDK generators, mocks and docs use operationId to name methods and links; without one they invent unstable names from the path.
    How to fix: Add an `operationId` that is unique in the API, such as `listPets`. It becomes the method's name in generated clients.

✖ 1 error, 2 warnings in 1 API
[exit code 1]
```

Apiward can also [use the ruleset as it is](../../docs/from-spectral.md#use-it-as-it-is).
