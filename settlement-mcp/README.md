# Venly Finance MCP

**Mock is the default, and it is a real default: writes execute against local
fixtures with zero credentials and zero network.** An operator can opt in to a
sandbox-write profile that executes allow-listed writes against Venly Finance
QA/staging with dedicated tenant test credentials. Production writes always
refuse. Every write/prepare tool refuses any credential-shaped or unexpected
parameter before building a request – enforced in code with a test per tool,
not a policy note. Reads work in every environment.

Build and operate international money-product experiences over the Venly Finance
and Fundflow APIs. The server exposes atomic financial tools, contract-backed
product resources and a `build_international_account` prompt to MCP clients and
coding agents.

**Tools expose financial capabilities. Prompts and skills assemble products. The
host coding agent builds the interface.** This is one expanded implementation of
the original Settlement MCP, not a second server.

The Venly Finance builder surface documented here is the v0.13.0 release line.

Building with a coding agent? Start from [AGENTS.md](AGENTS.md) - the MCP also serves it as the `venly://frontend/agents` resource and pushes the core runtime doctrine in its initialize response.

## What it is

- Built on the official MCP TypeScript SDK (`@modelcontextprotocol/sdk`), Node
  >= 20, stdio transport.
- A thin layer over the Venly Finance API (`finance.yaml`, servers
  `https://api.venlyfinance.com/v1`) and the Fundflow API (`fundflow.yaml`,
  servers `https://api-fundflow.venly.io`). Endpoint truth is the published API
  reference at [docs.venlyfinance.com](https://docs.venlyfinance.com/api-reference).
- Transport is injected through the `VenlyClient` interface (`src/types.ts`).
  `SdkVenlyClient` delegates to the published `@venlyfinance/sdk`; tests inject
  a lightweight mock.

### Transport

The MCP uses [`@venlyfinance/sdk`](../) for OAuth2 client credentials, token
caching/refresh, retries, idempotency and normalized API errors. It does not
maintain a second HTTP or authentication implementation.

## Try the builder in mock mode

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

Then select the `build_international_account` prompt or ask the agent to read:

- `venly://capabilities`
- `venly://safety`
- `venly://workflows/international-account`
- `venly://workflows/mock-to-staging`

Mock mutations execute against SDK fixtures, are labelled `mode: "mock"`, use no
credentials and make no network requests.

### Client setup

| Client | Setup |
|---|---|
| Claude Code | `claude mcp add --transport stdio venly-finance -e VENLY_ENV=mock -- npx -y @venlyfinance/settlement-mcp` |
| Codex CLI | `codex mcp add venly-finance --env VENLY_ENV=mock -- npx -y @venlyfinance/settlement-mcp` |
| Grok Build | `grok mcp add --transport stdio -e VENLY_ENV=mock venly-finance -- npx -y @venlyfinance/settlement-mcp`. The command configures the Grok terminal. The Agents Window uses mcp.json, so merge the same mcpServers entry used for Cursor.
| Cursor, Claude Desktop, Gemini CLI, VS Code | Ready-made files and per-client steps: [examples/mcp-clients](../examples/mcp-clients/) |
| ChatGPT (web) | Not supported directly: ChatGPT connects to remote MCP servers, and this server is local (stdio) |

Listed in the official MCP Registry as `io.github.Venly/settlement-mcp`.

## Tool tiers

### 1. Read tools (always on)

Call GETs only. No mutation, safe by default.

| Tool | Maps to |
|---|---|
| `list_ramp_requests` | fundflow `GET /v1/ramp-requests` |
| `get_ramp_request` | fundflow `GET /v1/ramp-requests/{id}` |
| `list_accounts` | finance `GET /accounts` |
| `get_account` | finance `GET /accounts/{accountId}` |
| `list_wallets` | finance `GET /accounts/{accountId}/wallets` (including token balances) |
| `list_virtual_bank_accounts` | finance `GET /accounts/{accountId}/virtual-bank-accounts` |
| `get_virtual_bank_account` | finance `GET /accounts/{accountId}/virtual-bank-accounts/{id}` |
| `reconcile_by_reference_code` | composite: lists vIBANs, matches supplied transactions by referenceCode |
| `list_transfers` | finance `GET /accounts/{accountId}/transfers` |
| `get_transfer` | finance `GET /accounts/{accountId}/transfers/{transferId}` |
| `list_parties` | finance `GET /parties` |
| `get_party` | finance `GET /parties/{partyId}` |
| `get_reference_data` | fundflow chains / fiat-currencies / crypto-currencies / fees |

`reconcile_by_reference_code` is the EUR vIBAN reconciliation: a customer sends
EUR to a vIBAN including a reference code in the payment; this tool fetches the
account's vIBANs and matches the observed incoming bank transactions (operator-
or feed-supplied) to the vIBAN carrying that referenceCode. It returns the
matched vIBAN, the matched transactions, and one summed amount per currency
(`totals`, never summed across currencies, with `mixedCurrency` set when more
than one currency matched).

