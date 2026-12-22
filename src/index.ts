export { VenlyFinanceClient } from "./finance/client.js";
export type {
  VenlyFinanceClientOptions,
  VenlyFinanceCredentialOptions,
  VenlyFinanceMockOptions,
  FinanceEnvironment,
  VenlyEnvironment,
  CallOptions,
  WalletBalance,
} from "./finance/client.js";
export { FundflowClient } from "./fundflow/client.js";
export type {
  CompanyBankAccountDetails,
  CreateCompanyBankAccountInput,
} from "./fundflow/client.js";
export type {
  FundflowClientOptions,
  FundflowCredentialOptions,
  FundflowMockOptions,
  FundflowEnvironment,
} from "./fundflow/client.js";

export {
  VenlyError,
  VenlyApiError,
  VenlyAuthError,
  VenlyConnectionError,
  VenlyTimeoutError,
  VenlyResponseError,
  VenlyRequestError,
} from "./core/errors.js";
export type { ApiErrorBody, RequestOutcome, VenlyRequestErrorCode } from "./core/errors.js";
export { exactDecimal } from "./core/decimal.js";
export type { DecimalInput } from "./core/decimal.js";
export { payoutState, transferState, payInState } from "./lifecycle.js";
export type { MoneyState } from "./lifecycle.js";
export { parseWebhook, VenlyWebhookError } from "./webhooks.js";
export type { WebhookCredentials, WebhookEvent, WebhookEventType } from "./webhooks.js";
export { TokenManager } from "./core/auth.js";
export { HttpClient } from "./core/http.js";
export type { RequestOptions, RetryClass, Transport, VenlyClientEvent } from "./core/http.js";

export { MockTransport, FinanceMockTransport, FundflowMockTransport, errorPresets, fundflowErrorPresets } from "./mock/index.js";
export type {
  VenlyMock,
  VenlyFinanceMock,
  VenlyFundflowMock,
  MockCall,
  ErrorPresetName,
  ErrorSpec,
  VerificationStatusInput,
  FundflowMockActor,
} from "./mock/index.js";
export {
  seedProfiles,
  demoCast,
  configureFinanceMockDefaults,
  resetFinanceMockDefaults,
  MockLedgerError,
  mockTenantConfig,
} from "./mock/index.js";
export type {
  SeedProfile,
  VenlyFinanceSimulations,
  LedgerSnapshot,
  LedgerRow,
  ChannelInfo,
  MockEvent,
  MockEventType,
  MockPayoutManagementTwin,
  MockPayoutRow,
  MockWebhookDelivery,
  MockDecisionDraft,
  MockDecisionDraftInput,
  MockDecisionRecordType,
  MockTenantConfig,
  MockTenantLanePreference,
  MockTenantPayoutLanePreference,
  MockTenantProviderEnablement,
} from "./mock/index.js";
export { iteratePages } from "./core/pagination.js";
export type { Page, PagingInfo, PageParams } from "./core/pagination.js";

export type { components as FinanceComponents } from "./generated/finance.js";
export type { components as FundflowComponents } from "./generated/fundflow.js";

// ── Named domain types ──────────────────────────────────────────────────
// Aliases for the most-used generated schemas, so consumers write `Party`
// instead of `FinanceComponents["schemas"]["Party"]`.
import type { components as _finance } from "./generated/finance.js";
import type { components as _fundflow } from "./generated/fundflow.js";

type _fs = _finance["schemas"];
export type Party = _fs["Party"];
/** A row of `parties.list`. Verification state is on `parties.get` only. */
export type PartyListItem = _fs["PartyListItem"];
export type PartyRole = _fs["PartyRole"];
export type Account = _fs["Account"];
/** A wallet as `wallets.listWallets` returns it. `wallets.list` gives a `WalletBalance` per asset. */
export type Wallet = _fs["Wallet"];
export type BalanceSummary = NonNullable<import("./finance/client.js").WalletBalance["amount"]>;
export type VirtualBankAccount = _fs["VirtualBankAccount"];
export type PaymentSession = _fs["PaymentSession"];
export type PayIn = _fs["PayIn"];
export type PaymentRequest = _fs["PaymentRequestDto"];
export type PaymentExecution = _fs["PaymentExecutionDto"];
export type Transfer = _fs["Transfer"];
export type PermitMessage = _fs["PermitMessage"];
export type PermitResult = _fs["PermitResult"];
export type Allowance = _fs["Allowance"];
export type Address = _fs["Address"];
export type Pagination = _fs["Pagination"];
export type Payout = _fs["Payout"];
/** A row of `payouts.list`. The beneficiary is on `payouts.get` only. */
export type PayoutSummary = _fs["PayoutSummary"];
export type PayoutRoute = _fs["PayoutRoute"];
export type PayoutBankAccount = _fs["PayoutBankAccount"];
export type SupportedAsset = _fs["SupportedAsset"];
/** Account-scoped supported asset: the tenant row plus `permitStatus`. */
export type AccountSupportedAsset = _fs["AccountSupportedAsset"];
export type Webhook = _fs["Webhook"];
export type WebhookDelivery = _fs["WebhookDelivery"];
export type CreateWebhookRequest = _fs["CreateWebhookRequest"];
export type UpdateWebhookRequest = _fs["UpdateWebhookRequest"];
export type WebhookAuthenticationMethod = NonNullable<_fs["Webhook"]["authenticationMethod"]>;
export type PartyIvVerification = _fs["PartyIvVerification"];
export type PartyVerificationLink = _fs["PartyVerificationLink"];
export type CreatePartyRequest = _fs["CreatePartyRequest"];
export type UpdatePartyRequest = _fs["UpdatePartyRequest"];
export type CreateAccountRequest = _fs["CreateAccountRequest"];
export type AddPartyRoleRequest = _fs["AddPartyRoleRequest"];
export type CreateVirtualBankAccountRequest = _fs["CreateVirtualBankAccountRequest"];
export type CreatePayInSessionRequest = _fs["CreatePayInSessionRequest"];
export type CreatePaymentRequestInput = _fs["CreatePaymentRequestInput"];
export type CreateFiatTransferInput = _fs["CreateFiatTransferInput"];
export type CreateCryptoTransferInput = _fs["CreateCryptoTransferInput"];
export type CreatePayoutRequest = _fs["CreatePayoutRequest"];
export type RegisterPayoutBankAccountRequest = _fs["RegisterPayoutBankAccountRequest"];

type _ffs = _fundflow["schemas"];
export type RampRequest = _ffs["RampRequestDto"];
export type FiatCurrency = _ffs["FiatCurrencyDto"];
export type CryptoCurrency = _ffs["CryptoCurrencyDto"];
export type Fee = _ffs["FeeDto"];
export type RampRequestListItem = _ffs["RampRequestListItem"];
export type RampRequestEvent = _ffs["RampRequestEventDto"];
export type CreateRampRequestRequest = _ffs["CreateRampRequestRequest"];
export type CalculatedFee = _ffs["CalculatedFeeDto"];
export type CompanyWallet = _ffs["CompanyWalletDto"];
export type CompanyWalletListItem = _ffs["CompanyWalletListItem"];
export type CompanyBankAccountListItem = _ffs["CompanyBankAccountListItem"];
export type CreateCompanyWalletRequest = _ffs["CreateCompanyWalletRequest"];
export type DepositWallet = _ffs["DepositWalletDto"];
export type BankAccountConfig = _ffs["BankAccountConfigDto"];
