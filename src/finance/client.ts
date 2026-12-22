import type { components, operations } from "../generated/finance.js";
import { financeOperations, type FinanceOperationId } from "../generated/finance-operations.js";
import { TokenManager } from "../core/auth.js";
import { exactDecimal, type DecimalInput } from "../core/decimal.js";
import { VenlyRequestError } from "../core/errors.js";
import { HttpClient, type RequestOptions, type Transport, type VenlyClientEvent } from "../core/http.js";
import { Operations, type FinanceCallOptions } from "../core/operations.js";
import { iteratePages, type Page, type PageParams } from "../core/pagination.js";
import { FinanceMockTransport, type VenlyFinanceMock } from "../mock/finance.js";

type schemas = components["schemas"];
type Query<Op extends keyof operations> = operations[Op]["parameters"] extends {
  query?: infer Q;
}
  ? NonNullable<Q>
  : never;

/** Amount fields accept a decimal string as well as a number. */
type Amounts<T, K extends keyof T> = Omit<T, K> & { [P in K]: undefined extends T[P] ? DecimalInput | undefined : DecimalInput };
/** The SDK fills the idempotency key in when the caller leaves it out. */
type OptionalKey<T extends { idempotencyKey: unknown }> = Omit<T, "idempotencyKey"> & Partial<Pick<T, "idempotencyKey">>;

/** Per-call options accepted by every resource method. */
export type CallOptions = FinanceCallOptions;

type Api = Operations<FinanceOperationId>;

export type FinanceEnvironment = "production" | "staging" | "qa";

export interface VenlyFinanceCredentialOptions {
  clientId: string;
  clientSecret: string;
  /** Picks base + auth URLs. Default "production". */
  environment?: FinanceEnvironment;
  /** Override the API base URL (takes precedence over `environment`). */
  baseUrl?: string;
  /** Override the OAuth2 token URL (takes precedence over `environment`). */
  tokenUrl?: string;
  /** Custom fetch implementation (testing, instrumentation). Default: global fetch. */
  fetch?: typeof fetch;
  /** Total attempts per request including the first. Default 3. */
  maxAttempts?: number;
  /** Total time per call in ms: token, attempts and backoff together. Default 60000. */
  timeoutMs?: number;
  /**
   * Tenant every call acts for, sent as `x-tenant-id`. Required when the
   * credential grants more than one tenant; the API answers 403 without it.
   */
  tenantId?: string;
  /**
   * Bind this client to these accounts. Any operation that is not limited to
   * one of them throws `VenlyRequestError` before it is sent. This guards your
   * own code against mixing up customers; the credential still decides what the
   * API allows.
   */
  accountIds?: readonly string[];
  /** Observe requests, retries and failures, e.g. for logs or metrics. */
  onEvent?: (event: VenlyClientEvent) => void;
}

/**
 * Mock mode: zero credentials, zero network. Every method answers from a
 * stateful fixture store typed against the OpenAPI schemas; `client.mock`
 * exposes the call log, error injection and lifecycle advancement
 * (`advanceVerification`, `advanceTransfer`, `reset`).
 *
 * Credential fields are accepted and ignored, so one options object can vary
 * only its `environment` string between mock, staging and production.
 */
export interface VenlyFinanceMockOptions {
  environment: "mock";
  clientId?: string;
  clientSecret?: string;
  baseUrl?: string;
  tokenUrl?: string;
  fetch?: typeof fetch;
  maxAttempts?: number;
  timeoutMs?: number;
  tenantId?: string;
  accountIds?: readonly string[];
  onEvent?: (event: VenlyClientEvent) => void;
}

/** Every environment the client constructor accepts. */
export type VenlyEnvironment = FinanceEnvironment | "mock";

export type VenlyFinanceClientOptions = VenlyFinanceCredentialOptions | VenlyFinanceMockOptions;

const FINANCE_URLS: Record<FinanceEnvironment, { base: string; token: string }> = {
  production: {
    base: "https://api.venlyfinance.com/v1",
    token: "https://login.venly.io/auth/realms/VenlyFinance/protocol/openid-connect/token",
  },
  staging: {
    base: "https://api-staging.venlyfinance.com/v1",
    token:
      "https://login-staging.venly.io/auth/realms/VenlyFinance/protocol/openid-connect/token",
  },
  // QA runs ahead of the published contract this SDK is generated from.
  qa: {
    base: "https://api-qa.venlyfinance.com/v1",
    token: "https://login-qa.venly.io/auth/realms/VenlyFinance/protocol/openid-connect/token",
  },
};

/**
 * Client for the Venly Finance API: parties, accounts, wallets, virtual bank
 * accounts, pay-ins, payment requests, transfers, pay-outs, permits, webhooks
 * and your own company's settings.
 *
 * ```ts
 * const venly = new VenlyFinanceClient({
 *   clientId: process.env.VENLY_CLIENT_ID!,
 *   clientSecret: process.env.VENLY_CLIENT_SECRET!,
 *   environment: "staging",
 * });
 * const party = await venly.parties.create({
 *   partyType: "INDIVIDUAL", firstName: "Ada", lastName: "Lovelace",
 * });
 * ```
 */
