# Skill: Stage and confirm a transfer

Create an account-to-account transfer in the mock sandbox and track its status.

## When to use

An operator needs to move funds from a sender account to a receiver in the
sandbox world (a demo, a test, an agent-driven run).

## Tools

- `get_account` (read)
- `create_fiat_transfer` (write, mock by default; QA/staging only with the opt-in sandbox-write profile)
- `get_transfer` (read)

## Steps

1. `get_account` for the `senderAccountId` to confirm it is active.
2. Call `create_fiat_transfer` with `senderAccountId`, exactly one of
   `receiverAccountId` / `receiverExternalId`, `currency`, `amount`, and
   optionally `description` and `merchantReference`.
3. The transfer executes against the mock fixtures by default and returns the
   created record (status `PENDING`). Without the opt-in flag, the tool refuses
   any non-sandbox base URL in code. Mock is the default. The opt-in sandbox-write profile (VENLY_ENV=qa or staging plus VENLY_MCP_SANDBOX_WRITES=true plus dedicated tenant test credentials) can execute this write against that QA/staging tenant. The environment alone never enables writes, and production always refuses. Sandbox writes use test funds only; on QA, stablecoin legs settle on Base Sepolia testnet (observed); staging uses the test network configured for your tenant; fiat rails are simulated; no real money moves.
   Production writes belong to your own reviewed integration over
   `@venlyfinance/sdk`.
4. Use `get_transfer` with the returned account and transfer id to track status.

## Notes

- Supply a stable `idempotencyKey` when you want a retried call to replay the
  same record instead of creating a second one.
- In a live integration, keep the stage-then-confirm ceremony in YOUR app:
  render the exact request for review before executing it.
