/** Small descriptions that are made to take long: one part is very large, and thousands of paths share it. For every feature (`hostile.test.ts`). */
type Json = Record<string, unknown>;

const times = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));
const map = (n: number, make: (i: number) => unknown, name = "n"): Json => Object.fromEntries(times(n, (i) => [`${name}${i}`, make(i)]));
const text = { type: "string" };
const OK = { 200: { description: "OK" } };
const json = (schema: unknown) => ({ "application/json": { schema } });
const answer = (content: unknown, more: Json = {}) => ({ 200: { description: "OK", content, ...more } });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const param = (i: number, more: Json = {}) => ({ name: `q${i}`, in: "query", schema: text, ...more });

/** An operation or a whole path item that all paths share, and what it refers to. */
const sharing = (paths: number, item: Json, schemas: Json = {}): Json => ({
  openapi: "3.2.0",
  info: { title: "A", version: "1" },
  paths: map(paths, () => ({ $ref: "#/components/pathItems/X" }), "/p"),
  components: { pathItems: { X: item }, schemas },
});
const post = (operation: Json) => ({ post: { responses: OK, ...operation } });

/** `n` schemas inside each other, without a name. */
const nested = (n: number, last: Json): Json => times(n, (i) => i).reduce<Json>((inner) => ({ anyOf: [inner, { type: "boolean" }] }), last);

/** `many` of each thing and as many paths, and texts of `long` characters. */
export const hostile = (MANY = 5000, LONG = 1_000_000): Readonly<Record<string, () => Json>> => ({
  "a path item with many operations": () => sharing(MANY, { additionalOperations: map(MANY, () => ({ responses: OK }), "M") }),
  "a long method": () => sharing(MANY, { additionalOperations: { ["M".repeat(LONG)]: { responses: OK } } }),
  "many parameters of the path": () => sharing(MANY, { parameters: times(MANY, (i) => param(i)), ...post({}) }),
  "many parameters of the operation": () => sharing(MANY, post({ parameters: times(MANY, (i) => param(i)) })),
  "many tags": () => sharing(MANY, post({ tags: times(MANY, (i) => `t${i}`) })),
  // Repeated characters that a pattern can begin at again and again
  "long paths, names and media types": () => {
    const api = sharing(1, post({ requestBody: { content: { [`multipart/${" ".repeat(LONG)};\n`]: { schema: { type: "object" }, encoding: { a: {} } } } } }), { [`a${"_".repeat(LONG)}x y`]: text });
    return { ...api, paths: { ...(api["paths"] as Json), [`/${"{".repeat(LONG)}`]: { get: { responses: OK } }, [`${"/".repeat(LONG)}x`]: { get: { responses: OK } } } };
  },
  "a long summary": () => sharing(MANY, post({ summary: `${" ".repeat(LONG)}a`, operationId: "a".repeat(LONG) })),
  "a long description": () => sharing(MANY, post({ description: "[a](b) `c` <d> ".repeat(LONG / 15) })),
  "a large extension": () => sharing(MANY, post({ "x-owner": map(MANY, () => "a") })),
  "many media types": () => sharing(MANY, post({ requestBody: { content: map(MANY, () => ({ schema: { properties: { code: text } } }), "application/v.") }, responses: answer(map(MANY, () => ({ schema: text }), "text/v.")) })),
  "many answers": () => sharing(MANY, post({ responses: Object.fromEntries(times(400, (i) => [String(200 + i), { description: "x", content: json(ref("S")) }])) }), { S: { properties: map(MANY, () => text) } }),
  "many statuses": () => sharing(MANY, post({ responses: map(MANY, () => ({ description: "x" })) })),
  "many headers": () => sharing(MANY, post({ responses: answer(json(text), { headers: map(MANY, () => ({ schema: text }), "X-") }) })),
  "callbacks in callbacks": () => sharing(MANY, times(200, (i) => i).reduce<Json>((inner) => post({ callbacks: { c: { "{$request.body#/url}": inner } } }), post({}))),
  "many webhooks with one path item, which has many callbacks": () => ({ ...sharing(MANY, post({ callbacks: map(MANY, () => ({ "{$request.body#/url}": { $ref: "#/components/pathItems/X" } })) })), webhooks: map(MANY, () => ({ $ref: "#/components/pathItems/X" })) }),
  "many links and callbacks": () => sharing(MANY, post({ responses: { 200: { description: "x", links: map(MANY, () => ({ operationId: "b" })) } }, callbacks: map(MANY, () => ({ "{$request.body#/url}": post({}) })) })),
  "many requirements of security": () => sharing(MANY, post({ security: times(MANY, (i) => ({ [`s${i}`]: [] })) })),
  "many servers": () => sharing(MANY, post({ servers: times(MANY, (i) => ({ url: `https://a${i}.example.com/{v}`, variables: { v: { default: "1" } } })) })),
  "many properties": () => sharing(MANY, post({ requestBody: { content: json(ref("S")) }, responses: answer(json(ref("S"))) }), { S: { type: "object", required: times(MANY, (i) => `n${i}`), properties: map(MANY, () => text) } }),
  "many values": () => sharing(MANY, post({ parameters: [param(0, { schema: { enum: times(MANY, (i) => `v${i}`) } })], requestBody: { content: json({ enum: times(MANY, (i) => i) }) } })),
  "variants inside each other, with many references at the end": () => sharing(MANY, post({ requestBody: { content: json(nested(200, { ...text, "x-a": times(MANY * 4, (i) => ref(`n${i}`)) })) } })),
  "many media types with the same many variants": () => sharing(MANY, post({ responses: answer(map(MANY, () => ({ schema: ref("S") }), "text/v.")) }), { S: { oneOf: times(MANY, (i) => ({ title: `t${i}`, type: "string" })) } }),
  "many requirements in many parts": () => sharing(MANY, post({ responses: answer(map(1000, () => ({ schema: ref("S") }), "text/v.")) }), { S: { properties: map(290, () => ref("W")) }, W: { allOf: [{ required: times(300, (i) => `n${i}`) }, ...times(198, () => ({ properties: {} }))] } }),
  "many $dynamicRefs in a shared body": () => sharing(MANY, post({ requestBody: { content: json({ properties: map(MANY, () => ({ $dynamicRef: "#t" })) }) } }), { A: { $dynamicAnchor: "t" }, B: { $dynamicAnchor: "t" } }),
  "many media types with a $dynamicRef to many schemas": () => sharing(MANY, post({ requestBody: { content: map(MANY, () => ({ schema: { $dynamicRef: "#t" } }), "application/v.") }, responses: answer(map(MANY, () => ({ schema: { $dynamicRef: "#t" } }), "text/v.")) }), map(MANY, () => ({ $dynamicAnchor: "t", type: "object", properties: { a: { $dynamicRef: "#t" } } }))),
  "schemas that all lead to each other": () => sharing(MANY, post({ requestBody: { content: json(ref("n0")) }, responses: answer(json(ref("n0"))) }), map(300, (i) => ({ allOf: [ref(`n${(i + 1) % 300}`), ref(`n${(i * 7) % 300}`)], oneOf: [ref(`n${(i * 13) % 300}`), { enum: [null] }], properties: { a: ref(`n${(i * 3) % 300}`) } }))),
});