export class VenlyFinanceClient {
  readonly parties: PartiesResource;
  readonly accounts: AccountsResource;
  readonly wallets: WalletsResource;
  readonly virtualBankAccounts: VirtualBankAccountsResource;
  readonly paymentSessions: PaymentSessionsResource;
  readonly payIns: PayInsResource;
  readonly paymentRequests: PaymentRequestsResource;
  readonly transfers: TransfersResource;
  readonly permits: PermitsResource;
  readonly allowances: AllowancesResource;
  readonly payouts: PayoutsResource;
  readonly payoutRoutes: PayoutRoutesResource;
  readonly payoutBankAccounts: PayoutBankAccountsResource;
  readonly supportedAssets: SupportedAssetsResource;
  readonly webhooks: WebhooksResource;
  readonly company: CompanyResource;
  readonly apiCredentials: ApiCredentialsResource;
  readonly billing: BillingResource;

  private readonly http: Transport;
  private readonly bound: boolean;

  /**
   * Mock controls (call log, failNext, advanceVerification, advanceTransfer,
   * reset); defined only when `environment: "mock"`.
   */
  readonly mock?: VenlyFinanceMock;

  constructor(options: VenlyFinanceClientOptions) {
    if (options.environment === "mock") {
      // Zero network by construction: no TokenManager, no HttpClient, no fetch.
      const transport = new FinanceMockTransport();
      this.http = transport;
      this.mock = transport;
    } else {
      const env = FINANCE_URLS[options.environment ?? "production"];
      const fetchImpl = options.fetch ?? fetch;
      const tokenManager = new TokenManager({
        tokenUrl: options.tokenUrl ?? env.token,
        clientId: options.clientId,
        clientSecret: options.clientSecret,
        fetch: fetchImpl,
      });
      this.http = new HttpClient({
        baseUrl: options.baseUrl ?? env.base,
        tokenManager,
        fetch: fetchImpl,
        maxAttempts: options.maxAttempts,
        timeoutMs: options.timeoutMs,
        onEvent: options.onEvent,
      });
    }
    this.bound = options.accountIds !== undefined;
    const api: Api = new Operations(this.http, financeOperations, {
      tenantId: options.tenantId,
      accountIds: options.accountIds,
    });
    this.parties = new PartiesResource(api);
    this.accounts = new AccountsResource(api);
    this.wallets = new WalletsResource(api);
    this.virtualBankAccounts = new VirtualBankAccountsResource(api);
    this.paymentSessions = new PaymentSessionsResource(api);
    this.payIns = new PayInsResource(api);
    this.paymentRequests = new PaymentRequestsResource(api);
    this.transfers = new TransfersResource(api);
    this.permits = new PermitsResource(api);
    this.allowances = new AllowancesResource(api);
    this.payouts = new PayoutsResource(api);
    this.payoutRoutes = new PayoutRoutesResource(api);
    this.payoutBankAccounts = new PayoutBankAccountsResource(api);
    this.supportedAssets = new SupportedAssetsResource(api);
    this.webhooks = new WebhooksResource(api);
    this.company = new CompanyResource(api);
    this.apiCredentials = new ApiCredentialsResource(api);
    this.billing = new BillingResource(api);
  }

  /**
   * Escape hatch for endpoints without a named wrapper. Auth, deadline and
   * errors still apply; the result is the raw envelope, unchecked. A POST or
   * PATCH is only retried after an ambiguous failure when its body carries an
   * `idempotencyKey`. Not available on a client bound to `accountIds`.
   */
  request<T = unknown>(method: string, path: string, options?: RequestOptions): Promise<T> {
    if (this.bound) {
      return Promise.reject(
        new VenlyRequestError("account-out-of-scope", "client.request() cannot be limited to the bound accounts."),
      );
    }
    return this.http.request<T>(method, path, options);
  }
}

export class PartiesResource {
  constructor(private readonly api: Api) {}

  list(query?: Query<"listParties">, opts?: CallOptions): Promise<Page<schemas["PartyListItem"]>> {
    return this.api.page("listParties", { query }, opts);
  }

  iterate(query?: Omit<Query<"listParties">, "page">): AsyncGenerator<schemas["PartyListItem"]> {
    return iteratePages((p: PageParams) => this.list({ ...query, ...p }), { size: query?.size });
  }

  create(body: schemas["CreatePartyRequest"], opts?: CallOptions): Promise<schemas["Party"]> {
    return this.api.one("createParty", { body }, opts);
  }

  get(partyId: string, opts?: CallOptions): Promise<schemas["Party"]> {
    return this.api.one("getParty", { path: { partyId } }, opts);
  }

