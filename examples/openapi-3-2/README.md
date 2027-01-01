# What is new in OpenAPI 3.2

A cinema with the `QUERY` method, a parameter for the whole query string, tags in tags, and a `defaultMapping`. Each has a mistake that is easy to make:

```console
$ npx apiward check cinema-3.2.yaml --no-recommended
cinema-3.2.yaml
  cinema-3.2.yaml:13:13  error  Tag "seats" has the parent "film", which is not in the tags list  oas3.2/tag-parent-valid
    Docs build their menu from tag parents; a parent that doesn't exist, or a circle of parents, leaves tags without a place in it.
    How to fix: Correct the `parent` to a tag that is in the list, or add that tag. Break a circle by removing one `parent`.
  cinema-3.2.yaml:40:7  error  An "in: querystring" parameter describes the whole query string, so it can't be combined with "in: query" parameters  oas3.2/querystring-parameter-valid
    A querystring parameter describes the whole query string, so a second one, or single query parameters next to it, describe the same part of the URL twice.
    How to fix: Describe the query string in one way: either one `querystring` parameter, or a `query` parameter for each value.
  cinema-3.2.yaml:79:23  warn   Example "twoSeats", item 2, doesn't match its schema: missing required property "data"  oas3.2/examples-valid
    Examples are what people copy into requests and mocks; an example that doesn't match its schema teaches consumers the wrong contract.
    How to fix: Change the example so that it matches the schema. If the example is what the API really sends, correct the schema.
  cinema-3.2.yaml:82:7  error  LOCK /screenings/{screeningId}/seats uses {screeningId} but declares no "in: path" parameter named "screeningId"  oas3.2/path-params-declared
    Every {variable} in a path must be declared as a required path parameter, and every path parameter must appear in the path; otherwise generated clients and servers can't bind the URL.
    How to fix: Declare each {variable} of the path under `parameters` with the same name, `in: path` and `required: true`. Remove path parameters that the path doesn't use, or correct the name.
  cinema-3.2.yaml:104:9  error  Discriminator property "format" is optional, so the discriminator needs a "defaultMapping" (or list "format" in "required")  oas3.2/discriminator-default-mapping
    When the discriminating property may be missing, defaultMapping says which schema applies then; without it, clients can't tell how to read such a payload.
    How to fix: Add `defaultMapping` with the schema to use when the property is missing, or make the property required.

✖ 4 errors, 1 warning in 1 API
[exit code 1]
```

To go from an older version to 3.2, see [Go to a later OpenAPI version](../upgrade/README.md).
