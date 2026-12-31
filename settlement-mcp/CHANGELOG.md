# Changelog

## 0.13.0 – 2026-12-31

- **Opt-in sandbox-write profile.** Mock stays the default. With
  `VENLY_ENV=qa` or `staging`, `VENLY_MCP_SANDBOX_WRITES=true` and dedicated
  tenant test credentials, allow-listed writes execute against that QA/staging
  tenant and report the real environment in the result. The environment alone
  never enables writes, production refuses with or without the flag, and
  `prepare_decision` plus `quote_x402_payment` stay mock-only. Writes the API
  deduplicates require a caller-supplied `idempotencyKey` in this profile.
  Tool schemas are now loose objects, so credential-shaped or unexpected
  parameters refuse at the gate instead of being stripped by validation. Sandbox writes use test funds only; on QA, stablecoin legs settle on Base Sepolia testnet (observed); staging uses the test network configured for your tenant; fiat rails are simulated; no real money moves.
- Updated README, prompts and packaged skills to describe the opt-in sandbox-write profile and correct the x402 stub documentation.

## 0.12.1 – 2026-12-22

- Ready for the official MCP Registry as `io.github.Venly/settlement-mcp`: adds the
  `mcpName` field the registry uses to verify npm ownership, and a `server.json`
  describing the package, its stdio transport and its environment variables. No
  runtime change.

## 0.12.0 – 2026-12-22

- **`register_payout_bank_account` collects what the API requires.** `label`, `bankName`
  and `bankAddress` are now mandatory, and `beneficiaryPhoneNumber` is accepted. Without
  them a registration that worked in the sandbox was refused by the API. Only the details
  of the chosen rail are sent.
- Blueprints pin `@venlyfinance/sdk` 0.9 and `@venlyfinance/react` 0.7. Generated apps on
  0.8 lose the ID of every payout they create.
- Runs on `@venlyfinance/sdk` 0.8.2 or 0.9.
- Uses zod 4 and current dependency patches; `npm audit` reports nothing in what ships.

## 0.11.0 – 2026-09-18

- The builder prompt and the staging-smoke banner no longer describe a dry run. There is
  none: outside mock every write and prepare tool refuses a non-mock target at the sandbox
  boundary, which is what the prompt now says and what the smoke check has verified since
  0.9.0. Guidance only; no runtime change.
- **`reconcile_by_reference_code` counts a repeated bank event once.** Rows that
  repeat a `bankTransactionId` with the same amount and currency are dropped before
  anything is counted and reported under a new `duplicates` field (`removed`,
  `bankTransactionIds`); the note says so. Rows that share an id but differ in amount
  or currency make the call refuse with an error naming the id, since neither can be
  taken as the real event, and no row in that call is matched. Ids are compared
  exactly, the first occurrence is kept. Rows without a `bankTransactionId` are never
  deduplicated.
  Additive: single-currency, duplicate-free calls return the same totals as before.

## 0.10.0 – 2026-09-18

