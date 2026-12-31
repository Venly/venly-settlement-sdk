/**
 * Tier 2: WRITE/PREPARE tools. Gated in code, per tool (see safety.ts).
 *
 * Mock is the default plane: calls execute against local fixtures, zero
 * credentials, zero network. An operator can enable the sandbox-write
 * profile (VENLY_ENV=qa or staging, plus VENLY_MCP_SANDBOX_WRITES=true,
 * plus dedicated tenant test credentials) to execute the allow-listed
 * writes against QA/staging. Production refuses with or without the flag,
 * base-URL overrides refuse on every plane, and credential-shaped or
 * unexpected parameters refuse before any client access.
 * prepare_decision stays mock-only. Proven per tool by
 * test/sandbox-boundary.test.ts and test/sandbox-write-profile.test.ts.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { RegisterPayoutBankAccountInput, VenlyClient } from "../types.js";
import { resolveVenlyEnvironment } from "../constants.js";
import { refuseWrite, type EnvLike } from "../safety.js";
import { errorResult, jsonResult } from "../results.js";

function executionResult(result: unknown, env: EnvLike) {
  const environment = resolveVenlyEnvironment(env);
  return jsonResult({
    mode: environment,
    // Explicit on every mutation result: this call DID execute, against the
    // plane the environment names (mock fixtures, or the opted-in QA or
    // staging tenant).
    dryRun: false,
    environment,
    result,
  });
}

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

const SANDBOX_PROFILE_TEXT =
  "Runs in the mock sandbox, or against QA/staging when the operator enables the " +
  "sandbox-write profile (VENLY_MCP_SANDBOX_WRITES=true with dedicated tenant test " +
  "credentials). Refuses production and every other non-sandbox target.";

const confirmField = z
  .boolean()
  .default(false)
  .describe(
    "No effect: retained for call-shape compatibility. The sandbox-write profile is " +
      "armed by the operator env VENLY_MCP_SANDBOX_WRITES, never by this argument. " +
      "Unrelated to the react package's stage-then-confirm() flow, which is a UI " +
      "review ceremony, not an arming flag.",
  );

// Loose objects, so unknown fields reach the safety gate and refuse there
// instead of being stripped by schema validation and silently dropped.
const addressSchema = z
  .looseObject({
    addressLine1: z.string().optional(),
    addressLine2: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional(),
    postalCode: z.string().optional(),
    country: z.string().regex(/^[A-Z]{2}$/).optional(),
  })
  .optional();

const partySchema = z.looseObject({
  partyType: z.enum(["INDIVIDUAL", "ORGANISATION"]),
  externalId: z.string().optional(),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  name: z.string().optional(),
  vatNumber: z.string().optional(),
  address: addressSchema,
});

function partyValidationError(party: z.infer<typeof partySchema>): string | undefined {
  if (party.partyType === "INDIVIDUAL" && (!party.firstName || !party.lastName)) {
    return "INDIVIDUAL parties require firstName and lastName";
  }
  if (party.partyType === "ORGANISATION" && !party.name) {
    return "ORGANISATION parties require name";
  }
  return undefined;
}

export function registerWriteTools(
  server: McpServer,
  client: VenlyClient,
  env: EnvLike,
): void {
  const createPartyShape = {
    partyType: z.enum(["INDIVIDUAL", "ORGANISATION"]),
    externalId: z.string().optional(),
    firstName: z.string().optional(),
    lastName: z.string().optional(),
    name: z.string().optional(),
    vatNumber: z.string().optional(),
    address: addressSchema,
    confirm: confirmField,
  };
  server.registerTool(
    "create_party",
    {
      title: "Create a customer or organisation party",
      description:
        "Create a Finance party. This creates the party record; it does not complete KYC/KYB. " +
        SANDBOX_PROFILE_TEXT,
      inputSchema: z.looseObject(createPartyShape),
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) => {
      const refusal = refuseWrite("create_party", args, env, {
        allowedFields: Object.keys(createPartyShape),
      });
      if (refusal) return refusal;
      const { confirm: _confirm, ...party } = args;
      const validationError = partyValidationError(party);
      if (validationError) return errorResult(validationError);
      try {
        return executionResult(await client.createParty(party), env);
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  const createAccountShape = {
    externalId: z.string().min(1),
    name: z.string().optional(),
    chain: z.enum(["AVALANCHE", "BASE", "POLYGON"]),
    address: z.string().optional().describe("Required for SELF_CUSTODY tenants"),
    partyId: z.string().optional(),
    party: partySchema.optional(),
    confirm: confirmField,
  };
  server.registerTool(
    "create_account",
    {
      title: "Create an account and provision its wallet",
      description:
        "Create a Finance account. Venly auto-provisions its wallet on the selected chain. " +
        "Supply partyId or an inline party. " +
        SANDBOX_PROFILE_TEXT,
      inputSchema: z.looseObject(createAccountShape),
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) => {
      const refusal = refuseWrite("create_account", args, env, {
        allowedFields: Object.keys(createAccountShape),
      });
      if (refusal) return refusal;
      const { confirm: _confirm, ...body } = args;
      if (!body.partyId && !body.party) {
        return errorResult("create_account requires partyId or an inline party");
      }
      if (body.party) {
        const validationError = partyValidationError(body.party);
        if (validationError) return errorResult(validationError);
      }
      try {
        return executionResult(await client.createAccount(body), env);
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  const createVirtualBankAccountShape = {
    accountId: z.string(),
    name: z.string().min(1),
    inCurrency: z.literal("EUR"),
    targetCryptocurrency: z.enum(["USDC", "EURC", "USDT", "USDS"]),
    idempotencyKey: z
      .string()
      .min(1)
      .optional()
      .describe("Required in the sandbox-write profile; generated in mock when omitted"),
    confirm: confirmField,
  };
  server.registerTool(
    "create_virtual_bank_account",
    {
      title: "Create a EUR receiving account",
      description:
        "Provision a EUR SEPA virtual bank account and conversion target. The account must " +
        "have KYC status VERIFIED. " +
        SANDBOX_PROFILE_TEXT,
      inputSchema: z.looseObject(createVirtualBankAccountShape),
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) => {
      const refusal = refuseWrite("create_virtual_bank_account", args, env, {
        allowedFields: Object.keys(createVirtualBankAccountShape),
      });
      if (refusal) return refusal;
      const { accountId, confirm: _confirm, ...input } = args;
      const body = {
        ...input,
        idempotencyKey: input.idempotencyKey ?? crypto.randomUUID(),
      };
      try {
        return executionResult(await client.createVirtualBankAccount(accountId, body), env);
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  const createFiatTransferShape = {
    senderAccountId: z.string(),
    receiverAccountId: z
      .string()
      .optional()
      .describe("Receiver's Venly account id. Exactly one of receiverAccountId / receiverExternalId is required."),
    receiverExternalId: z
      .string()
      .optional()
      .describe("Receiver's integrator-assigned externalId. Exactly one of receiverAccountId / receiverExternalId is required."),
    currency: z.enum(["EUR", "GBP", "USD"]),
    amount: z.number(),
    description: z.string().optional(),
    merchantReference: z.string().optional(),
    idempotencyKey: z
      .string()
      .min(1)
      .optional()
      .describe("Required in the sandbox-write profile; generated in mock when omitted"),
    confirm: confirmField,
  };
  server.registerTool(
    "create_fiat_transfer",
    {
      title: "Create a fiat-denominated internal transfer",
      description:
        "Create an account-to-account transfer, using the current Finance OpenAPI fields. " +
        SANDBOX_PROFILE_TEXT,
      inputSchema: z.looseObject(createFiatTransferShape),
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) => {
      const refusal = refuseWrite("create_fiat_transfer", args, env, {
        allowedFields: Object.keys(createFiatTransferShape),
      });
      if (refusal) return refusal;
      const { senderAccountId, confirm: _confirm, ...input } = args;
      if (!input.receiverAccountId === !input.receiverExternalId) {
        return errorResult(
          "Provide exactly one of receiverAccountId or receiverExternalId - a transfer needs one receiver, addressed one way.",
        );
      }
      const body = {
        ...input,
        idempotencyKey: input.idempotencyKey ?? crypto.randomUUID(),
      };
      try {
        return executionResult(await client.createCurrentFiatTransfer(senderAccountId, body), env);
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  const createCryptoTransferShape = {
    senderAccountId: z.string(),
    receiverAccountId: z
      .string()
      .optional()
      .describe("Receiver's Venly account id. Exactly one of receiverAccountId / receiverExternalId is required."),
    receiverExternalId: z
      .string()
      .optional()
      .describe("Receiver's integrator-assigned externalId. Exactly one of receiverAccountId / receiverExternalId is required."),
    chain: z.enum(["AVALANCHE", "BASE", "POLYGON"]),
    asset: z.string().min(1),
    amount: z.number(),
    description: z.string().optional(),
    merchantReference: z.string().optional(),
    idempotencyKey: z
      .string()
      .min(1)
      .optional()
      .describe("Required in the sandbox-write profile; generated in mock when omitted"),
    confirm: confirmField,
  };
  server.registerTool(
    "create_crypto_transfer",
    {
      title: "Create a crypto-denominated internal transfer",
      description:
        "Create an account-to-account asset transfer, using the current Finance OpenAPI fields. " +
        SANDBOX_PROFILE_TEXT,
      inputSchema: z.looseObject(createCryptoTransferShape),
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) => {
      const refusal = refuseWrite("create_crypto_transfer", args, env, {
        allowedFields: Object.keys(createCryptoTransferShape),
      });
      if (refusal) return refusal;
      const { senderAccountId, confirm: _confirm, ...input } = args;
      if (!input.receiverAccountId === !input.receiverExternalId) {
        return errorResult(
          "Provide exactly one of receiverAccountId or receiverExternalId - a transfer needs one receiver, addressed one way.",
        );
      }
      const body = {
        ...input,
        idempotencyKey: input.idempotencyKey ?? crypto.randomUUID(),
      };
      try {
        return executionResult(await client.createCryptoTransfer(senderAccountId, body), env);
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  const approveRampRequestShape = {
    id: z.string().describe("Ramp request UUID"),
    version: z
      .number()
      .int()
      .describe("Current version (from get_ramp_request) for optimistic locking"),
    confirm: confirmField,
  };
  server.registerTool(
    "approve_ramp_request",
    {
      title: "Approve a ramp request",
      description:
        "Approve a ramp request through four-eyes (fundflow POST /v1/ramp-requests/{id}/approve). " +
        "Requires the current optimistic-locking version. The API enforces that an identity " +
        "cannot approve a request it created; this tool surfaces that state, it does not bypass it. " +
        SANDBOX_PROFILE_TEXT,
      inputSchema: z.looseObject(approveRampRequestShape),
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) => {
      const refusal = refuseWrite("approve_ramp_request", args, env, {
        allowedFields: Object.keys(approveRampRequestShape),
      });
      if (refusal) return refusal;
      try {
        return executionResult(await client.approveRampRequest(args.id, { version: args.version }), env);
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  const rejectRampRequestShape = {
    id: z.string().describe("Ramp request UUID"),
    version: z
      .number()
      .int()
      .describe("Current version (from get_ramp_request) for optimistic locking"),
    confirm: confirmField,
  };
  server.registerTool(
    "reject_ramp_request",
    {
      title: "Reject a ramp request",
      description:
        "Reject a ramp request (fundflow POST /v1/ramp-requests/{id}/reject). Requires the " +
        "current optimistic-locking version. " +
        SANDBOX_PROFILE_TEXT,
      inputSchema: z.looseObject(rejectRampRequestShape),
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) => {
      const refusal = refuseWrite("reject_ramp_request", args, env, {
        allowedFields: Object.keys(rejectRampRequestShape),
      });
      if (refusal) return refusal;
      try {
        return executionResult(await client.rejectRampRequest(args.id, { version: args.version }), env);
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  const createPaymentSessionShape = {
    accountId: z.string(),
    inAmount: z.string().describe("Decimal string, e.g. \"250.00\""),
    inCurrency: z.string().describe("e.g. EUR"),
    outCryptocurrency: z.string().describe("e.g. USDC"),
    callbackUrl: z.string().describe("Webhook URL notified on completion"),
    successRedirectUrl: z.string().optional(),
    failureRedirectUrl: z.string().optional(),
    externalRef: z.string().optional(),
    idempotencyKey: z
      .string()
      .optional()
      .describe("Required in the sandbox-write profile; generated in mock when omitted"),
    confirm: confirmField,
  };
  server.registerTool(
    "create_payment_session",
    {
      title: "Create a fiat-to-crypto payment session",
      description:
        "Create a hosted pay-in session (finance POST " +
        "/accounts/{accountId}/fiat-to-crypto/payment-sessions); redirect the payer to the " +
        "returned paymentUrl. " +
        SANDBOX_PROFILE_TEXT,
      inputSchema: z.looseObject(createPaymentSessionShape),
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) => {
      const refusal = refuseWrite("create_payment_session", args, env, {
        allowedFields: Object.keys(createPaymentSessionShape),
      });
      if (refusal) return refusal;
      const { accountId, confirm: _confirm, ...rest } = args;
      const body = {
        inAmount: rest.inAmount,
        inCurrency: rest.inCurrency,
        outCryptocurrency: rest.outCryptocurrency,
        callbackUrl: rest.callbackUrl,
        successRedirectUrl: rest.successRedirectUrl,
        failureRedirectUrl: rest.failureRedirectUrl,
        externalRef: rest.externalRef,
        idempotencyKey: rest.idempotencyKey ?? crypto.randomUUID(),
      };
      try {
        return executionResult(await client.createPayInSession(accountId, body), env);
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  const registerPayoutBankAccountShape = {
    partyId: z.string(),
    rail: z.enum(["SEPA", "US_ACH"]),
    fiatCurrency: z.string().min(3).max(3),
    label: z.string().min(1),
    accountHolderName: z.string().min(1),
    iban: z.string().optional().describe("SEPA rail"),
    bic: z.string().optional().describe("SEPA rail"),
    accountNumber: z.string().optional().describe("US_ACH rail"),
    abaRoutingNumber: z.string().optional().describe("US_ACH rail"),
    accountType: z.enum(["CHECKING", "SAVINGS"]).optional().describe("US_ACH rail"),
    bankName: z.string().min(1),
    bankAddress: z
      .looseObject({
        street1: z.string().min(1),
        city: z.string().min(1),
        region: z.string().min(1),
        postalCode: z.string().min(1),
        country: z.string().length(2).describe("ISO 3166-1 alpha-2"),
      })
      .describe("Address of the beneficiary's bank, not of the beneficiary"),
    beneficiaryPhoneNumber: z
      .string()
      .optional()
      .describe("Supply it: some destinations refuse a beneficiary without one, and the account cannot be edited"),
    confirm: confirmField,
  };
  server.registerTool(
    "register_payout_bank_account",
    {
      title: "Register a beneficiary bank account",
      description:
        "Register a payout (beneficiary) bank account on a party (finance POST " +
        "/v1/parties/{partyId}/payout-bank-accounts). The account starts PENDING; an operator " +
        "activates it before it can back a payout route. Rail details come back masked. " +
        SANDBOX_PROFILE_TEXT,
      inputSchema: z.looseObject(registerPayoutBankAccountShape),
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) => {
      const refusal = refuseWrite("register_payout_bank_account", args, env, {
        allowedFields: Object.keys(registerPayoutBankAccountShape),
      });
      if (refusal) return refusal;
      const { partyId, confirm: _confirm, iban, bic, accountNumber, abaRoutingNumber, accountType, ...rest } = args;
      // The API checks that the details fit the rail; the types cannot say which came in.
      const railDetails = (
        rest.rail === "SEPA" ? { iban, bic } : { accountNumber, abaRoutingNumber, accountType }
      ) as RegisterPayoutBankAccountInput["railDetails"];
      const body: RegisterPayoutBankAccountInput = { ...rest, railDetails };
      try {
        return executionResult(await client.registerPayoutBankAccount(partyId, body), env);
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  const createPayoutRouteShape = {
    accountId: z.string(),
    payoutBankAccountId: z.string(),
    chain: z.enum(["AVALANCHE", "BASE", "ETHEREUM", "POLYGON", "SOLANA"]),
    asset: z.string().min(1).describe("Deposit asset name, e.g. USDC"),
    confirm: confirmField,
  };
  server.registerTool(
    "create_payout_route",
    {
      title: "Create a payout route",
      description:
        "Bind an ACTIVE beneficiary bank account to an account and a deposit asset (finance " +
        "POST /v1/accounts/{accountId}/payout-routes). The route starts " +
        "AWAITING_OWNERSHIP_PROOF; complete_payout_ownership_proof activates it. " +
        SANDBOX_PROFILE_TEXT,
      inputSchema: z.looseObject(createPayoutRouteShape),
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) => {
      const refusal = refuseWrite("create_payout_route", args, env, {
        allowedFields: Object.keys(createPayoutRouteShape),
      });
      if (refusal) return refusal;
      const body = {
        payoutBankAccountId: args.payoutBankAccountId,
        depositAsset: { chain: args.chain, name: args.asset },
      };
      try {
        return executionResult(await client.createPayoutRoute(args.accountId, body), env);
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  const preparePayoutOwnershipProofShape = {
    accountId: z.string(),
    routeId: z.string(),
    confirm: confirmField,
  };
  server.registerTool(
    "prepare_payout_ownership_proof",
    {
      title: "Prepare route ownership proof",
      description:
        "Get the message the route's funding wallet must sign (finance POST " +
        "/v1/accounts/{accountId}/payout-routes/{routeId}/ownership-proof/prepare). Takes no " +
        "body: the server derives the wallet and chain from the route. The signature itself is " +
        "produced by the wallet owner, never by this server. " +
        SANDBOX_PROFILE_TEXT,
      inputSchema: z.looseObject(preparePayoutOwnershipProofShape),
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) => {
      const refusal = refuseWrite("prepare_payout_ownership_proof", args, env, {
        allowedFields: Object.keys(preparePayoutOwnershipProofShape),
      });
      if (refusal) return refusal;
      try {
        return executionResult(
          await client.preparePayoutOwnershipProof(args.accountId, args.routeId),
          env,
        );
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  const completePayoutOwnershipProofShape = {
    accountId: z.string(),
    routeId: z.string(),
    message: z.string().min(1),
    signature: z.string().min(1),
    confirm: confirmField,
  };
  server.registerTool(
    "complete_payout_ownership_proof",
    {
      title: "Complete route ownership proof",
      description:
        "Submit the signed ownership-proof message; on success the route becomes ACTIVE " +
        "(finance POST /v1/accounts/{accountId}/payout-routes/{routeId}/ownership-proof/complete). " +
        SANDBOX_PROFILE_TEXT,
      inputSchema: z.looseObject(completePayoutOwnershipProofShape),
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) => {
      const refusal = refuseWrite("complete_payout_ownership_proof", args, env, {
        allowedFields: Object.keys(completePayoutOwnershipProofShape),
      });
      if (refusal) return refusal;
      const { accountId, routeId, confirm: _confirm, ...body } = args;
      try {
        return executionResult(
          await client.completePayoutOwnershipProof(accountId, routeId, body),
          env,
        );
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  const requestPayoutShape = {
    accountId: z.string(),
    payoutRouteId: z.string(),
    cryptoAmount: z.number().positive(),
    idempotencyKey: z
      .string()
      .optional()
      .describe("Required in the sandbox-write profile; generated in mock when omitted"),
    confirm: confirmField,
  };
  server.registerTool(
    "request_payout",
    {
      title: "Request a payout",
      description:
        "Move crypto out of the account and settle fiat to the route's beneficiary bank " +
        "account (finance POST /v1/accounts/{accountId}/payouts). Requires an ACTIVE payout " +
        "route. This is money leaving the platform. " +
        SANDBOX_PROFILE_TEXT,
      inputSchema: z.looseObject(requestPayoutShape),
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) => {
      const refusal = refuseWrite("request_payout", args, env, {
        allowedFields: Object.keys(requestPayoutShape),
      });
      if (refusal) return refusal;
      const { accountId, confirm: _confirm, ...rest } = args;
      const body = {
        payoutRouteId: rest.payoutRouteId,
        cryptoAmount: rest.cryptoAmount,
        idempotencyKey: rest.idempotencyKey ?? crypto.randomUUID(),
      };
      try {
        return executionResult(await client.requestPayout(accountId, body), env);
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );

  const prepareDecisionShape = {
    recordType: z
      .enum(["verification", "reconciliation", "payout_exception"])
      .describe("Which decision queue the record belongs to"),
    recordId: z
      .string()
      .min(1)
      .describe(
        "verification: a party or account id · reconciliation: an inbound credit id · payout_exception: a payout id",
      ),
    proposal: z
      .string()
      .min(1)
      .describe("The decision you propose, in operator language (e.g. \"Approve verification\")"),
    reason: z.string().min(1).describe("Why - cite the evidence you read"),
    evidenceRefs: z
      .array(z.string())
      .default([])
      .describe("References into the evidence: field paths, event ids, record ids"),
    confirm: confirmField,
  };
  server.registerTool(
    "prepare_decision",
    {
      title: "Prepare a decision draft for a human to review",
      description:
        "Attach an agent-prepared decision draft to a record in the mock sandbox: a proposal, " +
        "the reason, and references to the evidence read. The draft NEVER applies anything - " +
        "business-judgment decisions (KYC, reconciliation matches, payout exceptions) are " +
        "maker/checker, and the checker's click in the console is the only mutation. The draft " +
        "renders in the console decision panel, badged as a sandbox agent draft, and a later " +
        "human decision marks it superseded. Mock sandbox only; the sandbox-write profile does " +
        "not open this tool.",
      inputSchema: z.looseObject(prepareDecisionShape),
      annotations: WRITE_ANNOTATIONS,
    },
    async (args) => {
      const refusal = refuseWrite("prepare_decision", args, env, {
        allowedFields: Object.keys(prepareDecisionShape),
      });
      if (refusal) return refusal;
      const { confirm: _confirm, ...input } = args;
      try {
        return executionResult(await client.prepareDecision(input), env);
      } catch (e) {
        return errorResult((e as Error).message);
      }
    },
  );
}
