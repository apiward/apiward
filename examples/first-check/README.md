# Check a description

This small pet store breaks the OpenAPI specification in a few places. Nothing has to be set up to find them:

```console
$ npx apiward check petstore-3.0.yaml --no-recommended
petstore-3.0.yaml
  petstore-3.0.yaml:9:20  error  operationId "listPets" is also used by GET /pets/{petId}  oas3.0/operation-id-unique
    operationId must be unique across the API: code generators turn it into method names, and duplicates make them collide or silently overwrite each other.
    How to fix: Rename one of them, so that each says what its own operation does, such as `listPets` and `getPet`. Keep the one that clients already use.
  petstore-3.0.yaml:16:22  warn   Default doesn't match its schema: must be <= 100 (got 500)  oas3.0/default-valid
    Clients, agents and documentation copy the default into requests. One that its own schema doesn't allow is refused, or means something else than it says.
    How to fix: Change the default to a value that the schema allows, with quotes if it is text such as "true" or "10". If the server really uses this value, correct the schema.
  petstore-3.0.yaml:27:5  error  GET /pets/{petId} uses {petId} but declares no "in: path" parameter named "petId"  oas3.0/path-params-declared
    Every {variable} in a path must be declared as a required path parameter, and every path parameter must appear in the path; otherwise generated clients and servers can't bind the URL.
    How to fix: Declare each {variable} of the path under `parameters` with the same name, `in: path` and `required: true`. Remove path parameters that the path doesn't use, or correct the name.
  petstore-3.0.yaml:29:20  error  operationId "listPets" is also used by GET /pets  oas3.0/operation-id-unique
  petstore-3.0.yaml:36:23  error  Cannot resolve $ref "#/components/schemas/Pets": "#/components/schemas/Pets" does not exist in this document  oas3.0/ref-resolvable
    A $ref that points nowhere leaves part of the contract undefined; tools either fail or silently drop that part.
    How to fix: Correct the reference if it is misspelled. Otherwise add what it points to, for example under `components/schemas`, or add the missing file.

✖ 4 errors, 1 warning in 1 API
[exit code 1]
```

Without `--no-recommended`, Apiward also says what makes an API hard to use, such as missing descriptions and errors that aren't documented. [All rules](../../docs/reference.md).
