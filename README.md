# Venly Finance TypeScript SDK

TypeScript SDK for the [Venly Finance](https://docs.venlyfinance.com) and Fundflow APIs. Types and the operation table are generated from the [published API contract](docs/contract.md); the runtime layer is hand-written and has **zero runtime dependencies** (Node ≥ 20, or any environment with `fetch` and `crypto`).

> MIT licensed. See the [CHANGELOG](CHANGELOG.md) for the current version and what each release added. Coming from 0.8 or earlier? Read [Migrating to 0.9](docs/migrating-to-0.9.md) first: it fixes calls that lost the ID of what they created.

Building with a coding agent? Start from [AGENTS.md](AGENTS.md).

## Packages in this repository

| Package | What it is |
|---|---|
| [`@venlyfinance/sdk`](.) (root) | The TypeScript SDK: typed client for every Finance + Fundflow operation |
| [`@venlyfinance/settlement-mcp`](settlement-mcp/) | Venly Finance MCP: SDK-backed tools, runtime-contract blueprints and deterministic review/verify gates for building international money experiences. Mock-first; live writes fail closed. |
| [`@venlyfinance/react`](react/) | Headless React layer: provider, TanStack Query hooks, and flow state machines for staged transfers, four-eyes approval, and ramp lifecycles |
| [`@venlyfinance/ui`](ui/) | Copy-owned UI kit: design tokens (the white-label contract) plus components encoding fintech density, money typography, and state-legibility rules. Not npm-published |
| [`examples/mock-bank`](examples/mock-bank/) | Runnable example assembling the two: a full account experience in mock mode – fake data, zero credentials. `npm install && npm run dev` |

## Build an international account experience with an AI agent

The MCP extends this SDK rather than maintaining a second API client. In explicit
mock mode it gives a coding agent atomic party, account, wallet/balance, EUR receiving
account and transfer tools without credentials or network access. It also publishes a
`build_international_account` prompt plus capability and safety resources. Its
initialize response and journey blueprints push the package/provider/hook
contract, while the `review` and `verify` CLIs gate screen and runtime
composition in generated apps.

The product boundary is deliberate: Venly supplies financial infrastructure through
regulated partners. Creating a party does not complete KYC/KYB; the current public
contract documents EUR/SEPA virtual bank accounts and does not expose card issuing.

See the [Venly Finance MCP quickstart](settlement-mcp/README.md#try-the-builder-in-mock-mode).

## What the SDK handles for you

| Concern | Behaviour |
|---|---|
| Auth | OAuth2 client credentials. Tokens expire after ~5 min; cached, refreshed 30 s early, single-flighted, transparently re-fetched on a 401. |
| Idempotency | The API deduplicates transfers, payouts, virtual bank accounts, pay-in sessions and payment requests by the `idempotencyKey` **in the body**, and nothing else. Mint one key per payment you owe, store it first, and reuse it on every retry. |
| Retries | Backoff + jitter on 429/502/503/504 and network errors, `Retry-After` respected, 3 attempts, one 60 s deadline per call. A write the API does not deduplicate is **never** repeated after an unclear failure. |
| Errors | Every error is a `VenlyError` that says what the failure left behind (`outcome`) and which key makes a retry safe. |
| Responses | A method returns the resource you asked for or throws. A missing result, a missing ID, or another account's resource is an error, never `undefined`. |
| Amounts | Pass decimal strings; they go out digit for digit. `exactDecimal()` reads back digits a JavaScript number drops. |
| Tenants | `tenantId` for credentials that cover several tenants; `accountIds` to bind a client to one customer's accounts. |
| Pagination | `list()` returns `{items, pagination}`; `iterate()` walks all pages as an async iterator. |

## Try it in 0 minutes (mock mode)

No signup, no credentials, no network. Mock mode is a **stateful, spec-validated
simulation of the documented lifecycle**: creates mint real ids and read back,
verification starts pending (exactly as the docs describe - creating a party
starts KYC/KYB, it does not complete it), transfers start `PENDING`, and request
bodies are validated against the vendored OpenAPI specs so an invented field
fails here instead of in staging.

```ts
import { VenlyFinanceClient } from "@venlyfinance/sdk";

const venly = new VenlyFinanceClient({ environment: "mock" });

const party = await venly.parties.create({
  partyType: "INDIVIDUAL", firstName: "Ada", lastName: "Lovelace",
});
party.kycStatus;                                       // "VERIFICATION_PENDING" - honest
venly.mock!.advanceVerification(party.id!);            // play the Venly admin
(await venly.parties.get(party.id!)).kycStatus;        // "VERIFIED"

// A fresh account holds nothing, exactly as in production. Money arrives the way
// it really does: a credit lands on a vIBAN and converts to that vIBAN's target
// asset - so fund in the asset you intend to send (EUR transfers spend EURC).
venly.mock!.simulations.inbound.credit(eurcIban.id!, 500);   // -> 500 EURC available

const transfer = await venly.transfers.createFiat(accountId, {
  receiverAccountId, currency: "EUR", amount: 25, idempotencyKey: crypto.randomUUID(),
});
transfer.status;                                       // "PENDING" - poll it like production
venly.mock!.advanceTransfer(transfer.id!);             // → COMPLETED, with a transactionHash
venly.mock!.advanceTransfer(other.id!, "FAILED");      // exercise the failure path

venly.mock!.failNext("NOT_FOUND");                     // simulate an API error
venly.mock!.respondNext({ success: true }, "GET /accounts/{accountId}/virtual-bank-accounts");
venly.mock!.delayNext(1500, "GET /accounts/{accountId}/virtual-bank-accounts");
venly.mock!.calls;                                     // inspect everything your code sent
venly.mock!.reset();                                   // back to the seed fixtures
```

Error simulation throws the same `VenlyApiError` the live API produces
(`failNext("OPTIMISTIC_LOCK_EXCEPTION")`, or a custom `{status, code, message}`;
add a route filter like `failNext("VALIDATION_ERROR", "POST /parties")`).
`respondNext` and `delayNext` accept the same exact route filter, so sparse
response envelopes and loading states can be exercised without network calls.
Paginated SDK results include `resultPresent`; it is `false` when a response
omits `result`, which lets applications distinguish malformed data from a
genuine empty list.
Ready for real calls? Change `environment` to `"staging"` and add
`clientId`/`clientSecret` - nothing else changes, and the same options object
type-checks in all three environments.

## Quickstart

```ts
import { VenlyFinanceClient } from "@venlyfinance/sdk";

const venly = new VenlyFinanceClient({
  clientId: process.env.VENLY_CLIENT_ID!,
  clientSecret: process.env.VENLY_CLIENT_SECRET!,
  environment: "staging", // or "production" (default)
});

// Onboard a party, open an account (its wallet is auto-provisioned), assign an IBAN
const party = await venly.parties.create({
  partyType: "INDIVIDUAL",
  firstName: "Ada",
  lastName: "Lovelace",
});

const account = await venly.accounts.create({
  externalId: "customer-42",
  chain: "BASE",
  partyId: party.id,
});

const wallets = await venly.wallets.list(account.id!);

// vIBANs require a KYC-VERIFIED account. Live, a Venly admin verifies it;
// in mock mode play the operator: venly.mock?.advanceVerification(account.id!)
const iban = await venly.virtualBankAccounts.create(account.id!, {
  name: "EUR Payouts",
  inCurrency: "EUR",
  targetCryptocurrency: "USDC",
  idempotencyKey: crypto.randomUUID(),
});

// A new mock account holds nothing, exactly as in production. Fund it the way
// money really arrives: a credit lands on the vIBAN and converts to the
// account's target asset.
// The credit converts to this vIBAN's targetCryptocurrency, so it lands as USDC
// and funds USDC-denominated sends. To fund EUR sends, create a vIBAN with
// targetCryptocurrency: "EURC" - the asset you fund is the asset you can spend.
venly.mock!.simulations.inbound.credit(iban.id!, 500);   // -> 500 USDC available

// Transfers now debit for real: a PENDING transfer reserves against `available`,
// settling moves it out of `total`, and an over-balance send is refused with
// 402 insufficient-funds instead of silently succeeding.
// simulations.ledger.verify() asserts the books balance at any point.
```

### Card settlement lifecycle

```ts
// Reserve funds for an authorization, then settle (or reverse) it.
const pr = await venly.paymentRequests.create(account.id!, {
  amount: 25, currency: "USD", idempotencyKey: crypto.randomUUID(),
});

await venly.paymentRequests.settle(pr.id!, {
  amount: 25, currency: "USD", idempotencyKey: crypto.randomUUID(),
}); // 202 → status SETTLING, then SETTLED once on-chain transfers confirm

// or void it:
await venly.paymentRequests.reverse(pr.id!, {
  reason: "MERCHANT_VOID", idempotencyKey: crypto.randomUUID(),
});
```

### Third-party payouts

Crypto leaves the account; fiat lands in a registered beneficiary bank
account. Three resources deep: a bank account on the party, a route on the
account (activated by wallet-ownership proof), payouts against the route.

```ts
// Payouts require a VERIFIED account. In mock mode, play the operator for
// both pending states: account KYC and the beneficiary bank account below.
venly.mock?.advanceVerification(account.id!);

const beneficiary = await venly.payoutBankAccounts.register(party.id!, {
  rail: "SEPA", fiatCurrency: "EUR", label: "Supplier", accountHolderName: "Supplier GmbH",
  railDetails: { iban: "DE89...", bic: "DEUTDEDBFRA" },
  bankName: "Supplier Bank AG",
  // The bank's address, all five parts. The account cannot be edited afterwards.
  bankAddress: { street1: "Taunusanlage 12", city: "Frankfurt am Main", region: "HE", postalCode: "60325", country: "DE" },
}); // starts PENDING; an operator activates it
venly.mock?.advancePayoutBankAccount(beneficiary.id!, "ACTIVE");

const route = await venly.payoutRoutes.create(account.id!, {
  payoutBankAccountId: beneficiary.id!,
  depositAsset: { chain: "BASE", name: "USDC" },
}); // AWAITING_OWNERSHIP_PROOF until the funding wallet signs

// No body: the server derives the funding wallet and chain from the route.
const proof = await venly.payoutRoutes.prepareOwnershipProof(account.id!, route.id!);
await venly.payoutRoutes.completeOwnershipProof(account.id!, route.id!, {
  message: proof.message!, signature: "0x...",
}); // accepted; the route turns ACTIVE shortly after

const payout = await venly.payouts.request(account.id!, {
  payoutRouteId: route.id!, cryptoAmount: "250.50",
  idempotencyKey: crypto.randomUUID(),
}); // REQUESTED → SENDING → PROVIDER_PROCESSING → COMPLETED | REJECTED | FAILED | RETURNED

// Mock drivers walk the lifecycle: venly.mock.advancePayout(payout.id!, "COMPLETED")
```

A resolved `request()` means accepted, not paid. Ask what a status means instead of comparing strings:

```ts
import { payoutState } from "@venlyfinance/sdk";

const { phase, final, needsReview } = payoutState(await venly.payouts.get(accountId, "payout-id"));
// COMPLETED is { phase: "succeeded", final: false }: the receiving bank can still
// return it days later. A status this version does not know is "unknown" and
// needs review. It is never reported as paid.
```

### Receiving webhooks

```ts
import { parseWebhook } from "@venlyfinance/sdk";

export async function POST(request: Request): Promise<Response> {
  // Throws VenlyWebhookError: answer 401 for `unauthenticated`, 400 for `malformed`.
  const event = parseWebhook({
    headers: request.headers,
    body: await request.text(),
    credentials: { type: "API_KEY", headerName: "X-Webhook-Key", apiKey: process.env.WEBHOOK_KEY! },
  });
  // Deliveries repeat and arrive out of order. Queue under a unique key, answer
  // at once, and let the worker read the resource back before it books anything.
  await queue.add(event.deduplicationKey, event);
  return new Response(null, { status: 204 });
}
```

When deliveries were missed, list them with `webhooks.listDeliveries()`, send one
again with `resendDelivery()`, and compare against `payIns.iterate()`,
`payouts.iterate()` and `transfers.iterate()`.

### Supported assets and decimals

Every asset carries its on-chain `decimals` – the render contract for
amounts. A UI that assumes two decimals shows a 6-decimal asset's sub-cent
balance as `0.00`, and its totals stop reconciling with the rows.

```ts
const assets = await venly.supportedAssets.list(); // tenant-wide, with decimals
const decimals = new Map(assets.items.map((a) => [a.contractAddress, a.decimals]));

// Per account: the same rows plus permitStatus (READY, ACTIVATING,
// ACTION_REQUIRED, PENDING, FAILED, NO_WALLET).
const mine = await venly.supportedAssets.listForAccount(account.id!);
```

### Pagination

```ts
for await (const party of venly.parties.iterate({ status: "ACTIVE" })) {
  console.log(party.id);
}
```

### Errors

```ts
import { VenlyApiError, VenlyError } from "@venlyfinance/sdk";

const pay = () =>
  venly.payouts.request(accountId, {
    payoutRouteId: route.id,
    cryptoAmount: obligation.amount,
    idempotencyKey: obligation.payoutKey, // stored with the bill before the first attempt
  });

try {
  await pay();
} catch (err) {
  if (!(err instanceof VenlyError)) throw err;
  if (err.outcome === "not_applied") {
    // Refused, and nothing moved. Fix the cause and use a new key: this one is spent.
    // Only if this was the first attempt. After an unclear one, keep calling pay().
    if (err instanceof VenlyApiError) console.error(err.status, err.code, err.traceCode);
  } else {
    // "unknown" or "applied": the money may have left. The same call again
    // returns the original payout. A new key could pay twice, so record that this
    // key is open before you retry, and let a person look if it stays unclear.
    await pay();
  }
}
```

| Error | When |
|---|---|
| `VenlyApiError` | The API answered with an error. `status`, `code`, `errors[]`, `traceCode`. |
| `VenlyConnectionError`, `VenlyTimeoutError` | No answer arrived. |
| `VenlyResponseError` | A 2xx whose body is not the resource you asked for. |
| `VenlyRequestError` | Refused before sending: a bad ID, amount, tenant or account. |
| `VenlyAuthError` | The token endpoint refused the credentials. |

Every one carries `outcome`, and where they apply `idempotencyKey`, `attempts` and
`correlationId`. `outcome` is about that one call. It cannot know about an earlier
call under the same key, so a refusal after an unclear attempt settles nothing.
`422 idempotency-conflict` means the key was used before: with a different body, or for
a request that failed. Look up the payment before choosing a new key.

### One client per customer, and seeing what it does

```ts
import { VenlyFinanceClient } from "@venlyfinance/sdk";

const scoped = new VenlyFinanceClient({
  clientId, clientSecret,
  tenantId,                 // sent as x-tenant-id; needed when the credential covers several tenants
  accountIds: [accountId],  // anything outside these accounts throws before it is sent
  timeoutMs: 20_000,
  onEvent: (event) => metrics.record(event), // attempts, statuses, timings; no IDs, bodies or secrets
});
await scoped.transfers.list(accountId);
```

`accountIds` protects your code from mixing up customers. It is not an
authorization boundary: the credential decides what the API allows, so keep it on
your server.

### Fundflow (on/off-ramps with four-eyes approvals)

```ts
import { FundflowClient } from "@venlyfinance/sdk";

const fundflow = new FundflowClient({ clientId, clientSecret, environment: "staging" });

const [eur] = await fundflow.referenceData.fiatCurrencies();
const [usdc] = await fundflow.referenceData.cryptoCurrencies();
const ramp = await fundflow.rampRequests.create({
  rampType: "ON_RAMP", amount: "1000.00",
  fiatCurrencyId: eur.id!, cryptoCurrencyId: usdc.id!, companyWalletId: "your-verified-wallet-id",
});
// Fundflow has no idempotency key, so the SDK never repeats a create. After an
// error with outcome "unknown", look in rampRequests.list() before trying again.

// maker-checker: the API rejects self-approval server-side, and approvals
// carry the optimistic-locking version of the request you reviewed
await fundflow.rampRequests.approve(ramp.id!, { version: ramp.version! });
```

### Escape hatch

Every Finance operation has a named method. Fundflow's company and user administration is reachable with auth, deadline and errors applied; the result is the raw envelope, unchecked:

```ts
const user = await fundflow.request("GET", "/v1/auth/user");
```

## Development

```bash
npm install
npm run build             # ESM + CJS + d.ts into dist/
npm test                  # build + node:test suite (mocked fetch, no network)
npm run test:consumer     # pack, install in an empty project, compile these examples
npm run contract:check    # is the vendored contract still the published one?
npm run contract:refresh  # vendor the published contract and regenerate
```

How the contract becomes types, runtime behaviour and mock: [docs/contract.md](docs/contract.md).
