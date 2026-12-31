import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

interface StaticResource {
  name: string;
  uri: string;
  title: string;
  description: string;
  text: string;
}

const RESOURCES: StaticResource[] = [
  {
    name: "venly-finance-capabilities",
    uri: "venly://capabilities",
    title: "Venly Finance capabilities",
    description: "Contract-backed builder capabilities and explicit product boundaries.",
    text: `# Venly Finance capabilities

Venly Finance provides financial infrastructure through several regulated partners. The public Finance contract exposes:

- individual and organisation party records with KYC/KYB state;
- accounts with an auto-provisioned wallet;
- wallet balances split into total, available and reserved token amounts;
- EUR SEPA virtual bank accounts with IBAN, BIC and reconciliation reference code;
- fiat-to-crypto payment sessions;
- account-to-account fiat-denominated and crypto-denominated transfers;
- payment-request authorization, settlement and reversal primitives;
- third-party payouts (contract 1.3.0): beneficiary bank accounts registered per party (SEPA and US ACH, masked details), payout routes activated by wallet-ownership proof, and payouts with a full lifecycle (REQUESTED through COMPLETED, REJECTED, FAILED or RETURNED, failures carrying a reason);
- Fundflow on/off-ramp workflows with four-eyes approval.

Current boundaries:

- EUR SEPA and USD ACH are the documented virtual-bank-account types. Do not infer global bank-account coverage.
- Creating a party does not complete KYC/KYB. Live virtual-bank-account provisioning requires a VERIFIED account.
- The payout surface is on the QA contract (Finance API 1.3.0); production may trail it. Verify against the environment you target.
- Card issuing is not exposed by the current Finance OpenAPI contract.
- A bank charter and deposit insurance are not supplied or implied by this MCP.
- Production x402 settlement is not implemented; the x402 tool is a quote-only stub.
`,
  },
  {
    name: "venly-finance-safety",
    uri: "venly://safety",
    title: "Venly Finance safety model",
    description: "Environment, write, compliance and secret-handling rules.",
    text: `# Venly Finance MCP safety

- Write and prepare tools run on two planes. Mock is the default: synthetic SDK fixtures, no credentials and no network. The sandbox-write profile is opt-in: VENLY_ENV=qa or staging plus VENLY_MCP_SANDBOX_WRITES=true plus dedicated tenant test credentials. Only then do allow-listed writes execute against QA or staging.
- The environment alone never arms writes. Without VENLY_MCP_SANDBOX_WRITES=true, QA, staging and production credentials enable READS only, so existing read sessions never start writing.
- Production writes refuse with or without the flag. prepare_decision and quote_x402_payment stay mock-only on every plane.
- Outside the sandbox-write profile, every write/prepare tool refuses any non-sandbox base URL and any credential-shaped parameter before building a request - enforced in code with a test per tool, not a policy note. On every plane, credential-shaped or unexpected parameters refuse, and base-URL overrides (VENLY_FINANCE_BASE_URL, VENLY_FUNDFLOW_BASE_URL, VENLY_TOKEN_URL) refuse writes, because the profile pins the QA/staging destinations.
- Sandbox writes run on Venly Finance QA/staging with test funds. Stablecoin legs settle on Base Sepolia testnet, so transfers produce real on-chain testnet transactions. Fiat rails are simulated. No real money moves.
- Set VENLY_ENV explicitly to mock, qa, staging or production. An absent value defaults to mock (since 0.3.0), so an unconfigured server never points at real infrastructure.
- Every mutation result reports the environment that executed in its mode and environment fields: mock, qa or staging.
- There is no implicit fallback from staging or production to mock.
- In the sandbox-write profile, writes the API deduplicates require a caller-supplied idempotencyKey. Supply one stable key per instruction and reuse it on every retry. Mock mints a key when the caller omits one.
- Fundflow approvals retain four-eyes and optimistic-locking rules.
- Creating a party does not mean KYC/KYB has passed. A live virtual bank account requires KYC status VERIFIED.
- Keep Venly credentials and access tokens server-side. Never place them in browser code, tool arguments, tool output or logs.
- Never move from mock to staging/production without an explicit user decision. Enable the sandbox-write profile only on a tenant and rails the service owners confirmed are test-only.
`,
  },
  {
    name: "international-account-workflow",
    uri: "venly://workflows/international-account",
    title: "International account golden workflow",
    description: "Atomic tool order for an international-account reference experience.",
    text: `# International account workflow

Start with VENLY_ENV=mock.

1. Call get_reference_data to inspect supported chains and assets.
2. Call create_party for an INDIVIDUAL or ORGANISATION. Treat returned KYC/KYB state as a state, not an approval.
3. Call create_account with the party ID and selected chain. The Finance API auto-provisions the account wallet.
4. Call list_wallets and display returned total, available and reserved token balances.
5. Call create_virtual_bank_account for EUR -> USDC. In live environments this requires a VERIFIED account.
6. Call get_virtual_bank_account to display IBAN/BIC/referenceCode where returned.
7. Call create_fiat_transfer or create_crypto_transfer using one stable idempotency key.
8. Call list_transfers/get_transfer to display status.
9. Use reconcile_by_reference_code when observed incoming bank transactions are available.

Do not collapse this workflow into an autonomous mega-tool. Each mutation remains visible, inspectable and separately confirmed outside mock mode.
`,
  },
  {
    name: "mock-to-staging-workflow",
    uri: "venly://workflows/mock-to-staging",
    title: "Mock-to-staging transition",
    description: "Configuration and compliance checklist for leaving simulation.",
    text: `# Mock to staging

Application business logic should continue to use @venlyfinance/sdk on the server side.

1. Keep the mock experience working and visibly labelled.
2. Set VENLY_ENV=staging and provide the VENLY_CLIENT_ID/VENLY_CLIENT_SECRET credentials through server-side secret storage.
3. Confirm the tenant's custody model, enabled chains/assets and regulated-partner coverage.
4. Use a documented VERIFIED test party/account before provisioning a live EUR virtual bank account.
5. Run read-only smoke checks through this MCP. Without the opt-in flag its write tools refuse on staging, so reads prove the credentials work with no write risk.
6. To rehearse writes against the staging tenant from the agent, add VENLY_MCP_SANDBOX_WRITES=true with dedicated tenant test credentials. Allow-listed writes then execute on staging and report environment=staging. prepare_decision and quote_x402_payment stay mock-only, and production stays refused. Sandbox writes run on Venly Finance QA/staging with test funds: stablecoin legs settle on Base Sepolia testnet (real on-chain testnet transactions), fiat rails are simulated, and no real money moves.
7. Implement production mutations in your own reviewed integration over @venlyfinance/sdk, behind your own review and confirmation ceremony. This MCP never writes to production.

There is no implicit fallback to mock. Authentication or capability failures must remain visible rather than returning synthetic data.
`,
  },
];

export function registerBuilderResources(server: McpServer): void {
  for (const resource of RESOURCES) {
    server.registerResource(
      resource.name,
      resource.uri,
      {
        title: resource.title,
        description: resource.description,
        mimeType: "text/markdown",
      },
      async () => ({
        contents: [
          {
            uri: resource.uri,
            mimeType: "text/markdown",
            text: resource.text,
          },
        ],
      }),
    );
  }
}
