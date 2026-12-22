import type { components, operations } from "../generated/fundflow.js";
import { fundflowOperations, type FundflowOperationId } from "../generated/fundflow-operations.js";
import { TokenManager } from "../core/auth.js";
import type { DecimalInput } from "../core/decimal.js";
import { HttpClient, type RequestOptions, type Transport, type VenlyClientEvent } from "../core/http.js";
import { Operations, type CallOptions } from "../core/operations.js";
import { iteratePages, type Page, type PageParams } from "../core/pagination.js";
import { FundflowMockTransport, type VenlyFundflowMock } from "../mock/fundflow.js";

type schemas = components["schemas"];
type Query<Op extends keyof operations> = operations[Op]["parameters"] extends {
  query?: infer Q;
}
  ? NonNullable<Q>
  : never;

export type { CallOptions };

type Api = Operations<FundflowOperationId>;

/** Amount fields accept a decimal string as well as a number. */
type Amounts<T, K extends keyof T> = Omit<T, K> & { [P in K]: undefined extends T[P] ? DecimalInput | undefined : DecimalInput };

export type FundflowEnvironment = "production" | "staging" | "qa";

export interface FundflowCredentialOptions {
  clientId: string;
  clientSecret: string;
  /** Picks base + auth URLs. Default "production". */
  environment?: FundflowEnvironment;
  baseUrl?: string;
  tokenUrl?: string;
  fetch?: typeof fetch;
  /** Total attempts per request including the first. Default 3. */
  maxAttempts?: number;
  /** Total time per call in ms: token, attempts and backoff together. Default 60000. */
  timeoutMs?: number;
  /** Observe requests, retries and failures, e.g. for logs or metrics. */
  onEvent?: (event: VenlyClientEvent) => void;
}

/**
 * Mock mode: zero credentials, zero network, fixture-backed. See `client.mock`.
 * Credential fields are accepted and ignored, so one options object can vary
 * only its `environment` string across environments.
 */
export interface FundflowMockOptions {
  environment: "mock";
  clientId?: string;
  clientSecret?: string;
  baseUrl?: string;
  tokenUrl?: string;
  fetch?: typeof fetch;
  maxAttempts?: number;
  timeoutMs?: number;
  onEvent?: (event: VenlyClientEvent) => void;
}

export type FundflowClientOptions = FundflowCredentialOptions | FundflowMockOptions;

const FUNDFLOW_URLS: Record<FundflowEnvironment, { base: string; token: string }> = {
  production: {
    base: "https://api-fundflow.venly.io",
    token: "https://login.venly.io/auth/realms/VenlyFinance/protocol/openid-connect/token",
  },
  staging: {
    base: "https://api-fundflow-staging.venly.io",
    token: "https://login-staging.venly.io/auth/realms/VenlyFinance/protocol/openid-connect/token",
  },
  qa: {
    base: "https://api-fundflow-qa.venly.io",
    token: "https://login-qa.venly.io/auth/realms/VenlyFinance/protocol/openid-connect/token",
  },
};

/**
 * Client for the Fundflow API: on/off-ramp requests with four-eyes
 * (maker-checker) approvals, fee calculation and reference data.
 * Company/user admin endpoints are reachable through `request()`.
 *
 * Fundflow does not deduplicate writes: there is no idempotency key. The SDK
 * therefore never repeats one after an unclear failure. On a `VenlyError` with
 * `outcome: "unknown"`, read the ramp request (or the list) before trying again.
 */
export class FundflowClient {
  readonly rampRequests: RampRequestsResource;
  readonly fees: FeesResource;
  readonly referenceData: ReferenceDataResource;
  readonly bankAccounts: CompanyBankAccountsResource;
  readonly companyWallets: CompanyWalletsResource;

  private readonly http: Transport;

  /**
   * Mock controls (call log, failNext, advanceRamp,
   * advanceBankAccountVerification, advanceCompanyWalletVerification,
   * reset); defined only when `environment: "mock"`.
   */
  readonly mock?: VenlyFundflowMock;

  constructor(options: FundflowClientOptions) {
    if (options.environment === "mock") {
      // Zero network by construction: no TokenManager, no HttpClient, no fetch.
      const transport = new FundflowMockTransport();
      this.http = transport;
      this.mock = transport;
    } else {
      const env = FUNDFLOW_URLS[options.environment ?? "production"];
      const fetchImpl = options.fetch ?? fetch;
      const tokenManager = new TokenManager({
        tokenUrl: options.tokenUrl ?? env.token,
        clientId: options.clientId,
        clientSecret: options.clientSecret,
        fetch: fetchImpl,
        // Short enough that a call can still try a second time within its own deadline.
        timeoutMs: Math.min(Math.ceil((options.timeoutMs ?? 60_000) / 3), 15_000),
      });
      this.http = new HttpClient({
        baseUrl: options.baseUrl ?? env.base,
        tokenManager,
        fetch: fetchImpl,
        maxAttempts: options.maxAttempts,
        timeoutMs: options.timeoutMs,
        deduplicates: false,
        onEvent: options.onEvent,
      });
    }
    const api: Api = new Operations(this.http, fundflowOperations);
    this.rampRequests = new RampRequestsResource(api);
    this.fees = new FeesResource(api);
    this.referenceData = new ReferenceDataResource(api);
    this.bankAccounts = new CompanyBankAccountsResource(api);
    this.companyWallets = new CompanyWalletsResource(api);
  }

