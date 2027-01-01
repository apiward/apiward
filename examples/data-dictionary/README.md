# One data dictionary for several APIs

Two teams have an API each, and both know the customer. The [data dictionary](../../docs/dictionary.md#register-the-names) in `dictionary.yaml` says once what `customerID` means and which type it has. `.apiward.yaml` names both APIs and the dictionary, and that is all it takes: every API in the project uses the same one.

What the APIs write in different ways:

```console
$ npx apiward dictionary
✖ customerID: another type in another API
    integer: support
      apis/support.yaml#/components/schemas/Ticket/properties/customerID
    string (uuid): orders
      apis/orders.yaml#/components/schemas/Order/properties/customerID

2 APIs share 1 name: 1 difference
[exit code 1]
```

What isn't as the dictionary says. `custId` is another name for the same, `customerIDName` adds to a registered name, and a pattern doesn't allow `subjectStr`:

```console
$ npx apiward check
apis/support.yaml
  apis/support.yaml:17:9  error  customerID is integer here, and string (uuid) in the data dictionary  apiward/dictionary
    When each API has its own name or type for the same thing, everybody who uses several of them has to translate, and mixes them up.
    How to fix: Use the name and the type of the data dictionary. If this is something new, register it there with its meaning, so that other APIs can use it too.
  apis/support.yaml:18:9  error  custId is called customerID in the data dictionary  apiward/dictionary
  apis/support.yaml:19:9  error  customerIDName adds to customerID, which is in the data dictionary; use that, or register the longer name  apiward/dictionary
  apis/support.yaml:20:9  error  subjectStr: Leave the technical type out of the name  apiward/dictionary
  apis/support.yaml:21:9  error  priority isn't in the data dictionary  apiward/dictionary

✖ 5 errors in 2 APIs
[exit code 1]
```

What to write instead, before the check has to say it:

```console
$ npx apiward dictionary show custId
customerID  string (uuid)
    The customer in the CRM. Never changes
    instead of custId

✖ custId is called customerID in the data dictionary

1 name found in dictionary.yaml
```

`isPaid` isn't registered either, but the pattern `^is[A-Z]` allows it.