  update(partyId: string, body: schemas["UpdatePartyRequest"], opts?: CallOptions): Promise<schemas["Party"]> {
    return this.api.one("updateParty", { path: { partyId }, body }, opts);
  }

  delete(partyId: string, opts?: CallOptions): Promise<void> {
    return this.api.raw("deleteParty", { path: { partyId } }, opts);
  }

  /** A hosted link the end customer opens to verify their identity. */
  createVerificationLink(partyId: string, opts?: CallOptions): Promise<schemas["PartyVerificationLink"]> {
    return this.api.one("createPartyVerificationLink", { path: { partyId } }, opts);
  }

  /**
   * The party's identity-verification state. A party with no linked case reads
   * `NOT_LINKED` rather than 404: the contract models identity verification as
   * a state every party has, not a resource some parties lack.
   */
  ivVerification(partyId: string, opts?: CallOptions): Promise<schemas["PartyIvVerification"]> {
    return this.api.one("getPartyIvVerification", { path: { partyId } }, opts);
  }

  /** Where the verification stands right now, and what the end customer still has to do. */
  kycStatus(partyId: string, opts?: CallOptions): Promise<schemas["PartyKycStatus"]> {
    return this.api.one("getPartyKycStatus", { path: { partyId } }, opts);
  }

  /** A fresh, short-lived link to finish a verification that is waiting on the end customer. */
  createKycCompletionLink(partyId: string, opts?: CallOptions): Promise<schemas["PartyKycCompletionLink"]> {
    return this.api.one("createPartyKycCompletionLink", { path: { partyId } }, opts);
  }

  partnerOnboarding(partyId: string, opts?: CallOptions): Promise<schemas["PartyPartnerOnboarding"]> {
    return this.api.one("getPartyPartnerOnboarding", { path: { partyId } }, opts);
  }

  /** Start onboarding a verified party to the banking partner ahead of the first bank account. */
  requestPartnerOnboarding(partyId: string, opts?: CallOptions): Promise<schemas["PartyPartnerOnboarding"]> {
    return this.api.one("requestPartyPartnerOnboarding", { path: { partyId } }, opts);
  }

  /**
   * Whether the end customer accepted the partner's terms. A verified party
   * without that consent cannot receive a pay-out.
   */
  partnerTerms(partyId: string, opts?: CallOptions): Promise<schemas["PartyPartnerTerms"]> {
    return this.api.one("getPartyPartnerTerms", { path: { partyId } }, opts);
  }

  /** The consent page to hand to the end customer. Treat the URL as a credential. */
  createPartnerTermsLink(partyId: string, opts?: CallOptions): Promise<schemas["PartyPartnerTermsLink"]> {
    return this.api.one("createPartyPartnerTermsLink", { path: { partyId } }, opts);
  }
}

export class AccountsResource {
  constructor(private readonly api: Api) {}

  list(query?: Query<"listAccounts">, opts?: CallOptions): Promise<Page<schemas["Account"]>> {
    return this.api.page("listAccounts", { query }, opts);
  }

  iterate(query?: Omit<Query<"listAccounts">, "page">): AsyncGenerator<schemas["Account"]> {
    return iteratePages((p: PageParams) => this.list({ ...query, ...p }), { size: query?.size });
  }

  create(body: schemas["CreateAccountRequest"], opts?: CallOptions): Promise<schemas["CreatedAccount"]> {
    return this.api.one("createAccount", { body }, opts);
  }

  get(accountId: string, opts?: CallOptions): Promise<schemas["Account"]> {
    return this.api.one("getAccount", { path: { accountId } }, opts);
  }

  /** Every role on the account. The API does not paginate this list. */
  listPartyRoles(accountId: string, query?: PageParams, opts?: CallOptions): Promise<Page<schemas["PartyRole"]>> {
    return this.api.page("listPartyRoles", { path: { accountId }, query }, opts);
  }

  addPartyRole(
    accountId: string,
    body: schemas["AddPartyRoleRequest"],
    opts?: CallOptions,
  ): Promise<schemas["PartyRole"]> {
    return this.api.one("addPartyRole", { path: { accountId }, body }, opts);
  }

  removePartyRole(accountId: string, partyId: string, opts?: CallOptions): Promise<void> {
    return this.api.raw("removePartyRole", { path: { accountId, partyId } }, opts);
  }
}

/** One asset held in one of an account's wallets. */
export interface WalletBalance {
  /** Asset symbol, e.g. `USDC`. */
  asset?: string;
  contractAddress?: string;
  /** Rounded to a JavaScript number, for display. Use `exact` for arithmetic. */
  amount?: { total?: number; available?: number; reserved?: number };
  /** The same balances as exact decimal strings. */
  exact?: { total?: string; available?: string; reserved?: string };
  /** The wallet that holds it. `permits` and `allowances` take this ID. */
  walletId?: string;
  chain?: schemas["Wallet"]["chain"];
  walletType?: schemas["Wallet"]["type"];
  address?: string;
}