- **BREAKING (response shape): `reconcile_by_reference_code` no longer returns a
  scalar `totalAmount` or a top-level `currency`.** The result carries `totals`,
  one `{ currency, amount }` per currency among the matched transactions, and
  `mixedCurrency`, true when more than one currency matched. Amounts in different
  currencies are never added together: there is no conversion contract, so a
  single number had no defined meaning. A single-currency match yields a
  one-element `totals` array. The note names each currency's amount separately.
  Before this change, `totalAmount` summed the matched amounts regardless of currency
  and labelled the sum with one `currency` (the vIBAN's, or the first matched
  transaction's), so a match spanning two currencies was reported as one number in
  one currency. Migration: where you read `totalAmount` and `currency`, check
  `mixedCurrency` first, then read `totals[0].amount` and `totals[0].currency` for
  the single-currency case.

## 0.9.0 – 2026-08-24

- **The sandbox boundary is enforced in code.** Every write/prepare tool
  refuses any non-sandbox base URL and any credential-shaped parameter
  (named secrets, Bearer/JWT/prefixed keys, PEM, raw 32-byte private keys) –
  one refusal test per tool. The former live-arming path (confirm + env +
  credentials) is removed entirely; the retained `confirm` argument is
  call-shape compatibility only.
- **`prepare_decision`.** An agent prepares a decision (proposal, reason,
  evidence refs) against a verification, reconciliation or payout-exception
  record; the draft is stored on the mock sandbox, never applies anything,
  and the human decides through the console's unchanged ceremony.
- **`agent-payment` journey blueprint.** The runnable x402 sequence: quote →
  `payment_required` envelope → transfer carrying the quoted reference →
  activity + event trail + ledger verification.
- The runtime `@venlyfinance/sdk` dependency moves to `^0.8.0` (decision-draft
  surface).

## 0.8.0 – 2026-08-22

- The runtime `@venlyfinance/sdk` dependency moves to `^0.7.0`, so the server's own
  data plane matches the world its blueprints describe (0.7.1 and earlier installed a
  0.5.x sdk at runtime).
- The `send` journey blueprint is rewritten for the one-door send surface: recipient-object
  fork (platform directory · saved payout recipients · own bank account), step-up
  confirmation on every money confirm, and the forbidden-to-invent list (fee row, "No fee"
  claim, ETA, pre-create rate, named stages beyond the status enum, any external-wallet
  surface).
- New `console-webhooks` journey blueprint; the operator-console blueprints
  (`console-review-queue`, `console-decision-detail`, `console-pricing-config`,
  `console-simulator`) now name their shipped registry blocks instead of empty arrays.

## 0.7.1 – 2026-08-21

- Republish so the packaged blueprints carry the corrected npm ranges for
  `@venlyfinance/react` (`^0.5.0`) and `@venlyfinance/sdk` (`^0.6.0`). The
  0.7.0 tarball was cut before that fix landed, so its blueprints told agents
  to install ranges that never reach the versions the registry blocks import.
  No behaviour change beyond the stamped ranges.

## 0.7.0 – 2026-08-19

The MCP now pushes a machine-checkable runtime contract instead of relying on
agents to discover composition guidance through optional pull surfaces.

- The initialize response carries server instructions that establish
  `@venlyfinance/react` hooks and flow machines as the browser data plane,
  `@venlyfinance/sdk` as the server data plane, and the shadcn registry as the
  UI installation path.
- Every `get_journey_blueprint` response keeps its prose blueprint and adds the
  same `runtime_contract` as fenced JSON and `structuredContent`: exact registry
  dependencies, qualified hook imports, provider configuration, forbidden
  hand-rolled patterns, install commands, and completion gates.
- New deterministic `verify` CLI and `verify_runtime_contract` MCP tool with
  auto-detected `direct-sdk` and `backend-proxy` profiles. Exit codes match the
  `review` CLI (0 clean, 1 on errors, 2 on usage/no-match), and
  `venly-allow:<rule-id>` suppressions work on verifier findings.
- Money-route-without-SDK, in-memory-money-store, and direct-profile missing
  React checks remain warning-only pending a false-positive-boundary ruling.
- Requires `@venlyfinance/sdk` ^0.5.0.

## 0.3.0 – 2026-08-04

Wording-is-the-safety-surface release. An outside integrator audit (2026-08-04) found the server's words disagreeing with its behavior in three
places; all fixed, plus the SDK under the mock now teaches the documented
lifecycle (see @venlyfinance/sdk 0.2.0).

### Changed

- **Default environment is `mock`** (was `staging`). A mock-first product must
  not point at real infrastructure when unconfigured. Set `VENLY_ENV=staging`
  or `production` explicitly for real calls; the safety resource and README
  say so.
- **State-accurate startup banner.** Mock: "writes execute against local
  fixtures - no network, no credentials, nothing real". Staging/production
  disarmed: "mutations return dry-run previews". Armed: "confirmed writes hit
  the live API". No more "DISARMED" next to a write that visibly executes.
- **Explicit `dryRun: true|false` on every mutation result** - agents no longer
  infer persistence from `mode`.
- **`reconcile_by_reference_code` reads real remittance text**: matching is
  case- and separator-insensitive, transactions match by containment
  ("invoice ref abc 123 ty" finds REF-ABC-123), and codes under 4 alphanumeric
  characters are refused.
- **Receiver XOR enforced**: `create_fiat_transfer` / `create_crypto_transfer`
  reject a transfer with zero or two receivers (exactly one of
  `receiverAccountId` / `receiverExternalId`), stated in the tool schema.
- Requires `@venlyfinance/sdk` ^0.2.0: in mock mode, created parties/accounts
  start verification-pending (`mock.advanceVerification`), transfers start
  `PENDING` (`mock.advanceTransfer`), and request bodies are spec-validated.

### Deprecated

- **`stage_transfer`** is now plainly marked deprecated (legacy alias of
  `create_fiat_transfer`); it will be removed in 0.4.0.

## 0.2.0 – 2026-08-03

The Settlement MCP becomes the SDK-backed **Venly Finance MCP** builder while retaining
its package name and compatibility binary throughout the 0.x line.

### Added

- 23 atomic read, write, reconciliation, and quote tools covering the first
  international-account builder journey.
- Explicit `mock`, `staging`, and `production` environments with synthetic mock writes
  and a separate production-write flag.
- Discoverable capability, safety, international-account, and mock-to-staging
  resources.
- The `build_international_account` MCP prompt and matching portable workflow skills.
- Machine-readable structured tool results with credential and token redaction.
- `createServer` refuses to start when an injected client declares an environment that
  disagrees with `VENLY_ENV`: the mock gate auto-arms writes, so the two must never
  diverge.
- A zero-network golden journey covering party, account, wallet, EUR receiving account,
  transfer, history, and reconciliation behavior.
- Compile-time assertions that MCP payload types remain exact aliases of the generated
  Finance and Fundflow SDK contracts.

### Changed

- Finance and Fundflow execution now uses `@venlyfinance/sdk`; the duplicate HTTP,
  OAuth, retry, and hand-written API type implementation was removed.
- `venly-finance-mcp` is the preferred binary. `venly-settlement-mcp` remains an alias
  to the same server.
- The minimum Node.js version is 20.
- The official MCP SDK is upgraded to 1.30.0 and resolves Hono 2.0.12.

### Deprecated

- `stage_transfer` remains available for 0.x compatibility but normalizes its legacy
  fields into the current Finance transfer contract. Its dry-run now previews the exact
  normalized request a live call sends, a caller-supplied idempotency key survives
  normalization, and the retired `cryptocurrency` field is rejected with guidance
  instead of silently dropped. New integrations should use `create_fiat_transfer`.

### Safety and product boundaries

- Live writes remain dry-run unless confirmation, credentials, and the environment
  flags are present; production requires an additional explicit flag.
- Creating a party does not complete KYC/KYB. Live EUR receiving-account provisioning
  requires an eligible verified account.
- The MCP does not imply universal bank-account coverage, a bank charter, card issuing,
  external-bank payouts, or autonomous production money movement.

### Security

- Runtime dependency audits report zero findings after the MCP SDK/Hono upgrade.

## 0.4.0 – 2026-08-07

Frontend toolset: the judgment layer for interface assembly.

- `get_journey_blueprint` – screen inventory, required states, registry items and binding hooks for eight money-product journeys.
- `review_screen` – deterministic design audit (raw colours, hyphen-minus amounts, success styling on cancelled steps, masked review values, zebra striping, off-token shadows, gradients, colour-only state). Findings, not a score.
- `venly://frontend/agents` resource – composition rules plus the @venlyfinance shadcn-registry wiring (delivery of UI source rides the registry standard; these tools carry what a registry cannot).
- `build_international_account` prompt now assembles the interface from the registry and gates every screen on `review_screen`.

### Removed

- **`stage_transfer`**, as promised in 0.3.0's deprecation: use `create_fiat_transfer`, whose inputs match the OpenAPI contract directly. The skills pack is updated accordingly.

## 0.4.1 – 2026-08-07

- `venly://frontend/agents` now carries the full cold-start recipe, learned from a fresh-agent build run: Tailwind + path-alias prerequisites before `shadcn init`, the non-interactive `-y -b radix -p nova` flags, that blocks land under `components/venly/` at the project root (relative imports, not the `@/` alias), that `shadcn add` auto-installs the npm dependencies, and the `.js`-extension bundler note.

## 0.5.0 – 2026-08-14 (backfill; published 2026-08-15)

Entry added retroactively in 0.6.0 – the publish predates it.

- Nine payout tools over the re-vendored finance contract (payouts, payout routes +
  ownership proof, party payout bank accounts), fail-closed writes.
- Corrected capabilities text; react/ui alignment with the 0.4.0 SDK line.

## 0.6.0 – 2026-08-18

`review_screen` grows teeth: five new rule classes, a suppression hatch, and a CI-runnable command.

- New error rules: `invented-timing-claim` (copy promising durations, settlement windows
  or custody behaviour no API in this stack returns), `intl-currency-crypto`
  (`Intl.NumberFormat` + `style:"currency"` + a crypto code throws `RangeError` at render;
  a variable-fed `currency:` in the same call is a warn), `required-rendered-optional`
  (the payment reference labelled "(not required)"), `parity-fixture` (seeded 1:1
  exchange rates).
- New warn rules: `blueprint-state-missing` (pass the new optional `journey` argument to
  `review_screen` and the audit lists blueprint-named states not found in the source) and
  `round-number-coincidence` (three or more `x.00` amounts seeded in one source).
- Suppression hatch on every rule, old and new: `venly-allow:<rule-id>` on the offending
  line or the line above drops the finding silently.
- Copy-judging rules skip comment lines – a comment documenting a rule must not trip it.
- Findings now carry a 1-based `line`.
- New `review` CLI over the same audit: `npx @venlyfinance/settlement-mcp review "src/**/*.tsx"`
  exits 1 on any error-severity finding (0 otherwise, 2 on usage errors/no matches), with
  self-expanded globs and zero dependencies. Added a `settlement-mcp` bin alias so the
  npx form resolves under npm's unscoped-name rule. This repo's CI now runs the command
  over its own registry and example sources.
