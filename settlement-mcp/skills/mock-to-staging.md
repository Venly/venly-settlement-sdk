# Move a Venly Finance build from mock to staging

1. Keep the working mock flow and its visible environment label.
2. Set `VENLY_ENV=staging` and provide client credentials through server-side secret
   storage.
3. Confirm enabled custody model, chains, assets and regulated-partner coverage.
4. Use a documented KYC-verified staging account before provisioning a EUR vIBAN.
5. Run read-only smoke checks through the MCP. Without the opt-in flag, its
   write/prepare tools refuse on staging in code, so reads prove the credentials
   work with no write risk.
6. Optional: rehearse writes against the staging test tenant from the agent.
   Add `VENLY_MCP_SANDBOX_WRITES=true` and use dedicated tenant test credentials.
   Allow-listed writes then execute on staging and report `environment: "staging"`.
   Sandbox writes use test funds only; on QA, stablecoin legs settle on Base
   Sepolia testnet (observed); staging uses the test network configured for
   your tenant; fiat rails are simulated; no real money moves. `prepare_decision` and
   `quote_x402_payment` stay mock-only. Supply a stable `idempotencyKey` for every
   transfer, vIBAN, payment session and payout, and reuse it on retries.
7. Implement production mutations in your own reviewed integration over
   `@venlyfinance/sdk`, behind your own review-and-confirm ceremony. This MCP
   never writes to production.
8. Never fall back implicitly to mock when staging authentication or capability checks
   fail.
