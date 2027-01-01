# A description without problems

Train tickets: OAuth, errors that programs can read, uploads, and an example for each schema. It is something to copy from.

```console
$ npx apiward check trains-3.0.yaml
✔ No problems in 1 API
```

Who can call what, from the security of each operation:

```console
$ npx apiward access trains-3.0.yaml
trains-3.0.yaml: 7 operations

  apiKey (API key in header "X-Api-Key")
    GET /stations
    GET /journeys

  passenger (OAuth 2): bookings:read
    GET /bookings
    GET /bookings/{bookingId}
    GET /bookings/{bookingId}/ticket

  passenger (OAuth 2): bookings:write
    POST /bookings
    POST /bookings/{bookingId}/refund
```
