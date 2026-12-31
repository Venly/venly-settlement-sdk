# Skill: Inspect the x402 quote stub (sandbox)

Call `quote_x402_payment` in mock mode to see an HTTP-402-shaped quote for a
settlement action. The tool is a stub. In both mock mode and any other mode, it
never executes a payment, calls a facilitator or moves funds.

## Tools

- `quote_x402_payment`: returns the stub quote in mock mode and refuses outside mock mode.
- `get_reference_data`: read chains and currencies for context.

## Steps

1. Call `quote_x402_payment` with `action`, `amount` (a decimal string, for
   example `"10"`) and `payTo`. Optional inputs are `asset` (default `USDC`),
   `chain` (default `base`), `resource` and `description`.
2. Read the returned JSON:
   - `mode`: always `"stub"`.
   - `httpStatus`: `402`. This is a field in the JSON result.
   - `error`: `"payment_required"`.
   - `x402Version` and `action`.
   - `accepts`: a list of payment options. Each has `scheme`, `network`,
     `asset`, `assetAddress` (when known), `maxAmountRequired` (the amount),
     `payTo`, `resource`, `description`, `mimeType` and `maxTimeoutSeconds`.
   - `note`: states that no payment was executed.
3. Optionally compare `accepts[0].network` and `accepts[0].asset` with
   `get_reference_data`.
4. Stop and explain the stub. It returns no quote reference and cannot be paid.

## Separate mock transfers

If you want to try a transfer separately, `create_fiat_transfer` and
`create_crypto_transfer` can create mock transfers. You may choose your own
`merchantReference` for one of those transfers. That transfer does not pay or
settle the x402 stub. Inspect events and verify the ledger with the SDK mock
controls `simulations.events` and `simulations.ledger.verify()`; these are not
MCP tools.

The current `agent-payment` blueprint returned by `get_journey_blueprint`
still describes a quote-and-pay sequence and asks for a quoted reference in
`merchantReference`. The quote has no such reference. Do not invent one or
treat a mock transfer as payment of the quote.

## Notes

- This tool runs only in the mock sandbox. Live x402 settlement requires a
  facilitator decision and live rails, both outside this server.
- In the x402 protocol, a server answers `402 Payment Required`; the payer
  signs (EIP-3009/Permit2 style) and a facilitator submits on-chain.
