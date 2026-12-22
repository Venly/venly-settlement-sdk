# How the API contract drives this SDK

There is one source: the customer contract published at
[docs.venlyfinance.com](https://docs.venlyfinance.com). Nobody writes endpoint
paths, field names or retry rules by hand.

```
specs/upstream/*.yaml   the published documents, byte for byte
specs/overlay/*.yaml    reviewed additions, each with a reason to exist
        |
        |  npm run generate
        v
specs/*.yaml                       composed contract (ships in the package)
src/generated/*.ts                 types
src/generated/*-operations.ts      operation table: path, retry class, checks, decimals
src/generated/finance-shapes.ts    request shapes the mock enforces
```

## Why the published document

SDK 0.4 to 0.8 were generated from the service's own introspected document. That
document describes what the server's methods return in code, not the JSON that
leaves it, and the two differ. The SDK therefore looked for a wrapper around new
payouts that was never sent, typed wallets as balance rows, and used names for
webhook authentication that the API rejects. The published document describes the
wire, and it is what customers are promised.

## The operation table

Each entry holds what the runtime needs to run a call safely:

| Field | Derived from | Used for |
|---|---|---|
| `retry: "safe"` | GET, DELETE, unversioned PUT, documented computations | repeat on any transient failure |
| `retry: "keyed"` | the body has an `idempotencyKey` | repeat with the same key; wait on "still running" |
| `retry: "once"` | every other write | repeat only when the API refused it or it was never sent |
| `id`, `self`, `links` | response schema and path | the answer is the resource, and the account, that was asked for |
| `decimals` | `type: number` in the request | digits go out exactly |

Named methods in `src/finance/client.ts` and `src/fundflow/client.ts` are one line
each: they name the operation and its types. A new operation needs that line and
nothing else. `test/contract.test.mjs` fails until it exists.

## The overlay

Two things live in `specs/overlay/finance.yaml`: the payment-request operations,
which this SDK has shipped since 0.1 but the published reference leaves out, and
aliases for the schema names earlier versions exported. The build fails when the
published document starts to include something the overlay also defines.

This repository is public. Do not add an operation, field or enum value that is
not public yet, wherever you learned of it.

## Keeping up

`npm run contract:check` compares the vendored documents with the live ones and
separates changes that can break callers from additions. CI runs it every week.
`npm run contract:refresh` vendors the new version and regenerates; the compiler
and the contract tests then point at what needs a decision.

To compare with an export you may not publish, run
`node scripts/check-contract-drift.mjs --against <file>`. It prints counts only.