export class WalletsResource {
  constructor(private readonly api: Api) {}

  /** The account's balances, one row per wallet and asset. */
  async list(accountId: string, query?: Query<"listWallets">, opts?: CallOptions): Promise<Page<WalletBalance>> {
    const page = await this.listWallets(accountId, query, opts);
    return { ...page, items: page.items.flatMap(balanceRows) };
  }

  /** The account's wallets as the API returns them, including ones that hold nothing yet. */
  listWallets(accountId: string, query?: Query<"listWallets">, opts?: CallOptions): Promise<Page<schemas["Wallet"]>> {
    return this.api.page("listWallets", { path: { accountId }, query }, opts);
  }
}

const BALANCES = ["total", "available", "reserved"] as const;

function balanceRows(wallet: schemas["Wallet"]): WalletBalance[] {
  return (wallet.balances ?? []).map(({ asset, contractAddress, amount = {} }) => {
    const exact = Object.fromEntries(
      BALANCES.flatMap((field) => {
        const value = exactDecimal(amount, field);
        return value === undefined ? [] : [[field, value]];
      }),
    ) as NonNullable<WalletBalance["exact"]>;
    return {
      asset,
      contractAddress,
      amount: Object.fromEntries(Object.entries(exact).map(([field, value]) => [field, Number(value)])),
      exact,
      walletId: wallet.id,
      chain: wallet.chain,
      walletType: wallet.type,
      address: wallet.address,
    };
  });
}

export class VirtualBankAccountsResource {
  constructor(private readonly api: Api) {}

  list(
    accountId: string,
    query?: Query<"listVirtualBankAccounts">,
    opts?: CallOptions,
  ): Promise<Page<schemas["VirtualBankAccount"]>> {
    return this.api.page("listVirtualBankAccounts", { path: { accountId }, query }, opts);
  }

  create(
    accountId: string,
    body: OptionalKey<schemas["CreateVirtualBankAccountRequest"]>,
    opts?: CallOptions,
  ): Promise<schemas["VirtualBankAccount"]> {
    return this.api.one("createVirtualBankAccount", { path: { accountId }, body }, opts);
  }

  get(accountId: string, virtualBankAccountId: string, opts?: CallOptions): Promise<schemas["VirtualBankAccount"]> {
    return this.api.one("getVirtualBankAccount", { path: { accountId, virtualBankAccountId } }, opts);
  }

  /**
   * Stop using these bank details. Read `providerClosureStatus` on the result:
   * only `SUCCEEDED` means the bank will turn deposits away.
   */
  close(accountId: string, virtualBankAccountId: string, opts?: CallOptions): Promise<schemas["VirtualBankAccount"]> {
    return this.api.one("closeVirtualBankAccount", { path: { accountId, virtualBankAccountId } }, opts);
  }

  /** The message a self-custody wallet signs before a virtual bank account can settle into it. */
  prepareOwnershipProof(
    accountId: string,
    body: schemas["PrepareOwnershipProofRequest"],
    opts?: CallOptions,
  ): Promise<schemas["PrepareOwnershipProofResponse"]> {
    return this.api.one("prepareVirtualBankAccountOwnershipProof", { path: { accountId }, body }, opts);
  }
}

/**
 * Hosted fiat-to-crypto payment pages. A session only starts a payment and ends
 * at `PAYMENT_RECEIVED`; the money itself is a pay-in, see `payIns`.
 */
export class PaymentSessionsResource {
  constructor(private readonly api: Api) {}

  /**
   * Create a session and redirect the payer to the returned `paymentUrl`. The
   * API requires `callbackUrl` and a UUID `idempotencyKey` in the body.
   */
  create(
    accountId: string,
    body: OptionalKey<schemas["CreatePayInSessionRequest"]>,
    opts?: CallOptions,
  ): Promise<schemas["PaymentSession"]> {
    return this.api.one("createPayInSession", { path: { accountId }, body }, opts);
  }

  list(accountId: string, query?: Query<"listPayInSessions">, opts?: CallOptions): Promise<Page<schemas["PaymentSession"]>> {
    return this.api.page("listPayInSessions", { path: { accountId }, query }, opts);
  }

  get(accountId: string, sessionId: string, opts?: CallOptions): Promise<schemas["PaymentSession"]> {
    return this.api.one("getPayInSession", { path: { accountId, sessionId } }, opts);
  }
}

/**
 * Fiat credits and the crypto they became. Reconcile against
 * `netCryptoAmount`. A settled pay-in says money arrived, not which invoice it
 * pays: match on your own reference before closing anything.
 */
export class PayInsResource {
  constructor(private readonly api: Api) {}

  list(query?: Query<"listPayIns">, opts?: CallOptions): Promise<Page<schemas["PayIn"]>> {
    return this.api.page("listPayIns", { query }, opts);
  }

  iterate(query?: Omit<Query<"listPayIns">, "page">): AsyncGenerator<schemas["PayIn"]> {
    return iteratePages((p: PageParams) => this.list({ ...query, ...p }), { size: query?.size });
  }

