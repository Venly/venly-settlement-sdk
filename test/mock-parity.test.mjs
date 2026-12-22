// The mock answers with what the API would send. Every operation either returns
// a response that validates against the contract, field for field, or is listed
// below as not simulated.
import test from "node:test";
import assert from "node:assert/strict";
import { VenlyFinanceClient, FundflowClient, demoCast } from "../dist/esm/index.js";
import { financeOperations } from "../dist/esm/generated/finance-operations.js";
import { fundflowOperations } from "../dist/esm/generated/fundflow-operations.js";
import { contract } from "./schema.mjs";
import { fundflowUnwrapped } from "./methods.mjs";

/** Need state this mock does not model. They answer 404 with the list of known routes. */
const NOT_SIMULATED = [
  "createPartyKycCompletionLink", "createPartyPartnerTermsLink", "prepareVirtualBankAccountOwnershipProof",
  "verifyWalletAllowances", "listWebhookDeliveries", "getWebhookDelivery", "resendWebhookDelivery",
  "getOwnCompany", "listApiCredentials", "createApiCredential", "rotateApiCredentialSecret",
  "updateApiCredentialStatus", "listInvoices", "getInvoice", "downloadInvoice",
];

const MAIN = "a10c2d31-2222-4b20-8c63-000000000001";
const PAYOUTS = "a10c2d31-2222-4b20-8c63-000000000005";
const ORG = "0b54e9f1-1111-4a10-9b52-000000000002";
const PENDING_PARTY = "0b54e9f1-1111-4a10-9b52-000000000003";
const ROUTE = "pr9e3b21-cccc-4f20-8da3-000000000001";
const PROOF_ROUTE = "pr9e3b21-cccc-4f20-8da3-000000000002";

/** Runs a scripted session and records the raw envelope of every mock answer. */
async function record(client, session) {
  const answers = [];
  const transport = client.mock;
  const request = transport.request.bind(transport);
  transport.request = async (method, path, options) => {
    const envelope = await request(method, path, options);
    if (options?.operation) answers.push([options.operation.id, envelope]);
    return envelope;
  };
  await session(client);
  return answers;
}

const bankAddress = { street1: "Main Street 1", city: "Berlin", region: "BE", postalCode: "10115", country: "DE" };

async function financeSession(f) {
  const { mock } = f;
  const party = await f.parties.create({ partyType: "INDIVIDUAL", firstName: "Ada", lastName: "Byron" });
  await f.parties.list();
  await f.parties.get(party.id);
  await f.parties.update(party.id, { firstName: "Augusta", version: party.version });
  await f.parties.createVerificationLink(PENDING_PARTY);
  await f.parties.ivVerification(ORG);
  await f.parties.ivVerification(party.id);
  await f.parties.kycStatus(party.id);
  await f.parties.partnerOnboarding(ORG);
  await f.parties.requestPartnerOnboarding(ORG);
  await f.parties.partnerTerms(ORG);
  mock.advanceVerification(party.id);
  const account = await f.accounts.create({ externalId: "parity-1", chain: "BASE", name: "Parity", partyId: party.id });
  mock.advanceVerification(account.id);
  await f.accounts.list();
  await f.accounts.get(account.id);
  await f.accounts.listPartyRoles(MAIN);
  await f.accounts.addPartyRole(account.id, { partyId: ORG, roleType: "PAYOUT_RECIPIENT" });
  await f.accounts.removePartyRole(account.id, ORG);
  await f.wallets.list(MAIN);
  await f.wallets.list(account.id);
  const vba = await f.virtualBankAccounts.create(MAIN, { name: "EUR", inCurrency: "EUR", targetCryptocurrency: "USDC" });
  await f.virtualBankAccounts.list(MAIN);
  await f.virtualBankAccounts.get(MAIN, vba.id);
  const credit = mock.simulations.inbound.credit(vba.id, 100.25);
  await f.payIns.list({ accountId: MAIN });
  await f.payIns.get(credit.id);
  await f.virtualBankAccounts.close(MAIN, vba.id);
  const session = await f.paymentSessions.create(MAIN, {
    inAmount: "100.00", inCurrency: "EUR", outCryptocurrency: "USDC", callbackUrl: "https://example.com/cb",
  });
  await f.paymentSessions.list(MAIN);
  await f.paymentSessions.get(MAIN, session.id);
  const settle = { amount: 25, currency: "USD" };
  const cardProviderReference = { type: "CARD", referenceId: "ACC-1" };
  const paymentRequestReference = { externalId: "auth-1", cardProviderReference };
  await f.paymentRequests.create(MAIN, settle);
  await f.paymentRequests.createByCardProvider({ cardProviderReference, paymentRequest: settle });
  await f.paymentRequests.update("pr-1", { amount: 20, currency: "USD" });
  await f.paymentRequests.updateByReference({ paymentRequestReference, amount: 20, currency: "USD" });
  await f.paymentRequests.settle("pr-1", settle);
  await f.paymentRequests.settleByReference({ paymentRequestReference, ...settle });
  await f.paymentRequests.reverse("pr-1", { reason: "MERCHANT_VOID" });
  await f.paymentRequests.reverseByReference({ paymentRequestReference, reason: "MERCHANT_VOID" });
  await f.paymentRequests.resolveShortfall("pr-1", {});
  await f.paymentRequests.resolveShortfallByReference({ paymentRequestReference });
  const transfer = await f.transfers.createCrypto(MAIN, {
    receiverAccountId: PAYOUTS, chain: "BASE", asset: "USDC", amount: "10.5",
  });
  await f.transfers.createFiat(MAIN, { receiverAccountId: PAYOUTS, currency: "EUR", amount: 5 });
  await f.transfers.list(MAIN);
  await f.transfers.get(MAIN, transfer.id);
  await f.permits.getMessages(MAIN, "w-1");
  await f.permits.submit(MAIN, "w-1", {
    supportedAssetId: "sa1b4e77-9999-4c90-bdd0-000000000001", signature: "0xsigned",
  });
  await f.allowances.list(MAIN, "w-1");
  await f.supportedAssets.list();
  await f.supportedAssets.listForAccount(MAIN);
  const bank = await f.payoutBankAccounts.register(ORG, {
    rail: "SEPA", fiatCurrency: "EUR", label: "Supplier", accountHolderName: "Supplier GmbH",
    railDetails: { iban: "DE89370400440532013000" }, bankName: "Bank", bankAddress,
  });
  await f.payoutBankAccounts.list(ORG);
  await f.payoutBankAccounts.get(ORG, bank.id);
  mock.advancePayoutBankAccount(bank.id);
  await f.payoutRoutes.create(PAYOUTS, { payoutBankAccountId: bank.id, depositAsset: { chain: "BASE", name: "USDC" } });
  await f.payoutRoutes.list(PAYOUTS);
  const { message } = await f.payoutRoutes.prepareOwnershipProof(PAYOUTS, PROOF_ROUTE);
  await f.payoutRoutes.completeOwnershipProof(PAYOUTS, PROOF_ROUTE, { message, signature: "0xsigned" });
  const payout = await f.payouts.request(PAYOUTS, { payoutRouteId: ROUTE, cryptoAmount: "12.50" });
  for (const status of ["SENDING", "PROVIDER_PROCESSING", "COMPLETED", "RETURNED"]) {
    mock.advancePayout(payout.id, status);
    await f.payouts.get(PAYOUTS, payout.id);
  }
  await f.payouts.list(PAYOUTS);
  const hook = await f.webhooks.create({
    url: "https://example.com/hook", authenticationMethod: { type: "API_KEY", headerName: "X-Key", apiKey: "secret-value" },
  });
  await f.webhooks.list();
  await f.webhooks.get(hook.id);
  await f.webhooks.update(hook.id, {
    url: "https://example.com/hook", authenticationMethod: { type: "BASIC_AUTHENTICATION", username: "u", password: "secret-value" },
  });
  await f.webhooks.ping(hook.id);
  await f.webhooks.delete(hook.id);
  await f.parties.delete(party.id);
}