  /**
   * Escape hatch for endpoints without a named wrapper. Auth, deadline and
   * errors still apply; the result is the raw envelope, unchecked.
   */
  request<T = unknown>(method: string, path: string, options?: RequestOptions): Promise<T> {
    return this.http.request<T>(method, path, options);
  }
}

export class RampRequestsResource {
  constructor(private readonly api: Api) {}

  list(query?: Query<"getAll">, opts?: CallOptions): Promise<Page<schemas["RampRequestListItem"]>> {
    return this.api.page("getAll", { query }, opts);
  }

  iterate(query?: Omit<Query<"getAll">, "page">): AsyncGenerator<schemas["RampRequestListItem"]> {
    return iteratePages((p: PageParams) => this.list({ ...query, ...p }), { size: query?.size });
  }

  create(
    body: Amounts<schemas["CreateRampRequestRequest"], "amount">,
    opts?: CallOptions,
  ): Promise<schemas["RampRequestDto"]> {
    return this.api.one("create", { body }, opts);
  }

  get(id: string, opts?: CallOptions): Promise<schemas["RampRequestDto"]> {
    return this.api.one("getById_2", { path: { id } }, opts);
  }

  /**
   * Four-eyes: approver must differ from the creator. Pass the optimistic-
   * locking `{ version }` read from `get()` to guard concurrent edits.
   */
  approve(
    id: string,
    body?: schemas["UpdateWithOptimisticLockingRequest"],
    opts?: CallOptions,
  ): Promise<schemas["RampRequestDto"]> {
    return this.api.one("approveRampRequest", { path: { id }, body }, opts);
  }

  reject(
    id: string,
    body?: schemas["UpdateWithOptimisticLockingRequest"],
    opts?: CallOptions,
  ): Promise<schemas["RampRequestDto"]> {
    return this.api.one("rejectRampRequest", { path: { id }, body }, opts);
  }

  cancel(
    id: string,
    body?: schemas["UpdateWithOptimisticLockingRequest"],
    opts?: CallOptions,
  ): Promise<schemas["RampRequestDto"]> {
    return this.api.one("cancelRampRequest", { path: { id }, body }, opts);
  }

  setAmount(
    id: string,
    body: Amounts<schemas["EditRampAmountRequest"], "amount">,
    opts?: CallOptions,
  ): Promise<schemas["RampRequestDto"]> {
    return this.api.one("editRampRequestAmount", { path: { id }, body }, opts);
  }

  /** The original name of `setTxHash`; both reach the same operation. */
  initiate(
    id: string,
    body: schemas["UpdateRampRequestTransactionHashRequest"],
    opts?: CallOptions,
  ): Promise<schemas["RampRequestDto"]> {
    return this.api.one("updateTxHash", { path: { id }, body }, opts);
  }

  setTxHash(
    id: string,
    body: schemas["UpdateRampRequestTransactionHashRequest"],
    opts?: CallOptions,
  ): Promise<schemas["RampRequestDto"]> {
    return this.api.one("updateTxHash_1", { path: { id }, body }, opts);
  }

  onRampPairs(opts?: CallOptions): Promise<schemas["OnRampPair"][]> {
    return this.api.array("getOnRampPairs", {}, opts);
  }

  offRampPairs(opts?: CallOptions): Promise<schemas["OffRampPair"][]> {
    return this.api.array("getOffRampPairs", {}, opts);
  }

  /** CSV export of ramp requests (audit trail). Returns the raw CSV string. */
  export(query?: Query<"exportRampRequests">, opts?: CallOptions): Promise<string> {
    return this.api.raw("exportRampRequests", { query }, { ...opts, headers: { Accept: "text/csv", ...opts?.headers } });
  }
}

export class FeesResource {
  constructor(private readonly api: Api) {}

  calculate(
    body: Amounts<schemas["CalculateFeeRequest"], "amount">,
    opts?: CallOptions,
  ): Promise<schemas["CalculatedFeeDto"]> {
    return this.api.one("calculatedFee", { body }, opts);
  }

  listCompanyFees(opts?: CallOptions): Promise<schemas["FeeDto"][]> {
    return this.api.array("getCompanyFees", {}, opts);
  }
}

export class ReferenceDataResource {
  constructor(private readonly api: Api) {}

  fiatCurrencies(opts?: CallOptions): Promise<schemas["FiatCurrencyDto"][]> {
    return this.api.array("getAll_3", {}, opts);
  }

  cryptoCurrencies(opts?: CallOptions): Promise<schemas["CryptoCurrencyDto"][]> {
    return this.api.array("getAll_5", {}, opts);
  }