  get(payInId: string, opts?: CallOptions): Promise<schemas["PayIn"]> {
    return this.api.one("getPayIn", { path: { payInId } }, opts);
  }
}

/**
 * Card-programme authorisations: reserve, settle, reverse. These operations are
 * not part of the published customer reference; they need a card-programme
 * entitlement.
 */
export class PaymentRequestsResource {
  constructor(private readonly api: Api) {}

  /** Create a payment request scoped to an account. */
  create(
    accountId: string,
    body: Amounts<OptionalKey<schemas["CreatePaymentRequestInput"]>, "amount">,
    opts?: CallOptions,
  ): Promise<schemas["PaymentRequestDto"]> {
    return this.api.one("createPaymentRequest", { path: { accountId }, body }, opts);
  }

  /** Create a payment request addressed by the card provider's own reference. */
  createByCardProvider(
    body: schemas["CardProviderPaymentRequestInput"],
    opts?: CallOptions,
  ): Promise<schemas["PaymentRequestDto"]> {
    return this.api.one("createPaymentRequestByCardProvider", { body }, opts);
  }

  /** Adjust the reserved amount of a payment request before settlement. */
  update(
    paymentRequestId: string,
    body: Amounts<OptionalKey<schemas["UpdatePaymentRequestInput"]>, "amount" | "adjustAmountBy">,
    opts?: CallOptions,
  ): Promise<schemas["PaymentRequestDto"]> {
    return this.api.one("updatePaymentRequest", { path: { paymentRequestId }, body }, opts);
  }

  /** Adjust the reserved amount, addressed by card-provider reference. */
  updateByReference(
    body: Amounts<OptionalKey<schemas["UpdatePaymentRequestByReferenceInput"]>, "amount" | "adjustAmountBy">,
    opts?: CallOptions,
  ): Promise<schemas["PaymentRequestDto"]> {
    return this.api.one("updatePaymentRequestByReference", { body }, opts);
  }

  /**
   * Settle a payment request: escrow moves to the settlement wallet. Returns
   * `202` with `status: SETTLING`; the terminal `SETTLED` state lands once the
   * on-chain transfers confirm.
   */
  settle(
    paymentRequestId: string,
    body: Amounts<OptionalKey<schemas["SettlePaymentRequestInput"]>, "amount">,
    opts?: CallOptions,
  ): Promise<schemas["PaymentRequestDto"]> {
    return this.api.one("settlePaymentRequest", { path: { paymentRequestId }, body }, opts);
  }

  /** Settle one payment request addressed by card-provider reference. */
  async settleByReference(
    body: Amounts<OptionalKey<schemas["SettlePaymentRequestByReferenceInput"]>, "amount">,
    opts?: CallOptions,
  ): Promise<schemas["PaymentRequestDto"]> {
    const idempotencyKey = body.idempotencyKey ?? opts?.idempotencyKey ?? crypto.randomUUID();
    const [item] = await this.settleBatchByReference([{ ...body, idempotencyKey }], { ...opts, idempotencyKey });
    return item.paymentRequest as schemas["PaymentRequestDto"];
  }

  /**
   * Settle several payment requests in one all-or-nothing call. Give every item
   * its own `idempotencyKey`.
   */
  async settleBatchByReference(
    items: Amounts<schemas["SettlePaymentRequestByReferenceInput"], "amount">[],
    opts?: CallOptions,
  ): Promise<schemas["BatchSettlementItemResult"][]> {
    return this.api.batch("settlePaymentRequestsByReference", { body: items }, "paymentRequest", opts);
  }

  /** Reverse (void/refund) a payment request; reserved funds return to the account wallet. */
  reverse(
    paymentRequestId: string,
    body: OptionalKey<schemas["ReversePaymentRequestInput"]>,
    opts?: CallOptions,
  ): Promise<schemas["PaymentRequestDto"]> {
    return this.api.one("reversePaymentRequest", { path: { paymentRequestId }, body }, opts);
  }

  /** Reverse a payment request addressed by card-provider reference + externalId. */
  reverseByReference(
    body: OptionalKey<schemas["ReversePaymentRequestByReferenceInput"]>,
    opts?: CallOptions,
  ): Promise<schemas["PaymentRequestDto"]> {
    return this.api.one("reversePaymentRequestByReference", { body }, opts);
  }

  /** Decide what happens to a payment request that settled for less than it should have. */
  resolveShortfall(
    paymentRequestId: string,
    body: OptionalKey<schemas["ShortfallResolutionInput"]>,
    opts?: CallOptions,
  ): Promise<schemas["PaymentRequestDto"]> {
    return this.api.one("resolveShortfall", { path: { paymentRequestId }, body }, opts);
  }