async function fundflowSession(f) {
  const { items } = await f.rampRequests.list();
  await f.rampRequests.get(items[0].id);
  const wallet = (await f.companyWallets.list()).items.find((w) => w.id);
  const bank = (await f.bankAccounts.list()).items.find((b) => b.id);
  const pair = { fiatCurrencyId: (await f.referenceData.fiatCurrencies())[0].id, cryptoCurrencyId: (await f.referenceData.cryptoCurrencies())[0].id };
  void pair;
  await f.companyWallets.get(wallet.id);
  await f.bankAccounts.get(bank.id);
  await f.referenceData.chains();
  await f.referenceData.depositWallets();
  await f.referenceData.bankAccountConfig();
  await f.referenceData.fiatCurrency(pair.fiatCurrencyId);
  await f.referenceData.cryptoCurrency(pair.cryptoCurrencyId);
  await f.rampRequests.onRampPairs();
  await f.rampRequests.offRampPairs();
  await f.rampRequests.export();
  await f.fees.listCompanyFees();
  await f.fees.calculate({ amount: 100, type: "ON_RAMP" });
}

function validate(api, answers) {
  const { operations, success, problems } = contract(api);
  return answers.flatMap(([id, envelope]) => {
    const { schema } = success(operations[id].op);
    return schema && typeof envelope === "object" ? problems(schema, envelope).map((p) => `${id}: ${p}`) : [];
  });
}

test("finance mock: every simulated answer validates against the contract", async () => {
  const answers = await record(new VenlyFinanceClient({ environment: "mock" }), financeSession);
  assert.deepEqual([...new Set(validate("finance", answers))], []);
  const covered = new Set(answers.map(([id]) => id));
  assert.deepEqual(
    Object.keys(financeOperations).filter((id) => !covered.has(id)).sort(),
    [...NOT_SIMULATED].sort(),
    "an operation is neither exercised here nor listed as not simulated",
  );
});

test("finance mock: the demo cast validates against the contract too", async () => {
  const f = new VenlyFinanceClient({ environment: "mock" });
  f.mock.simulations.seed(demoCast);
  const answers = await record(f, async () => {
    for (const { id } of (await f.parties.list()).items) {
      await f.parties.get(id);
      await f.parties.ivVerification(id);
      await f.payoutBankAccounts.list(id);
    }
    for (const { id } of (await f.accounts.list()).items) {
      await f.wallets.list(id);
      await f.transfers.list(id);
      await f.payoutRoutes.list(id);
      for (const payout of (await f.payouts.list(id)).items) await f.payouts.get(id, payout.id);
    }
    await f.webhooks.list();
  });
  assert.deepEqual([...new Set(validate("finance", answers))], []);
});

test("fundflow mock: every read validates against the contract", async () => {
  const answers = await record(new FundflowClient({ environment: "mock" }), fundflowSession);
  assert.deepEqual([...new Set(validate("fundflow", answers))], []);
  assert.ok(Object.keys(fundflowOperations).length > fundflowUnwrapped.length);
});

test("an operation the mock does not simulate says so instead of inventing an answer", async () => {
  const f = new VenlyFinanceClient({ environment: "mock" });
  await assert.rejects(f.company.get(), /No mock fixture for GET \/company/);
});