  /** The API answers with one object; the array around it is this SDK's. */
  async chains(opts?: CallOptions): Promise<schemas["SupportedChainsDto"][]> {
    return [await this.api.one("getSupportedChains", {}, opts)];
  }

  fiatCurrency(id: string, opts?: CallOptions): Promise<schemas["FiatCurrencyDto"]> {
    return this.api.one("getById_3", { path: { id } }, opts);
  }

  cryptoCurrency(id: string, opts?: CallOptions): Promise<schemas["CryptoCurrencyDto"]> {
    return this.api.one("getById_4", { path: { id } }, opts);
  }

  /** Venly's deposit wallets: where ownership-proof and off-ramp crypto go. */
  depositWallets(query?: { chain?: string }, opts?: CallOptions): Promise<schemas["DepositWalletDto"][]> {
    return this.api.array("getAll_4", { query }, opts);
  }

  /** Which bank-account types/countries/currencies whitelisting accepts. */
  bankAccountConfig(opts?: CallOptions): Promise<schemas["BankAccountConfigDto"]> {
    return this.api.one("getAccountTypes", {}, opts);
  }
}

/**
 * Company bank-account detail as the wire actually returns it: the base DTO
 * plus the per-variant fields (iban/bic for EUR_SEPA, accountNumber/sortCode
 * for GBP_*, accountNumber/routingNumber for USD_*, currency for OTHER_SWIFT).
 *
 * Deliberately NOT the generated oneOf union: the spec's discriminator
 * mapping emits variant type names (e.g. "EurSepaCompanyBankAccountDto") as
 * the discriminator values, which is not what the API sends. The base DTO's
 * own `bankAccountType` enum ("EUR_SEPA", ...) is the real discriminator.
 * Tracked as a contract-hygiene item on the API side.
 */
export type CompanyBankAccountDetails = schemas["CompanyBankAccountDto"] & {
  iban?: string;
  bic?: string;
  intermediaryBic?: string;
  intermediaryBankName?: string;
  accountNumber?: string;
  sortCode?: string;
  routingNumber?: string;
  bankStreetAddress?: string;
  bankCity?: string;
  bankPostalCode?: string;
  currency?: string;
};

/** Create input: common required fields plus the chosen variant's fields. */
export type CreateCompanyBankAccountInput = schemas["CreateCompanyBankAccountRequest"] & {
  iban?: string;
  bic?: string;
  intermediaryBic?: string;
  intermediaryBankName?: string;
  accountNumber?: string;
  sortCode?: string;
  routingNumber?: string;
  bankStreetAddress?: string;
  bankCity?: string;
  bankPostalCode?: string;
  beneficiaryState?: string;
  email?: string;
  phoneNumber?: string;
  currency?: string;
};

export class CompanyBankAccountsResource {
  constructor(private readonly api: Api) {}

  /**
   * Whitelisted destinations for OFF_RAMP payouts. Accounts are created
   * PENDING and must reach VERIFIED before a ramp request can target them.
   */
  list(query?: Query<"getAll_2">, opts?: CallOptions): Promise<Page<schemas["CompanyBankAccountListItem"]>> {
    return this.api.page("getAll_2", { query }, opts);
  }

  create(body: CreateCompanyBankAccountInput, opts?: CallOptions): Promise<CompanyBankAccountDetails> {
    return this.api.one("create_2", { body }, opts);
  }

  get(id: string, opts?: CallOptions): Promise<CompanyBankAccountDetails> {
    return this.api.one("getById_1", { path: { id } }, opts);
  }

  /** Only the display name is mutable; carries the optimistic-locking version. */
  update(
    id: string,
    body: schemas["UpdateCompanyBankAccountRequest"],
    opts?: CallOptions,
  ): Promise<CompanyBankAccountDetails> {
    return this.api.one("update_1", { path: { id }, body }, opts);
  }
}

export class CompanyWalletsResource {
  constructor(private readonly api: Api) {}

  /**
   * Whitelisted destinations for ON_RAMP crypto. Wallets are created PENDING;
   * ownership is proven out-of-band (a small transfer from the wallet to a
   * Venly deposit wallet) before they reach VERIFIED.
   */
  list(query?: Query<"getAll_1">, opts?: CallOptions): Promise<Page<schemas["CompanyWalletListItem"]>> {
    return this.api.page("getAll_1", { query }, opts);
  }

  create(body: schemas["CreateCompanyWalletRequest"], opts?: CallOptions): Promise<schemas["CompanyWalletDto"]> {
    return this.api.one("create_1", { body }, opts);
  }

  get(id: string, opts?: CallOptions): Promise<schemas["CompanyWalletDto"]> {
    return this.api.one("getById", { path: { id } }, opts);
  }

  /** Only the description is mutable; carries the optimistic-locking version. */
  update(
    id: string,
    body: schemas["UpdateCompanyWalletRequest"],
    opts?: CallOptions,
  ): Promise<schemas["CompanyWalletDto"]> {
    return this.api.one("update", { path: { id }, body }, opts);
  }
}