  /** The same decision, addressed by card-provider reference. */
  resolveShortfallByReference(
    body: OptionalKey<schemas["ShortfallResolutionByReferenceInput"]>,
    opts?: CallOptions,
  ): Promise<schemas["PaymentRequestDto"]> {
    return this.api.one("resolveShortfallByReference", { body }, opts);
  }
}

export class TransfersResource {
  constructor(private readonly api: Api) {}

  createFiat(
    senderAccountId: string,
    body: Amounts<OptionalKey<schemas["CreateFiatTransferInput"]>, "amount">,
    opts?: CallOptions,
  ): Promise<schemas["Transfer"]> {
    return this.api.one("createFiatTransfer", { path: { senderAccountId }, body }, opts);
  }

  createCrypto(
    senderAccountId: string,
    body: Amounts<OptionalKey<schemas["CreateCryptoTransferInput"]>, "amount">,
    opts?: CallOptions,
  ): Promise<schemas["Transfer"]> {
    return this.api.one("createCryptoTransfer", { path: { senderAccountId }, body }, opts);
  }

  list(accountId: string, query?: Query<"listTransfers">, opts?: CallOptions): Promise<Page<schemas["Transfer"]>> {
    return this.api.page("listTransfers", { path: { accountId }, query }, opts);
  }

  iterate(accountId: string, query?: Omit<Query<"listTransfers">, "page">): AsyncGenerator<schemas["Transfer"]> {
    return iteratePages((p: PageParams) => this.list(accountId, { ...query, ...p }), { size: query?.size });
  }

  get(accountId: string, transferId: string, opts?: CallOptions): Promise<schemas["Transfer"]> {
    return this.api.one("getTransfer", { path: { accountId, transferId } }, opts);
  }
}

export class PermitsResource {
  constructor(private readonly api: Api) {}

  /** Retrieve the unsigned EIP-712 permit messages for a wallet. */
  getMessages(
    accountId: string,
    walletId: string,
    query?: Query<"getPermitMessages">,
    opts?: CallOptions,
  ): Promise<schemas["PermitMessage"][]> {
    return this.api.array("getPermitMessages", { path: { accountId, walletId }, query }, opts);
  }

  /** Submit signed permit messages. */
  submit(
    accountId: string,
    walletId: string,
    body: schemas["SubmitPermitRequest"],
    opts?: CallOptions,
  ): Promise<schemas["PermitResult"]> {
    return this.api.one("submitPermit", { path: { accountId, walletId }, body }, opts);
  }
}

export class AllowancesResource {
  constructor(private readonly api: Api) {}

  list(
    accountId: string,
    walletId: string,
    query?: Query<"getWalletAllowances">,
    opts?: CallOptions,
  ): Promise<schemas["Allowance"][]> {
    return this.api.array("getWalletAllowances", { path: { accountId, walletId }, query }, opts);
  }

  /** Re-read the allowances on chain, e.g. after the owner approved one directly. */
  verify(accountId: string, walletId: string, opts?: CallOptions): Promise<schemas["AllowanceVerificationResult"]> {
    return this.api.one("verifyWalletAllowances", { path: { accountId, walletId } }, opts);
  }
}

/**
 * Third-party payouts: crypto out of a Venly account, fiat into a registered
 * beneficiary bank account. The ceremony is three resources deep:
 * a bank account is registered on the PARTY (`payoutBankAccounts`), a payout
 * ROUTE binds it to an ACCOUNT and a deposit asset (`payoutRoutes`, activated
 * via wallet-ownership proof), and each payout then references the route.
 *
 * A resolved `request()` is not a paid beneficiary: read the status with
 * `payoutState()`, and expect `COMPLETED` to become `RETURNED`, days later.
 */
export class PayoutsResource {
  constructor(private readonly api: Api) {}

  /** Rows carry the route summary. The beneficiary is on `get()` only. */
  list(accountId: string, query?: Query<"listPayouts">, opts?: CallOptions): Promise<Page<PayoutListItem>> {
    return this.api.page("listPayouts", { path: { accountId }, query }, opts);
  }

  iterate(accountId: string, query?: Omit<Query<"listPayouts">, "page">): AsyncGenerator<PayoutListItem> {
    return iteratePages((p: PageParams) => this.list(accountId, { ...query, ...p }), { size: query?.size });
  }

  get(accountId: string, payoutId: string, opts?: CallOptions): Promise<schemas["Payout"]> {
    return this.api.one("getPayout", { path: { accountId, payoutId } }, opts);
  }

  /**
   * Request a payout. Mint `idempotencyKey` once per payment you owe and store
   * it before calling: on a `VenlyError` whose `outcome` is `unknown`, call
   * again with the same body and key and the API returns the original payout.
   */
  request(
    accountId: string,
    body: Amounts<OptionalKey<schemas["CreatePayoutRequest"]>, "cryptoAmount">,
    opts?: CallOptions,
  ): Promise<schemas["Payout"]> {
    return this.api.one("requestPayout", { path: { accountId }, body }, opts);
  }
}

