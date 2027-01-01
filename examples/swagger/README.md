# Check a Swagger 2.0 description

Swagger 2.0 has rules of its own, for example for forms and files:

```console
$ npx apiward check parcels-2.0.yaml --no-recommended
parcels-2.0.yaml
  parcels-2.0.yaml:14:11  error  securityDefinitions.token.flow: must be one of: "implicit", "password", "application", "accessCode"  swagger2/schema-valid
    The document must match the official OpenAPI schema; misspelled or misplaced fields are silently ignored by most tools, so parts of the contract disappear.
    How to fix: Correct or remove the field, or move it to where the specification allows it. The link shows which fields this object has. `oneOf`, `anyOf` and `nullable` came with OpenAPI 3. Your own fields start with `x-`.
  parcels-2.0.yaml:27:11  error  paths["/parcels"].get.parameters[0]: an array needs "items" that says what is in it  swagger2/schema-valid
  parcels-2.0.yaml:39:9  error  "4XX" is not a valid response code (use 100–599 or default)  swagger2/response-codes-valid
    Response keys must be HTTP status codes (100–599) or default; anything else is ignored by tools, so those responses silently disappear.
    How to fix: Use a status code in quotes such as "200", or `default`. Swagger 2.0 has no ranges such as "4XX": list the codes, or use `default`.
  parcels-2.0.yaml:45:11  error  Body parameter "parcel" can't be used together with form parameters such as "label"  swagger2/body-parameter-unique
    A request has one body, so it is described by one body parameter or by form parameters. With more, tools keep one of them and drop the rest.
    How to fix: Keep one `in: body` parameter, and put everything that is sent into its `schema`. For a form, use only `in: formData` parameters.
  parcels-2.0.yaml:51:11  error  File parameter "label" needs "consumes" with "multipart/form-data"  swagger2/file-parameter-consumes
    A file can only be sent in a form. Without the right `in` and `consumes`, clients send it in a way that the server doesn't expect, or not at all.
    How to fix: Add `consumes: [multipart/form-data]` to the operation.
  parcels-2.0.yaml:61:5  error  GET /parcels/{parcelId} uses {parcelId} but declares no "in: path" parameter named "parcelId"  swagger2/path-params-declared
    Every {variable} in a path must be declared as a required path parameter, and every path parameter must appear in the path; otherwise generated clients and servers can't bind the URL.
    How to fix: Declare each {variable} of the path under `parameters` with the same name, `in: path` and `required: true`. Remove path parameters that the path doesn't use, or correct the name.
  parcels-2.0.yaml:72:23  warn   Example "application/json" doesn't match its schema at weight: must be number (got string)  swagger2/examples-valid
    Examples are what people copy into requests and mocks; an example that doesn't match its schema teaches consumers the wrong contract.
    How to fix: Change the example so that it matches the schema. If the example is what the API really sends, correct the schema.
  parcels-2.0.yaml:76:20  error  Discriminator property "kind" must be listed in "required"  swagger2/discriminator-property-required
    If the discriminating property can be missing from the payload, the spec leaves behavior undefined and clients deserialize it differently.
    How to fix: Add the property to `properties` and to `required` in the schema that has the `discriminator`.
  parcels-2.0.yaml:86:9  error  definitions.Parcel.properties.note.nullable: property "nullable" is not allowed  swagger2/schema-valid

✖ 8 errors, 1 warning in 1 API
[exit code 1]
```

Once it is valid, [`apiward upgrade`](../upgrade/README.md) makes OpenAPI 3 of it.
