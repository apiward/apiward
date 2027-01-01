/** Ways to write the same property into a schema, and places that can have a schema. For every feature (`spellings.test.ts`). */
type Json = Record<string, unknown>;

/** What a description needs, and a value that fits if `inner` does. */
export interface Spelling {
  readonly schema: Json;
  readonly value: (inner: Json) => unknown;
  readonly schemas?: Json;
  readonly files?: Readonly<Record<string, Json>>;
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const same = (inner: Json) => inner;

/** `T` is an object that has the property. */
export const spellings = (T: Json): Readonly<Record<string, Spelling>> => ({
  "directly": { schema: T, value: same },
  "a $ref": { schema: ref("T"), value: same, schemas: { T } },
  "a $ref to a $ref": { schema: ref("A"), value: same, schemas: { A: ref("T"), T } },
  "a $ref with more next to it": { schema: { ...ref("T"), properties: { other: { type: "string" } } }, value: same, schemas: { T } },
  "a $ref to another file": { schema: { $ref: "other.json#/T" }, value: same, files: { "other.json": { T } } },
  "a $ref to $defs": { schema: ref("A/$defs/T"), value: same, schemas: { A: { $defs: { T } } } },
  "a $ref to an $anchor": { schema: { $ref: "#t" }, value: same, schemas: { A: { $anchor: "t", ...T } } },
  "a $ref to an $id": { schema: { $ref: "https://example.com/t" }, value: same, schemas: { A: { $id: "https://example.com/t", ...T } } },
  "a $dynamicRef": { schema: { $dynamicRef: "#t" }, value: same, schemas: { A: { $dynamicAnchor: "t", ...T } } },
  "allOf": { schema: { allOf: [{ properties: { other: { type: "string" } } }, T] }, value: same },
  "allOf with a $ref in allOf": { schema: { allOf: [{ allOf: [ref("T")] }] }, value: same, schemas: { T } },
  "one variant of oneOf": { schema: { oneOf: [T, { type: "integer" }] }, value: same },
  "one variant of anyOf": { schema: { anyOf: [T, { type: "null" }] }, value: same },
  "then": { schema: { type: "object", if: { type: "object" }, then: T }, value: same },
  "dependentSchemas": { schema: { type: "object", required: ["other"], properties: { other: { type: "string" } }, dependentSchemas: { other: T } }, value: (inner) => ({ other: "a", ...inner }) },
  "an object in an object": { schema: { type: "object", required: ["in"], properties: { in: T } }, value: (inner) => ({ in: inner }) },
  "items": { schema: { type: "array", minItems: 1, items: T }, value: (inner) => [inner] },
  "prefixItems": { schema: { type: "array", minItems: 1, prefixItems: [T] }, value: (inner) => [inner] },
  "additionalProperties": { schema: { type: "object", additionalProperties: T }, value: (inner) => ({ any: inner }) },
  "patternProperties": { schema: { type: "object", patternProperties: { "^a": T } }, value: (inner) => ({ any: inner }) },
});

export interface Place {
  readonly paths: Json;
  readonly components?: Json;
  /** Whether a client sends it. */
  readonly request: boolean;
  readonly type: string;
}

const OK = { 200: { description: "OK" } };
const JSON_TYPE = "application/json";
const body = (content: Json) => ({ post: { requestBody: { required: true, content }, responses: OK } });
const answer = (content: Json, status = "200") => ({ post: { responses: { [status]: { description: "OK", content } } } });
const media = (schema: Json, type = JSON_TYPE) => ({ [type]: { schema } });

export const places = (schema: Json): Readonly<Record<string, Place>> => ({
  "a body": { paths: { "/p": body(media(schema)) }, request: true, type: JSON_TYPE },
  "an answer": { paths: { "/p": answer(media(schema)) }, request: false, type: JSON_TYPE },
  "a body behind a $ref": { paths: { "/p": { post: { requestBody: { $ref: "#/components/requestBodies/B" }, responses: OK } } }, components: { requestBodies: { B: { required: true, content: media(schema) } } }, request: true, type: JSON_TYPE },
  "an answer behind a $ref": { paths: { "/p": { post: { responses: { 200: { $ref: "#/components/responses/R" } } } } }, components: { responses: { R: { description: "OK", content: media(schema) } } }, request: false, type: JSON_TYPE },
  "an answer for 2XX": { paths: { "/p": answer(media(schema), "2XX") }, request: false, type: JSON_TYPE },
  "the default answer": { paths: { "/p": answer(media(schema), "default") }, request: false, type: JSON_TYPE },
  "a JSON media type of its own": { paths: { "/p": answer(media(schema, "application/vnd.a+json")) }, request: false, type: "application/vnd.a+json" },
  "a media type with a parameter": { paths: { "/p": answer(media(schema, "application/json; charset=utf-8")) }, request: false, type: "application/json; charset=utf-8" },
  "any media type": { paths: { "/p": answer(media(schema, "*/*")) }, request: false, type: JSON_TYPE },
  "a media type behind a $ref": { paths: { "/p": answer({ [JSON_TYPE]: { $ref: "#/components/mediaTypes/M" } }) }, components: { mediaTypes: { M: { schema } } }, request: false, type: JSON_TYPE },
  "a path item behind a $ref": { paths: { "/p": { $ref: "#/components/pathItems/P" } }, components: { pathItems: { P: answer(media(schema)) } }, request: false, type: JSON_TYPE },
  "itemSchema": { paths: { "/p": answer({ "application/jsonl": { itemSchema: schema } }) }, request: false, type: "application/jsonl" },
});

const nowhere = { $ref: "#/components/x/Nope" };
const both = (make: (x: Json) => Json, whole: Json) => ({ lost: { "/p": make(nowhere) }, whole: { "/p": make(whole) } });
const query = { name: "a", in: "query", schema: { type: "string" } };
const T = { type: "object", properties: { a: { type: "string" } } };
const withSchema = (schema: Json) => body(media(schema));
const withHeader = (header: Json) => ({ post: { responses: { 200: { description: "OK", headers: { "X-A": header } } } } });

/** Paths with a reference that leads nowhere, and the same with what it should lead to. */
export const lostPlaces: Readonly<Record<string, { readonly lost: Json; readonly whole: Json }>> = {
  "a path": both((x) => x, { post: { responses: OK } }),
  "a path with an operation next to it": { lost: { "/p": { ...nowhere, post: { responses: OK } } }, whole: { "/p": { post: { responses: OK }, get: { responses: OK } } } },
  "a parameter": both((x) => ({ post: { parameters: [x], responses: OK } }), query),
  "a parameter of the path": both((x) => ({ parameters: [x], post: { responses: OK } }), query),
  "the schema of a parameter": both((schema) => ({ post: { parameters: [{ ...query, schema }], responses: OK } }), { type: "string" }),
  "a body": both((requestBody) => ({ post: { requestBody, responses: OK } }), { content: media(T) }),
  "a media type": both((x) => body({ [JSON_TYPE]: x }), { schema: T }),
  "the schema of a body": both(withSchema, T),
  "a property": both((x) => withSchema({ type: "object", properties: { a: x } }), { type: "string" }),
  "a $dynamicRef": both((x) => withSchema("$ref" in x ? { $dynamicRef: x["$ref"] } : x), T),
  "the media type of a parameter": both((x) => ({ post: { parameters: [{ name: "a", in: "query", content: { [JSON_TYPE]: x } }], responses: OK } }), { schema: T }),
  "a member of allOf": both((x) => withSchema({ allOf: [x, { type: "object" }] }), T),
  "an answer": both((x) => ({ post: { responses: { 200: x } } }), { description: "OK", content: media(T) }),
  "the schema of an answer": both((x) => answer(media(x)), T),
  "a header": both(withHeader, { schema: { type: "string" } }),
  "the schema of a header": both((schema) => withHeader({ schema }), { type: "string" }),
  "a link": both((l) => ({ post: { responses: { 200: { description: "OK", links: { l } } } } }), { operationId: "b" }),
  "a callback": both((c) => ({ post: { callbacks: { c }, responses: OK } }), { "{$request.body#/u}": { post: { responses: OK } } }),
  "an example": both((e) => answer({ [JSON_TYPE]: { schema: T, examples: { e } } }), { value: { a: "b" } }),
};