type PayoutListItem = schemas["PayoutSummary"];

export class PayoutRoutesResource {
  constructor(private readonly api: Api) {}

  list(accountId: string, query?: Query<"listPayoutRoutes">, opts?: CallOptions): Promise<schemas["PayoutRoute"][]> {
    return this.api.array("listPayoutRoutes", { path: { accountId }, query }, opts);
  }

  create(
    accountId: string,
    body: schemas["CreatePayoutRouteRequest"],
    opts?: CallOptions,
  ): Promise<schemas["PayoutRoute"]> {
    return this.api.one("createPayoutRoute", { path: { accountId }, body }, opts);
  }

  /**
   * Returns the message the route's funding wallet must sign, byte for byte.
   * Takes no body: the server derives the wallet and chain from the route.
   */
  prepareOwnershipProof(accountId: string, routeId: string, opts?: CallOptions): Promise<schemas["PayoutOwnershipProof"]> {
    return this.api.one("preparePayoutRouteOwnershipProof", { path: { accountId, routeId } }, opts);
  }

  /**
   * Submits the signed message. The proof is accepted at once; the route turns
   * `ACTIVE` later, so poll it or wait for `PAYOUT_ROUTE_ACTIVATED`.
   */
  completeOwnershipProof(
    accountId: string,
    routeId: string,
    body: schemas["CompletePayoutOwnershipProofRequest"],
    opts?: CallOptions,
  ): Promise<schemas["PayoutRoute"]> {
    return this.api.one("completePayoutRouteOwnershipProof", { path: { accountId, routeId }, body }, opts);
  }
}

export class PayoutBankAccountsResource {
  constructor(private readonly api: Api) {}

  list(
    partyId: string,
    query?: Query<"listPayoutBankAccounts">,
    opts?: CallOptions,
  ): Promise<Page<schemas["PayoutBankAccount"]>> {
    return this.api.page("listPayoutBankAccounts", { path: { partyId }, query }, opts);
  }

  /**
   * Registers a beneficiary bank account; it starts PENDING until reviewed. It
   * cannot be edited afterwards, so supply `beneficiaryPhoneNumber` up front:
   * some destinations refuse a beneficiary without one.
   */
  register(
    partyId: string,
    body: schemas["RegisterPayoutBankAccountRequest"],
    opts?: CallOptions,
  ): Promise<schemas["PayoutBankAccount"]> {
    return this.api.one("registerPayoutBankAccount", { path: { partyId }, body }, opts);
  }

  get(partyId: string, payoutBankAccountId: string, opts?: CallOptions): Promise<schemas["PayoutBankAccount"]> {
    return this.api.one("getPayoutBankAccount", { path: { partyId, payoutBankAccountId } }, opts);
  }
}

/**
 * Asset reference data: which assets the tenant supports – each with its
 * on-chain `decimals` – and, per account, the permit status saying whether
 * that account's wallet can actually move the asset. `decimals` is the
 * render contract for amounts: a UI that assumes two decimals shows
 * sub-cent balances on a 6-decimal asset as 0.00.
 *
 * Both endpoints return a plain array envelope (no pagination on the wire);
 * they still resolve to `Page` for its `resultPresent` flag – the signal
 * that separates "empty list" from "malformed envelope". `pagination` stays
 * undefined.
 */
export class SupportedAssetsResource {
  constructor(private readonly api: Api) {}

  /** Tenant-wide supported assets, each carrying its on-chain `decimals`. */
  list(opts?: CallOptions): Promise<Page<schemas["SupportedAsset"]>> {
    return this.api.page("listSupportedAssets", {}, opts);
  }

  /** Account-scoped view: the same asset rows plus per-asset `permitStatus`. */
  listForAccount(accountId: string, opts?: CallOptions): Promise<Page<schemas["AccountSupportedAsset"]>> {
    return this.api.page("listAccountSupportedAssets", { path: { accountId } }, opts);
  }
}

/** What earlier SDK versions called the two authentication types. The API only knows the new names. */
const LEGACY_WEBHOOK_AUTH: Record<string, string> = {
  ApiKeyAuthenticationMethod: "API_KEY",
  BasicAuthenticationMethod: "BASIC_AUTHENTICATION",
};

function withAuthType<B extends { authenticationMethod?: object }>(body: B): B {
  const method = body?.authenticationMethod as { type?: string } | undefined;
  const type = LEGACY_WEBHOOK_AUTH[method?.type ?? ""];
  return type ? { ...body, authenticationMethod: { ...method, type } } : body;
}

/**
 * Webhook endpoints the tenant registers to receive platform events, and the
 * history of what was sent to them.
 *
 * Two contract facts every consumer should know:
 *  - Registration is NOT deduplicated by the API. A replayed create registers
 *    a second webhook, so the SDK never repeats one after an unclear failure:
 *    on a `VenlyError` with `outcome: "unknown"`, list before creating again.
 *  - `authenticationMethod` carries credentials for YOUR endpoint (an API
 *    key or basic-auth pair). The secret fields are write-only: no read ever
 *    returns one, and `update` replaces the whole registration, secret included.
 *
 * Use `parseWebhook()` in the endpoint that receives them.
 */