### 2. Write tools (mock by default, sandbox-write by opt-in)

Builder writes: `create_party`, `create_account`,
`create_virtual_bank_account`, `create_fiat_transfer`,
`create_crypto_transfer`, `create_payment_session`.

Operator writes: `approve_ramp_request`, `reject_ramp_request`. The legacy
`stage_transfer` alias was removed in 0.4.0 as deprecated in 0.3.0; use
`create_fiat_transfer` and its current OpenAPI field names.

Each executes against the mock fixtures in mock mode. Under the opt-in
sandbox-write profile (see [Safety model](#safety-model-fail-closed-enforced-in-code))
the same tools execute against QA/staging. Without that opt-in, a non-mock
target refuses with a message stating the boundary.

### Payout tools (since 0.5.0)

The payout surface of the finance contract, same tiering as above. Reads:
`list_payouts`, `get_payout`, `list_payout_routes`, `list_payout_bank_accounts`.
Writes (fail-closed like every write; mock by default, QA/staging under the
sandbox-write profile):
`register_payout_bank_account`, `create_payout_route`,
`prepare_payout_ownership_proof`, `complete_payout_ownership_proof`,
`request_payout`.

### `prepare_decision` (agent as maker, human as checker)

`prepare_decision` attaches an agent-prepared decision draft to a record in
the mock sandbox: `recordType` (`verification` · `reconciliation` ·
`payout_exception`), `recordId`, a `proposal`, the `reason`, and
`evidenceRefs` into the evidence the agent read. The draft **never applies
anything** – it is stored on the mock world, emits `decision.prepared`, and
renders in the console decision panel visually distinct from the operator's
own register, badged as a sandbox agent draft. The human decides through the
existing ceremony (approve/reject, confirm/return); that decision marks the
draft superseded, and the trail then carries both actors with both real
timestamps.

Two authority models, deliberately distinct:

- **Maker/checker** governs business-judgment decisions about other parties'
  state – KYC verifications, reconciliation matches, payout exceptions. The
  agent may only PREPARE; the checker's click in the console is the only
  mutation.
- **Delegated payment authority** is the model behind the x402 rail below –
  the payer's own pre-authorized spend, on the payer's own account, where the
  agent acts for its principal and never judges anyone else's state. In this
  server, the x402 tool only returns a stub quote; it executes no payment.

### 3. x402 tools (the agent-payment rail)

`quote_x402_payment` returns an HTTP-402-shaped JSON stub for a settlement
action, following the x402 `PaymentRequirements` model. Its `accepts` list
gives the amount (`maxAmountRequired`), `asset`, `payTo` and `network`.
It moves nothing and calls no facilitator. It is a stub (`mode: "stub"`) and returns no quote reference.

Treat any later transfer as a separate simulation: a mock transfer can carry a reference the
caller chooses in `merchantReference`, but that does not pay the stub quote.
Event and ledger inspection (`simulations.events`, `simulations.ledger.verify()`) are SDK mock controls, not MCP tools.

The current `agent-payment` blueprint from `get_journey_blueprint` still
describes a quote-and-pay sequence and asks for a quoted reference in
`merchantReference`. The stub has no such reference. Use the
[x402 quote walkthrough](skills/x402-quote-walkthrough.md) instead.

Expected results:

```text
list_accounts                         -> count: 7 seeded accounts
create_party with VENLY_ENV=staging   -> refused without VENLY_MCP_SANDBOX_WRITES=true;
                                         executes on the staging test tenant with it
quote_x402_payment                    -> mode: "stub", no funds move, mock-only
```

No agent badge on the activity row **by design** – the ledger contract has no
initiator field, so we didn't invent one; the agent is attributed in the
event trail. (An initiator/channel field on transfers is an open ask.)
Production x402 settlement needs a facilitator decision and live rails; per
the sandbox boundary above, this server never executes it.

## Frontend toolset (interface assembly)

Delivery of UI source rides the shadcn registry standard – add
`{ "registries": { "@venlyfinance": "https://raw.githubusercontent.com/Venly/venly-settlement-sdk/main/ui/r/{name}.json" } }`
to `components.json`, then `npx shadcn@latest add @venlyfinance/receive`. The MCP carries
what a registry cannot:

- `get_journey_blueprint` – screen inventory and required states for seventeen
  money-product journeys (including `agent-payment`, which needs the
  x402 caveat above), plus a machine-readable `runtime_contract` containing
  exact package versions, qualified hooks, provider setup, forbidden patterns,
  install commands and completion checks.
- `verify_runtime_contract` – deterministic runtime-contract checks over supplied
  source and package metadata, using the same profiles and rules as the CLI.
- `review_screen` – deterministic design audit of a screen's source (raw colours,
  hyphen-minus amounts, success styling on cancelled steps, masked review values,
  invented timing/custody copy, crypto codes inside `Intl.NumberFormat` currency
  formatting, required fields rendered optional, parity and round-number fixtures,
  zebra striping, off-token shadows, colour-only state). Pass the optional `journey`
  key to also check that every state the journey blueprint names appears in the
  source. Findings, not a score.
- `venly://frontend/agents` – the composition rules an agent should read before building.

The `build_international_account` prompt assembles the interface from the registry and
gates every finished screen on `review_screen`. See [`ui/`](../ui/README.md) for the kit itself.

### Design-audit CLI

The same audit runs as a command, so a generated app can gate itself in CI:

```bash
npx @venlyfinance/settlement-mcp review "src/**/*.tsx"
```

Exit `1` on any error-severity finding, `0` otherwise (warnings print either way),
`2` on usage errors or a pattern that matches nothing. Suppress a deliberate,
justified exception with `venly-allow:<rule-id>` on the offending line or the line
above – the finding is dropped silently. This repo runs the same command over its
own registry sources in CI.

Scope the glob to component source, never to token or theme files: the
`raw-colour` rule fires on any hex/rgba literal by design, and a tokens/theme
css file is the one legitimate home of raw colour values (theming stays a
one-file edit). `"src/**/*.tsx"` is the right default.

### Runtime-contract CLI

Gate the data-plane composition alongside the screen audit:

```bash
npx @venlyfinance/settlement-mcp verify "src/**/*.{ts,tsx}"
```

The verifier auto-detects `direct-sdk` (browser provider + hooks) or
`backend-proxy` (browser proxy options + SDK-backed server routes). Override
with `--profile direct-sdk` or `--profile backend-proxy`. Exit codes are `0`
when no error findings exist, `1` when any error exists, and `2` for usage or
no-match failures; warnings print but do not fail. The same
`venly-allow:<rule-id>` token suppresses a deliberate finding on its line or
the line above.

## Safety model (fail closed, enforced in code)

Three execution planes, one gate (`src/safety.ts`):

1. **Mock (default).** `VENLY_ENV=mock` or unset. Writes execute against
   local fixtures. Zero credentials, zero network.
2. **Sandbox-write (opt-in).** `VENLY_ENV=qa` or `staging`, plus
   `VENLY_MCP_SANDBOX_WRITES=true`, plus dedicated tenant test credentials
   in `VENLY_CLIENT_ID` / `VENLY_CLIENT_SECRET`. Allow-listed writes then
   execute against that QA/staging tenant. The flag is separate from
   `VENLY_ENV` on purpose: existing sessions already run with `VENLY_ENV=qa`
   or `staging` for reads, and the environment alone never arms a write.
3. **Everything else.** Reads only. Production writes refuse with or
   without the flag, and `prepare_decision` plus `quote_x402_payment` stay
   mock-only on every plane.

Sandbox writes use test funds only; on QA, stablecoin legs settle on Base
Sepolia testnet (observed); staging uses the test network configured for
your tenant; fiat rails are simulated; no real money moves. Enable
the profile only on a tenant and rails the service owners confirmed are
test-only.

Every write/prepare tool refuses, before any client access:

1. **any credential-shaped parameter** – argument keys that name a secret,
   API key, token, password or private key at any depth, and argument values
   shaped like one (Bearer header, JWT, prefixed API key, PEM block), are
   refused outright. Credentials never belong in tool arguments.
2. **any unexpected parameter** – tool schemas are loose objects, so a field
   the tool does not document reaches the gate and refuses, instead of being
   stripped by schema validation and silently dropped.
3. **any base-URL override** – `VENLY_FINANCE_BASE_URL`,
   `VENLY_FUNDFLOW_BASE_URL` or `VENLY_TOKEN_URL` set refuses writes on
   every plane. The sandbox-write profile pins the QA/staging destinations;
   an ambiguous target is refused rather than guessed at.
4. **a missing idempotencyKey, in the sandbox-write profile only** – writes
   the API deduplicates (`create_virtual_bank_account`,
   `create_fiat_transfer`, `create_crypto_transfer`,
   `create_payment_session`, `request_payout`) require a caller-supplied
   key. Supply one stable key per instruction and reuse it on every retry,
   so a retry after a lost response returns the original record. Mock keeps
   minting a key when the caller omits one.

The default plane is proven per tool by `test/sandbox-boundary.test.ts` and
the sandbox-write profile per tool by `test/sandbox-write-profile.test.ts`.
Every mutation result reports the environment that executed in its `mode`
and `environment` fields (`mock`, `qa` or `staging`). Reads are unaffected.

Other invariants:

- Credentials are read from env, never logged, never returned in tool output.
- No tool broadens an allowlist, changes credentials, or deletes production data.
- Four-eyes approval semantics are preserved. The Fundflow API enforces that an
  identity cannot approve a request it created; this server surfaces that state,
  it does not bypass it. `approve_ramp_request` / `reject_ramp_request` carry the
  optimistic-locking `version` (read it from `get_ramp_request`).

## Install, build, test

```bash
npm install
npm run build     # tsc -> dist/, entry dist/index.js
npm test          # node:test via tsx, mocked client, no network
```

## Run

The fastest path once published to npm - one line in any MCP client config:

```json
{
  "mcpServers": {
    "venly-finance": {
      "command": "npx",
      "args": ["-y", "@venlyfinance/settlement-mcp"]
    }
  }
}
```

Or from a clone:

```bash
node dist/index.js
```

The server speaks MCP over stdio. On start it logs to stderr which plane
write/prepare tools run on in this environment: mock fixtures, the opted-in
sandbox-write profile, or refusal (stdout is the MCP channel, no credentials
are logged).

MCP client config example:

```json
{
  "mcpServers": {
    "venly-finance": {
      "command": "node",
      "args": ["/absolute/path/to/settlement-mcp/dist/index.js"],
      "env": {
        "VENLY_ENV": "staging",
        "VENLY_FINANCE_BASE_URL": "https://api-staging.venlyfinance.com/v1",
        "VENLY_FUNDFLOW_BASE_URL": "https://api-fundflow-staging.venly.io"
      }
    }
  }
}
```

## Point it at sandbox

Defaults already point at STAGING so an accidental run never touches production.
Override via env:

| Env var | Default (staging) |
|---|---|
| `VENLY_ENV` | Defaults to `mock` (since 0.3.0): an unconfigured server never points at real infrastructure. Set `qa`, `staging` or `production` explicitly |
| `VENLY_MCP_SANDBOX_WRITES` | unset: sandbox writes off. Set `true` with `VENLY_ENV=qa` or `staging` and dedicated tenant test credentials to enable the sandbox-write profile. Never enables production |
| `VENLY_FINANCE_BASE_URL` | `https://api-staging.venlyfinance.com/v1` (setting any base-URL override refuses writes) |
| `VENLY_FUNDFLOW_BASE_URL` | `https://api-fundflow-staging.venly.io` (setting any base-URL override refuses writes) |
| `VENLY_TOKEN_URL` | `https://login-staging.venly.io/auth/realms/VenlyFinance/protocol/openid-connect/token` (staging; use `login.venly.io` for production) |
| `VENLY_CLIENT_ID` | unset (reads need it outside mock; the sandbox-write profile needs it too) |
| `VENLY_CLIENT_SECRET` | unset |

Without `VENLY_MCP_SANDBOX_WRITES=true`, credentials enable the read tier
only: write/prepare tools refuse any non-mock base URL regardless of
credentials or `confirm`. With the flag on QA or staging, allow-listed
writes execute against that test tenant (see the safety model above).

Sandbox-write config, for a client that reads `mcpServers`:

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

Use dedicated tenant test credentials, never production credentials.
Sandbox writes use test funds only; on QA, stablecoin legs settle on Base
Sepolia testnet (observed); staging uses the test network configured for
your tenant; fiat rails are simulated; no real money moves.

Fundflow also exposes a QA sandbox (`https://api-fundflow-qa.venly.io`). If your
tenant uses different endpoints, override them via the env vars above for
reads. Writes refuse while any override is set, because the sandbox-write
profile pins the QA/staging destinations.

## Safe staging smoke

Build the server and verify its complete discovery surface, credentialled staging
reads, and fail-closed write gate without mutating staging:

```bash
VENLY_CLIENT_ID=... VENLY_CLIENT_SECRET=... npm run smoke:staging
```

The command starts the MCP with `VENLY_ENV=staging`, verifies the discovery
surface against the exact tool/resource/prompt inventory pinned in the smoke
script itself, then reads parties, accounts, and reference data. It closes by
submitting one confirmed `create_party` request and requires it to be REFUSED
with the sandbox-boundary message – the write guarantee observed from the
outside. Output contains counts and status only – not party/account payloads,
credentials, or tokens.

## Production writes: not from this server

There is no way to execute a production mutation through this MCP – no flag,
no confirm argument, no credential set opens one. Sandbox writes reach
QA/staging test tenants only, under the opt-in profile above. When your app
is ready for production mutations, implement them in your own reviewed
integration over [`@venlyfinance/sdk`](../), behind your own review-and-confirm
ceremony.

## x402 position

The machine-to-machine agent-payments rail is consolidating on x402 (Cloudflare
plus the Coinbase x402 Foundation). Venly's stance,
in the two authority models above: business-judgment decisions stay
maker/checker (the agent prepares, the human's click is the mutation), while
x402 is delegated payment authority – the payer's own pre-authorized spend.
In the mock sandbox, `quote_x402_payment` returns an HTTP-402-shaped JSON
stub (`mode: "stub"`). It returns no quote reference, executes no payment and
moves no funds. The `agent-payment` journey blueprint still describes an
earlier quote-and-pay sequence that this tool does not support; see
[x402 tools](#3-x402-tools-the-agent-payment-rail). This server does not ship a
production x402 settlement engine; that needs a facilitator decision and live
rails, and per the sandbox boundary it would live in your own integration,
not this server.

## Skills pack

MCP-consumable workflow docs under `skills/`:

- `reconcile-by-reference-code.md`
- `four-eyes-approval.md`
- `stage-and-confirm-transfer.md`
- `payment-session-lifecycle.md`
- `x402-quote-walkthrough.md`
- `build-international-account.md`
- `mock-to-staging.md`

## Layout

```
settlement-mcp/
  package.json
  tsconfig.json
  README.md
  src/
    index.ts              entry, stdio transport
    server.ts             createServer(client, env), registers all tiers
    constants.ts
    types.ts              Generated SDK aliases + MCP-owned compatibility types
    safety.ts             the write gate (mock default, opt-in sandbox-write profile, refusal rules)
    reconcile.ts          pure reconciliation logic
    resources.ts          capability, safety and workflow resources
    prompts.ts            build_international_account prompt
    results.ts            text + structured output and error redaction
    verify-cli.ts         runtime-contract profiles, checks and CLI
    staging-smoke.ts      safe discovery/read/refusal staging verification
    client/
      sdk-client.ts       Adapter over @venlyfinance/sdk
    tools/
      read-tools.ts       tier 1
      write-tools.ts      tier 2 (gated per tool; sandbox-write allow-list)
      x402-tools.ts       tier 3 (stub quote only; executes no payment and moves no funds)
  skills/
    reconcile-by-reference-code.md
    four-eyes-approval.md
    stage-and-confirm-transfer.md
    payment-session-lifecycle.md
    x402-quote-walkthrough.md
    build-international-account.md
    mock-to-staging.md
  test/
    helpers.ts            in-memory MCP harness + mock client
    read-tools.test.ts
    write-tools.test.ts   mock executions and wire shapes
    sandbox-boundary.test.ts  the default plane, refused per tool
    sandbox-write-profile.test.ts  the opt-in profile, per tool
    reconcile.test.ts
    x402.test.ts
```
