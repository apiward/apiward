# A header in every operation but the health check

Everything needs credentials and an `X-Request-Id`, except for `/health`. Two entries in `.apiward.yaml` say so:

- [`access`](../../docs/access.md#say-what-is-intended) is for credentials. In OpenAPI, the `Authorization` header is a security scheme, and a parameter with this name is ignored.
- [`require`](../../docs/require.md) is for every other header, and for parameters, answers and fields.

```console
$ npx apiward check
openapi.yaml
  openapi.yaml:14:7  error  POST /orders is "rest" in the access policy, which needs credentials, but it is public  apiward/access-policy
    An operation that asks for less than it should is open to people who shouldn't use it. In a review that is easy to miss, because it can come from the default of the whole API.
    How to fix: Give the operation the security that its class needs. If what it has is intended, change access in .apiward.yaml, so that the decision is seen in a review.
  openapi.yaml:18:5  error  POST /refunds needs the header X-Request-Id, as require.tracing says: Support can't follow a request without it  apiward/required
    What every operation should have is easily forgotten in a new one, and nobody misses it until it is needed.
    How to fix: Add it to the operation. If this operation doesn't need it, add it to except of this entry of require in .apiward.yaml, so that the decision is seen in a review.

✖ 2 errors in 1 API
[exit code 1]
```

Who can call what, as a list:

```console
$ npx apiward access
shop: 4 operations, 2 public

  public
    GET /health
    POST /orders

  token (HTTP bearer)
    GET /orders
    POST /refunds
```