export class WebhooksResource {
  constructor(private readonly api: Api) {}

  /** Bare array envelope on the wire (no pagination); `Page` carries `resultPresent`. */
  list(opts?: CallOptions): Promise<Page<schemas["Webhook"]>> {
    return this.api.page("listWebhooks", {}, opts);
  }

  create(body: schemas["CreateWebhookRequest"], opts?: CallOptions): Promise<schemas["Webhook"]> {
    return this.api.one("createWebhook", { body: withAuthType(body) }, opts);
  }

  get(webhookId: string, opts?: CallOptions): Promise<schemas["Webhook"]> {
    return this.api.one("getWebhook", { path: { webhookId } }, opts);
  }

  update(webhookId: string, body: schemas["UpdateWebhookRequest"], opts?: CallOptions): Promise<schemas["Webhook"]> {
    return this.api.one("updateWebhook", { path: { webhookId }, body: withAuthType(body) }, opts);
  }

  delete(webhookId: string, opts?: CallOptions): Promise<void> {
    return this.api.raw("deleteWebhook", { path: { webhookId } }, opts);
  }

  /**
   * Queue a `PING` to the registered endpoint. Success means it was accepted
   * for delivery, not that the endpoint received it.
   */
  ping(webhookId: string, opts?: CallOptions): Promise<schemas["BaseResponse"]> {
    return this.api.raw("pingWebhook", { path: { webhookId } }, opts);
  }

  /** One page of what was sent to an endpoint, newest first. Pass `nextPageCursor` back as received. */
  listDeliveries(
    webhookId: string,
    query?: Query<"listWebhookDeliveries">,
    opts?: CallOptions,
  ): Promise<schemas["WebhookDeliveryPage"]> {
    return this.api.one("listWebhookDeliveries", { path: { webhookId }, query }, opts);
  }

  /** One delivery with its payload and every attempt. */
  getDelivery(webhookId: string, deliveryId: string, opts?: CallOptions): Promise<schemas["WebhookDeliveryDetail"]> {
    return this.api.one("getWebhookDelivery", { path: { webhookId, deliveryId } }, opts);
  }

  /** Send a `FAILURE` or `DISCARDED` delivery again, with its original payload. */
  resendDelivery(webhookId: string, deliveryId: string, opts?: CallOptions): Promise<schemas["WebhookDelivery"]> {
    return this.api.one("resendWebhookDelivery", { path: { webhookId, deliveryId } }, opts);
  }
}

export class CompanyResource {
  constructor(private readonly api: Api) {}

  /** Your own company: verification, lifecycle, wallet type and supported chains. */
  get(opts?: CallOptions): Promise<schemas["CompanyProfile"]> {
    return this.api.one("getOwnCompany", {}, opts);
  }
}

/** Your own API credentials. Needs the dashboard scope `manage:credentials`. */
export class ApiCredentialsResource {
  constructor(private readonly api: Api) {}

  list(opts?: CallOptions): Promise<schemas["ApiCredential"][]> {
    return this.api.array("listApiCredentials", {}, opts);
  }

  /** The secret is in this response and nowhere else. */
  create(body: schemas["CreateApiCredentialRequest"], opts?: CallOptions): Promise<schemas["ApiCredentialWithSecret"]> {
    return this.api.one("createApiCredential", { body }, opts);
  }

  /** Replaces the secret. The old one stops working at once. */
  rotateSecret(clientId: string, opts?: CallOptions): Promise<schemas["ApiCredentialWithSecret"]> {
    return this.api.one("rotateApiCredentialSecret", { path: { clientId } }, opts);
  }

  updateStatus(
    clientId: string,
    body: schemas["UpdateApiCredentialStatusRequest"],
    opts?: CallOptions,
  ): Promise<schemas["ApiCredential"]> {
    return this.api.one("updateApiCredentialStatus", { path: { clientId }, body }, opts);
  }
}

/** Invoices Venly issued to you. Not your customers' or suppliers' invoices. */
export class BillingResource {
  constructor(private readonly api: Api) {}

  /** Cursor-paginated: pass `nextPageCursor` back as received. */
  listInvoices(query?: Query<"listInvoices">, opts?: CallOptions): Promise<schemas["InvoicePage"]> {
    return this.api.one("listInvoices", { query }, opts);
  }

  getInvoice(invoiceId: string, opts?: CallOptions): Promise<schemas["Invoice"]> {
    return this.api.one("getInvoice", { path: { invoiceId } }, opts);
  }

  /** The invoice as a PDF. */
  downloadInvoice(invoiceId: string, opts?: CallOptions): Promise<ArrayBuffer> {
    return this.api.raw("downloadInvoice", { path: { invoiceId } }, opts);
  }
}
