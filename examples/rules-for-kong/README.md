# Rules for APIs behind Kong

`apiward:kong` finds what Kong refuses, and what it ignores without a message. Plugins in a decK file count too: `.apiward.yaml` names that file in `kong`.

```console
$ npx apiward check
gateway.yaml
  gateway.yaml:8:10  warn   Kong spreads the requests over all 2 servers, with the path and protocol of the first; keep one, unless they are copies  kong/servers-balanced
    Kong makes a load balancer of all the servers in a list. If one of them is for testing, it gets a part of the real requests.
    How to fix: Keep only the server that this Kong should send requests to. Several are fine if each of them is a copy of the same backend.
  gateway.yaml:9:14  error  `x-kong-tags` must be a list, such as [orders]; decK doesn't read this as one  kong/tags
    The tags say which parts of Kong belong to this API: `deck gateway sync --select-tag` goes by them. decK skips a single text without a message, and Kong refuses a tag with a comma or a slash.
    How to fix: Write a list of texts, such as `x-kong-tags: [orders]`.
  gateway.yaml:10:1  warn   Kong doesn't know `x-kong-rate-limiting` and ignores it; did you mean `x-kong-plugin-rate-limiting`?  kong/extension-ignored
    Kong ignores an extension with a misspelled name, or in a place where it doesn't look, without a message: the rate limit or login that it should add is just missing.
    How to fix: Correct the name, or move it to the document itself, a path or an operation.
  gateway.yaml:13:3  warn   No Kong plugin checks "apiKey", so Kong lets everyone use 2 operations  kong/security-enforced
    Kong ignores `security`. An operation that asks for an API key in the description is open to everyone in Kong, unless a plugin checks it.
    How to fix: Add the plugin that checks it, such as `x-kong-plugin-key-auth` or `x-kong-plugin-openid-connect`, or name the decK file that has it under `kong` in the config. If the backend checks it itself, turn the rule off or waive it.
  gateway.yaml:20:9  error  `x-kong-plugin-proxy-cache` has no field "strategy", and Kong refuses it; a plugin's own settings go inside `config`  kong/settings
    Kong refuses the whole configuration when a plugin, or the defaults of a service, route or upstream, has a field that it doesn't know.
    How to fix: Correct the field. A plugin's own settings go inside `config`. What is in `config` is checked by `deck gateway validate`, which asks your Kong.
  gateway.yaml:26:7  error  Kong has no plugin "request-size-limitng"; did you mean "request-size-limiting"?  kong/plugin-name
    Kong refuses the whole configuration when it has no plugin with this name.
    How to fix: Correct the name. If it is a plugin of your own, turn the rule off or waive it.
  gateway.yaml:34:20  error  GET /orders and GET /orders/{order-id} get the same route name in Kong ("…_listorders"), which refuses that. decK makes it from the `operationId`  kong/route-names-unique
    decK names a route after the `operationId`, or else the path, with small letters and hyphens only. Kong refuses two routes with the same name, also when they differ in the description: `getOrders` and `getorders`, `/a-b` and `/a/b`.
    How to fix: Give one of them another `operationId`, or an `x-kong-name`.
  gateway.yaml:36:44  warn   Kong removes the whole path with `strip_path`, so every request arrives at the base path of the server  kong/strip-path
    decK's routes have the whole path, so with `strip_path` Kong removes all of it: every request arrives at the base path of the server.
    How to fix: Remove `strip_path`. If the backend has another base path, put that in the URL of `servers`.

kong/plugins.yaml
  kong/plugins.yaml:10:14  error  This API has no service "order" in Kong; did you mean "orders"? decK makes that name from `info.title`  kong/plugin-scope
    decK refuses a plugin for a service or route that it doesn't find. It makes their names from the description, with small letters and hyphens.
    How to fix: Use the name that decK makes: `deck file openapi2kong` shows it. Put the plugins of other APIs into a file of their own.

✖ 5 errors, 4 warnings in 1 API
[exit code 1]
```

[More about gateways](../../docs/gateways.md).
