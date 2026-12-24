# Architecture and safety boundaries

## Runtime shape

```text
process entrypoint (production or demo)
  -> validated RuntimeConfig
  -> SQLite repository adapter + injected clock/telemetry
  -> createApplication(ports)
       -> deterministic pipeline and policy
       -> bounded advisor boundary
       -> delivery/execution boundary
       -> merchant application service
       -> webhook processor
  -> createHttpApp(application)       [construct only]
  -> listen                           [entrypoint only]
  -> graceful close: HTTP, then SQLite

demo/development entrypoint -> reset safe demo DB -> seedDemoFixtures -> listen
production entrypoint       -> empty/existing DB, never seed             -> listen
```

`src/ports.ts` defines a repository, clock, advisor, delivery/execution, and telemetry boundary. These exist because application behavior depends on them; presentation-only helpers remain concrete. `Store` is the local SQLite adapter. Tests use the same adapter with an in-memory SQLite database (`new Store(':memory:')`), so there is only one repository implementation to keep correct. The optional advisor remains provider neutral, and the delivery adapter remains simulated.

`createApplication` has no filesystem or network side effects. `createHttpApp` builds a Node HTTP server but does not bind it. Importing `application.ts`, `http-app.ts`, `api.ts`, or `server.ts` does not seed, create a directory/database, or listen. `createRuntime` explicitly owns resource creation, while process entrypoints own mode selection and signal handling.

## Deterministic processing boundary

```text
raw signed webhook -> verified/redacted receipt -> event inbox -> monotonic projection
                                                              -> deterministic policy gate
                                                              -> eligible action allowlist
                                                              -> bounded advisor or fixed fallback
                                                              -> deterministic execution gate
                                                              -> simulated outbox + audit + outcome
                                                              -> merchant workspace + JSON API + evaluation
```

Razorpay remains the payment system of record. Deterministic code owns signature verification, persistence, deduplication, ordering, state transitions, normalization, policy, eligibility, cooldowns, caps, quiet hours, suppression, dispatch authorization, idempotency, and audit. The advisor can rank only an existing eligible set and has no credentials, raw customer identity, payment data, arbitrary tools, or dispatch access.

## Configuration and errors

Runtime modes are exactly `demo`, `development`, and `production`. Host, port, SQLite data path, and public directory are environment controlled with loopback/local safe defaults. Webhook handling is disabled unless `WEBHOOK_ENABLED=true`; that condition requires a webhook secret. Validation fails before resource creation/listening and reports field-level issues without values.

Application failures use stable `AppError` codes. One HTTP mapper owns status and safe response text, so internal exception messages are never serialized. Error bodies are `{ error, code, message }` with machine-readable codes.

SQLite is local and single-process. Every event is processed in one SQLite transaction (`RecoveryRepository.transaction`), so a failure leaves nothing behind and a redelivery reprocesses cleanly. Waiting cases are stored in a `wakeups` table and re-decided by a timer in the same process, through the same policy. There is deliberately no PostgreSQL, queue, separate worker or real messaging provider; see `docs/LIMITATIONS.md`.
