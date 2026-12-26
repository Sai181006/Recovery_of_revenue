# Relay — failed subscription payment recovery for Razorpay

[![CI](https://github.com/Sai181006/Recovery_of_revenue/actions/workflows/ci.yml/badge.svg)](https://github.com/Sai181006/Recovery_of_revenue/actions/workflows/ci.yml)

**[Try the live demo](https://revenue-recovery-demo.onrender.com)** (free hosting, so the first load can take a minute). It is read-only and uses made-up data.

When a subscription payment fails, someone has to decide what happens next: wait, remind the customer, ask for a new card, or call the merchant. Relay makes that decision with fixed rules, reads what the customer writes back, and records the reason for every step.

![Reply reader: a Hinglish message, what it says and what Relay would do](docs/images/reply-reader.png)

## What it does

- **Receives payment events safely.** Checks each webhook's HMAC signature, ignores duplicates and late events, and processes each one in a single database transaction.
- **Decides with rules you can read.** Consent, quiet hours, a 24-hour cooldown and a two-contact cap. All 50 failure reasons in Razorpay's recurring card list lead to a next step. Anything unknown or contradictory goes to a person.
- **Reads customer replies** in English, Hinglish and Hindi. "Friday ko kar dunga" pauses reminders until Friday has passed, and "stop" always wins. An optional LLM reads only what the rules cannot.
- **Keeps AI away from money.** A model can only report what a message says. No reply can close a case or credit a payment; only a payment event can.

## Results

| What was measured                                      | Result                                                                                                                 |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Finding dates in Hinglish text, fine-tuned HingRoBERTa | **0.776 F1** against 0.563 for logistic regression (mean of 3 runs, 5,907 held-out sentences, [details](ml/README.md)) |
| Contact rules under random events, replies and timers  | 6,765 simulated replies in 1,500 random case histories, no rule broken (runs in CI)                                    |
| Payment scenarios                                      | 14 of 14 hand-written scenarios pass                                                                                   |

The date model was tested on public voice-assistant sentences and is not connected to Relay, which uses its own date rules. The reply reader has not been scored on real customers' messages.

**This is a portfolio project.** Messages and payment links are simulated, there are no real customers, and no real Razorpay event has been captured yet. See [Limitations](#limitations).

![Relay dashboard with made-up cases](docs/images/dashboard-overview.png)

## Quickstart

Requires Node.js 24+.

```sh
git clone https://github.com/Sai181006/Recovery_of_revenue.git && cd Recovery_of_revenue
npm install
npm run dev
```

Open http://localhost:3000. `npm run dev` resets and seeds the 14 synthetic scenarios on every start.

With Docker instead (no Node needed):

```sh
docker build -t revenue-recovery .

# Seeded demo (synthetic data, reset on every start). Add -e READ_ONLY=true to mirror the public demo.
docker run --rm -p 3000:3000 -v recovery-demo:/data revenue-recovery tools/demo-server.ts demo

# Production mode: starts empty and never seeds synthetic data; SQLite persists in the volume.
# /cases, /webhook-receipts and controls need -e ADMIN_TOKEN=... (sent as "Authorization: Bearer ...").
docker run --rm -p 3000:3000 -v recovery-data:/data revenue-recovery
```

CI builds this image and smoke-tests both commands on every push.

## How it works

```mermaid
flowchart LR
  RZ["Razorpay webhook"] -->|"raw bytes + X-Razorpay-Signature"| V{"HMAC-SHA256 valid?"}
  V -->|no| BAD["Receipt: size + hash only, HTTP 401"]
  V -->|yes| RC["Redacted receipt stored"]
  RC --> MAP{"Supported event?"}
  MAP -->|no| ACK["Logged, HTTP 200"]
  MAP -->|yes| TX
  subgraph TX ["One SQLite transaction (rolls back on any error, HTTP 500, Razorpay retries)"]
    D["Dedup by event id"] --> P["Monotonic projection with failure episodes"]
    P --> POL["Deterministic policy: eligible actions"]
    POL --> SEL["Fixed rules, or bounded advisor choosing within the eligible set"]
    SEL --> OUT["Simulated outbox + audit + outcome"]
  end
  TX --> UI["JSON API + dashboard"]
```

- **Episodes:** a failure after a recovery (next billing cycle) opens a new episode with a fresh contact cap. A normal monthly `subscription.charged` with nothing open is ignored, so routine revenue is never counted as "recovered".
- **Stale events** (older than the current state) are audited but cannot trigger new actions.
- **Waits** caused by quiet hours, the cooldown or a platform retry are stored and checked again when they end.
- **Suppression** set by the merchant lasts across billing cycles until an admin allows contact again.
- **Restarted billing** (`activated`, `resumed`) is not a recovery. Only a payment is credited.
- **Customer replies** (English, Hinglish, Hindi) are read into facts by keyword and date rules, and the policy decides what happens. A promise with one clear date holds contact until that day has passed; "stop" always wins; "already paid" never closes a case; anything unclear goes to a person. The message text is not stored.
- **Consent** gates customer contact only; merchant escalation (e.g. a halted subscription) does not need it.
- More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/SCHEMAS.md](docs/SCHEMAS.md).

### Optional: an LLM for replies the rules cannot read

Off by default. Put these in `.env` to turn it on; any API in the OpenAI chat-completions format works:

```sh
REPLY_LLM_URL=https://your-provider/v1
REPLY_LLM_MODEL=model-name
REPLY_LLM_KEY=your-key
```

- It is asked only when the rules find nothing. Emails and phone numbers are masked first, but the rest of the message goes to that provider.
- Its answer may only use the five known labels and one valid date. Anything else, an error or a timeout sends the reply to a person.
- A read-only deployment never calls it, so visitors to the public demo cannot spend your credit.
- It has been tested with fake answers only. Whether it reads replies better than the rules has not been measured.

## What is tested

| Command                   | What it checks                                                                                                                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run verify`          | Prettier, ESLint + a safety lint, strict TypeScript, all tests, 14 scenarios, evaluation release gate (also runs in CI)                                                                           |
| `npm test`                | Unit, HTTP-route, webhook, atomicity and projection tests. Prints the current count; all use synthetic fixtures except replay of real captures                                                    |
| `npm run scenarios`       | 14 hand-written end-to-end scenarios (insufficient funds, expired card, halted, duplicate, out-of-order, quiet hours, opt-out, ...)                                                               |
| `npm run evaluate`        | Compares no-contact, fixed-rule and simulated-advisor strategies on the same 14 synthetic scenarios; writes `reports/evaluation-v1.json`                                                          |
| `npm run evaluate:live`   | Runs the Claude advisor on the same 14 synthetic scenarios next to the fixed rules; prints decision sources and rejected outputs. Needs an Anthropic API key and costs API usage; **not run yet** |
| `npm run captured:report` | Lists real Razorpay **test-mode** captures and replays them. Captured so far: **none** — see [docs/RAZORPAY_TEST_MODE.md](docs/RAZORPAY_TEST_MODE.md)                                             |

"Synthetic recoveries" in the evaluation are a declared fixture label, not observed revenue, lift or causal evidence.

## Machine learning

[`ml/`](ml/README.md) holds the Python side: baselines, the fine-tuning code and [Kaggle/Colab notebook](ml/notebooks/train_dates.ipynb), metrics, and the [plan](ml/PLAN.md) for comparing rules, a trained model and an LLM on messages written by volunteers. That comparison has not been run. Relay's reader (`src/reply-reader.ts`) is a TypeScript copy of the Python rules, and one shared fixture keeps the two the same.

## Limitations

- No real customers, no production deployment, no real money processed.
- Messaging and payment links are simulated; nothing is sent.
- No authentication: roles come from a header. Protection is limited to `READ_ONLY` and one shared `ADMIN_TOKEN`.
- Live webhook decisions come from fixed rules. The LLM reply reader and the Claude advisor (offline evaluation only) have been tested with fake answers, never with a real model.
- Real Razorpay test-mode capture tooling exists, but no events have been captured yet.
- Single process, local SQLite. Waits are revisited by an in-process timer, in production mode only.

Full list: [docs/LIMITATIONS.md](docs/LIMITATIONS.md).

## Reference

### Modes and configuration

`APP_MODE` is `demo`, `development` or `production` (default). Only demo/development seed synthetic data. Copy `.env.example` to `.env` to change settings; invalid configuration fails before listening, and error messages name fields without printing values.

| Variable                                                 | Default                | Purpose                                                                          |
| -------------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------- |
| `HOST`, `PORT`                                           | `127.0.0.1`, `3000`    | Listen address (the Docker image uses `0.0.0.0`)                                 |
| `DATA_PATH`                                              | `data/recovery.sqlite` | SQLite file                                                                      |
| `READ_ONLY`                                              | `false`                | Refuse every merchant control                                                    |
| `ADMIN_TOKEN`                                            | unset                  | Shared Bearer token; required in production for data routes and controls         |
| `POLICY_TIMEZONE`                                        | `Asia/Kolkata`         | Time zone for quiet hours                                                        |
| `REPLY_LLM_URL`, `REPLY_LLM_MODEL`, `REPLY_LLM_KEY`      | unset                  | Optional LLM for replies the rules cannot read; set all three or none            |
| `WEBHOOK_ENABLED`, `RAZORPAY_WEBHOOK_SECRET`             | `false`, unset         | Enable `POST /webhooks/razorpay`; the secret is required when enabled            |
| `WEBHOOK_ASSUME_CONSENT`, `WEBHOOK_ASSUME_CONTACT_ROUTE` | `false`                | Test mode only: let customer-contact decisions appear (delivery stays simulated) |

### Commands

`npm start` (production mode), `npm run dev` (seeded development), `npm run demo` (full release check, then seeded demo), `npm run demo:reset` / `demo:seed`, `npm run capture:webhooks`, `npm run release:check` (verify + secret and artifact audit).

### HTTP routes

`GET /health`, `GET /cases`, `GET /cases/{id}`, `GET /evaluation`, `GET /webhook-receipts`, `POST /webhooks/razorpay`, `POST /cases/{id}/suppress`, `POST /cases/{id}/allow-contact`, `POST /cases/{id}/override`, `POST /cases/{id}/replies` (`{ replyId, text }`), `POST /replies/read` (reads a message, changes nothing), `POST /outbox/{id}/deliver`. Errors are `{ error, code, message }` with stable codes; internal details are never returned.

### Code layout

- `src/webhook.ts` signature verification, redaction, Razorpay event mapping
- `src/pipeline.ts` dedup, projection, decision, outbox, outcome (one transaction)
- `src/policy.ts` eligibility rules; `src/advisor.ts` bounded advisor contract and validation
- `src/reply-reader.ts` turns a customer's message into facts; `src/replies.ts` turns facts into a step the policy allows
- `src/adapters/llm-reply-reader.ts` optional LLM reader; `src/adapters/claude-advisor.ts` Claude API adapter (bounded input, JSON parse only; validation stays in `advisor.ts`)
- `src/store.ts` SQLite repository; `src/http-app.ts` routes and access checks
- `src/config.ts`, `src/runtime.ts`, `src/server.ts` configuration, startup, graceful shutdown
- `fixtures/synthetic/` hand-written data; `fixtures/captured/` real test-mode captures (empty so far)

Never commit `.env`, keys, webhook secrets, real contact details or live payment data.
