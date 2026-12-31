# Venly Finance SDK and MCP

Build stablecoin and fiat money flows on [Venly Finance](https://docs.venlyfinance.com): customer accounts and wallets, virtual bank accounts (EUR SEPA; USD ACH/WIRE/RTP/SWIFT where enabled for your company), transfers, pay-ins, third-party payouts to bank accounts, webhooks, and Fundflow on/off-ramps. Use the TypeScript SDK from your backend, or connect the Venly Finance MCP to a coding agent such as Claude, Codex, Cursor, Gemini or Grok and build in a sandbox first.

[![npm sdk](https://img.shields.io/npm/v/@venlyfinance/sdk?label=%40venlyfinance%2Fsdk)](https://www.npmjs.com/package/@venlyfinance/sdk)
[![npm mcp](https://img.shields.io/npm/v/@venlyfinance/settlement-mcp?label=%40venlyfinance%2Fsettlement-mcp)](https://www.npmjs.com/package/@venlyfinance/settlement-mcp)
[![ci](https://github.com/Venly/venly-settlement-sdk/actions/workflows/ci.yml/badge.svg)](https://github.com/Venly/venly-settlement-sdk/actions/workflows/ci.yml)
[![license](https://img.shields.io/github/license/Venly/venly-settlement-sdk)](LICENSE)
[![MCP Registry](https://img.shields.io/badge/MCP%20Registry-io.github.Venly%2Fsettlement--mcp-blue)](https://registry.modelcontextprotocol.io/v0/servers/io.github.Venly%2Fsettlement-mcp/versions/latest)

**Try it without signing up.** Mock mode is a stateful simulation of the documented API lifecycle. It needs no credentials and makes no network calls.

## Quickstart: first payment in under a minute (mock mode)

Needs Node 20 or newer.

```bash
mkdir venly-quickstart && cd venly-quickstart
npm init -y && npm pkg set type=module
npm install @venlyfinance/sdk
curl -fsSLO https://raw.githubusercontent.com/Venly/venly-settlement-sdk/main/examples/quickstart-mock/quickstart.mjs
# or, from a checkout of this repository: cp /path/to/venly-settlement-sdk/examples/quickstart-mock/quickstart.mjs .
node quickstart.mjs
```

The script creates a customer, plays the verification step, gives the customer a EUR IBAN, funds it with a simulated incoming bank transfer, sends 25 EUR to another account and follows the transfer to `COMPLETED`. It prints each step. The full source is in [`examples/quickstart-mock`](examples/quickstart-mock/).

The same flow in code:

```ts
import { VenlyFinanceClient, transferState } from "@venlyfinance/sdk";

const venly = new VenlyFinanceClient({ environment: "mock" });

// 1. Onboard a customer and open an account (its wallet is created with it)
const party = await venly.parties.create({ partyType: "INDIVIDUAL", firstName: "Ada", lastName: "Lovelace" });
const account = await venly.accounts.create({ externalId: "customer-42", chain: "BASE", partyId: party.id });

// 2. Verification: live, Venly verifies the account. In mock mode you play that step.
venly.mock!.advanceVerification(account.id!);

// 3. Give the account a EUR IBAN. Its target asset is what incoming EUR turns into.
const iban = await venly.virtualBankAccounts.create(account.id!, {
  name: "EUR receipts", inCurrency: "EUR", targetCryptocurrency: "EURC",
  idempotencyKey: crypto.randomUUID(),
});

// 4. Fund it the way money really arrives: a credit lands on the IBAN
venly.mock!.simulations.inbound.credit(iban.id!, 500); // -> 500 EURC available

// 5. Send 25 EUR to another account, then follow it to COMPLETED
const accounts = await venly.accounts.list();
const receiver = accounts.items.find((a) => a.name === "Acme – Treasury")!;
const transfer = await venly.transfers.createFiat(account.id!, {
  receiverAccountId: receiver.id!, currency: "EUR", amount: 25,
  idempotencyKey: crypto.randomUUID(),
});
transferState(transfer);            // { phase: "pending", ... }
venly.mock!.advanceTransfer(transfer.id!);
transferState(await venly.transfers.get(account.id!, transfer.id!)); // { phase: "succeeded", ... }
```

This flow is mock-only. The `venly.mock` calls play steps that Venly or the bank performs live, and "Acme – Treasury" is a seeded mock account. Do not run the mock script against staging. Write a separate staging integration: create the client with `environment: "staging"` plus `clientId`/`clientSecret`, wait for Venly to verify the account before creating its IBAN, fund it with the funding method Venly confirms for your staging tenant, send to a receiver account that exists in your tenant, and poll `transfers.get` until the status is final. Start with reads, for example `accounts.list()`, to confirm the credentials work. Staging credentials come from Venly Finance: https://venlyfinance.com/contact.

## Use it from an AI agent (MCP)

`@venlyfinance/settlement-mcp` is the Venly Finance MCP server. It runs locally over stdio and starts in mock mode by default, so an agent can build and test without credentials.

**Claude Code**

```bash
claude mcp add --transport stdio venly-finance -e VENLY_ENV=mock -- npx -y @venlyfinance/settlement-mcp
```

**Codex CLI**

```bash
codex mcp add venly-finance --env VENLY_ENV=mock -- npx -y @venlyfinance/settlement-mcp
```

**Grok Build**

```bash
grok mcp add --transport stdio -e VENLY_ENV=mock venly-finance -- npx -y @venlyfinance/settlement-mcp
```

The command configures the Grok terminal. The Agents Window uses mcp.json, so merge the same mcpServers entry used for Cursor.

**Cursor** (`.cursor/mcp.json` in a project, or `~/.cursor/mcp.json`), **Claude Desktop**, **Gemini CLI** (`~/.gemini/settings.json`) and other clients that read `mcpServers`:

```json
{
  "mcpServers": {
    "venly-finance": {
      "command": "npx",
      "args": ["-y", "@venlyfinance/settlement-mcp"],
      "env": { "VENLY_ENV": "mock" }
    }
  }
}
```

**VS Code** (GitHub Copilot agent mode) uses a different shape, with a top-level `servers` object: see [`examples/mcp-clients/vscode.mcp.json`](examples/mcp-clients/vscode.mcp.json).

**ChatGPT** on the web connects to remote MCP servers, not local ones, so this stdio server cannot be added there directly today. OpenAI documents Secure MCP Tunnel as a bridge to a private server; Venly does not host a remote MCP server. Coding agents without MCP can use the SDK through npm and [AGENTS.md](AGENTS.md).

Then ask the agent to use the `build_international_account` prompt, or to read `venly://capabilities` and `venly://safety`. To check the connection, ask it to list the accounts: in mock mode it returns 7 seeded accounts, such as "Acme – Main EUR".

The MCP ships workflow skills in [`settlement-mcp/skills/`](settlement-mcp/skills/): building an international account, stage-and-confirm transfers, reconciliation by reference code, four-eyes approval, payment sessions, the x402 quote stub walkthrough, and moving from mock to staging. Point your agent at one, for example "Read settlement-mcp/skills/stage-and-confirm-transfer.md and follow it in mock mode."

What the MCP does, and does not do:

- **Reads** work in mock, QA, staging and production. QA, staging and production reads need `VENLY_CLIENT_ID` and `VENLY_CLIENT_SECRET`.
- **Writes run in mock by default.** Outside mock they refuse, whatever credentials are set, unless the operator enables the sandbox-write profile below. Production writes always refuse from this MCP. Live money movement belongs in your own reviewed integration over `@venlyfinance/sdk`.
- It is listed in the official MCP Registry as [`io.github.Venly/settlement-mcp`](https://registry.modelcontextprotocol.io/v0/servers/io.github.Venly%2Fsettlement-mcp/versions/latest).

**Opt-in sandbox writes (QA/staging).** To let the agent run the loop for real on a test tenant, add the separate opt-in flag and dedicated tenant test credentials. The environment alone never turns writes on, so a staging read session stays read-only until you add the flag:

```json
{
  "mcpServers": {
    "venly-finance": {
      "command": "npx",
      "args": ["-y", "@venlyfinance/settlement-mcp"],
      "env": {
        "VENLY_ENV": "staging",
        "VENLY_MCP_SANDBOX_WRITES": "true",
        "VENLY_CLIENT_ID": "<dedicated test-tenant id>",
        "VENLY_CLIENT_SECRET": "<dedicated test-tenant secret>"
      }
    }
  }
}
```

Sandbox writes run on Venly Finance QA/staging with test funds. Stablecoin legs settle on Base Sepolia testnet, so transfers produce real on-chain testnet transactions. Fiat rails are simulated. No real money moves. `prepare_decision` and `quote_x402_payment` stay mock-only, and writes that the API deduplicates need a caller-supplied `idempotencyKey` in this profile. Full safety model: [settlement-mcp/README.md](settlement-mcp/README.md#safety-model-fail-closed-enforced-in-code).

Client-by-client setup and ready-made config files: [`examples/mcp-clients`](examples/mcp-clients/). Full tool list and safety model: [settlement-mcp/README.md](settlement-mcp/README.md).

## Install the SDK

```bash
npm install @venlyfinance/sdk
```

Node 20 or newer, or any runtime with `fetch` and `crypto`. Zero runtime dependencies. ESM and CommonJS.

## Packages in this repository

| Package | What it is |
|---|---|
| [`@venlyfinance/sdk`](.) (root) | The TypeScript SDK: typed methods for the Finance operations and the main Fundflow operations; Fundflow company and user administration is reachable through the raw `request()` escape hatch |
| [`@venlyfinance/settlement-mcp`](settlement-mcp/) | Venly Finance MCP: SDK-backed tools, runtime-contract blueprints and deterministic review/verify gates for building international money experiences. Mock-first; opt-in sandbox writes on QA/staging; production writes fail closed. |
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
contract documents virtual bank accounts for EUR (SEPA) and USD (ACH/WIRE/RTP/SWIFT; USD needs the tenant onboarded for the USD lane with an approved KYB) and does not expose card issuing. The MCP's `create_virtual_bank_account` tool creates EUR accounts only.

See [Use it from an AI agent](#use-it-from-an-ai-agent-mcp) above and the [Venly Finance MCP README](settlement-mcp/README.md#try-the-builder-in-mock-mode).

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


## Mock mode in depth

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
The blocks above are mock mode. The `venly.mock` controls exist only there: on a staging or
production client, `venly.mock` is undefined. For staging, see "Going live" below and start
with a read such as `accounts.list()`.


## Going live, and common flows

Start with a read, to confirm the credentials and environment:

```ts
import { VenlyFinanceClient } from "@venlyfinance/sdk";

const venly = new VenlyFinanceClient({
  clientId: process.env.VENLY_CLIENT_ID!,
  clientSecret: process.env.VENLY_CLIENT_SECRET!,
  environment: "staging", // or "production" (default)
});

const accounts = await venly.accounts.list();
console.log(accounts.items.length);
```

Writes in staging create real staging records. The payment flow is the same as the mock quickstart, with the mock-only steps left out:

- Onboard a party and open an account. Creating a party starts KYC/KYB; it does not complete it.
- A virtual bank account requires a KYC-VERIFIED account. Live, Venly verifies it.
- A new account holds nothing. Fund it with the funding method Venly confirms for your staging tenant.
- Send to a receiver account that exists in your tenant, then poll `transfers.get` until the status is final.

Staging credentials come from Venly Finance: https://venlyfinance.com/contact.

Each of the following card and payout excerpts needs its own `account` and, for payouts, `party`. Use an existing party and its verified account, or a seeded mock account. Nothing is declared for these excerpts by the staging read above.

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
