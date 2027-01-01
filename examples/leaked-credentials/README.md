# Find leaked credentials

Credentials are easily left in an example, a text or a URL. `apiward:secrets` finds the known kinds, and the rule in `.apiward.yaml` one that only this company has. The value itself is never printed:

```console
$ npx apiward check
openapi.yaml
  openapi.yaml:8:56  error  This looks like a token in the query of a URL  secrets/url-credentials
    URLs end up in logs, in the history of browsers and in generated clients, and a password or token in them with it.
    How to fix: Change the password or revoke the token. Leave it out of the URL, and describe how to log in under `securitySchemes`.

schemas/delivery.yaml
  schemas/delivery.yaml:12:20  error  This looks like the token of a courier  shop/courier-token
    Whoever reads this description can use what it gives access to.
    How to fix: Revoke it where it was made, as everyone who could read this file may have it, also in the history of git. Then write a placeholder here, such as `<token>`.

✖ 2 errors in 1 API
[exit code 1]
```

[More about credentials](../../docs/secrets.md).
