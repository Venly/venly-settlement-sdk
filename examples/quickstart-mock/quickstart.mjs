#!/usr/bin/env node
// Venly Finance SDK quickstart, mock mode: no credentials, no network.
//   npm install @venlyfinance/sdk && node quickstart.mjs
//
// Creates a customer, plays the verification step, gives the customer a EUR IBAN,
// funds it with a simulated incoming bank transfer, sends 25 EUR to another
// account and follows the transfer to COMPLETED.
import { VenlyFinanceClient, transferState } from "@venlyfinance/sdk";

const venly = new VenlyFinanceClient({ environment: "mock" });
const step = (n, text) => console.log(`${n}. ${text}`);

// 1. Onboard a customer and open an account (its wallet is created with it)
const party = await venly.parties.create({
  partyType: "INDIVIDUAL", firstName: "Ada", lastName: "Lovelace",
});
const account = await venly.accounts.create({
  externalId: "customer-42", chain: "BASE", partyId: party.id,
});
step(1, `Customer created: party ${party.id} is ${party.kycStatus}, account ${account.id}`);

// 2. Verification. Live, Venly verifies the account; in mock mode you play that step.
venly.mock.advanceVerification(account.id);
step(2, `Account verification: ${(await venly.accounts.get(account.id)).kycStatus}`);

// 3. Give the account a EUR IBAN. Incoming EUR turns into the IBAN's target asset.
const iban = await venly.virtualBankAccounts.create(account.id, {
  name: "EUR receipts", inCurrency: "EUR", targetCryptocurrency: "EURC",
  idempotencyKey: crypto.randomUUID(),
});
step(3, `EUR IBAN ${iban.id}, payment reference ${iban.referenceCode}`);

// 4. Fund it the way money really arrives: a credit lands on the IBAN.
venly.mock.simulations.inbound.credit(iban.id, 500);
const wallets = await venly.wallets.list(account.id);
const balances = wallets.items;
step(4, `Funded: ${balances.map((b) => `${b.exact?.available ?? b.amount.available} ${b.asset}`).join(", ")} available`);

// 5. Send 25 EUR to another account on the platform.
const accounts = await venly.accounts.list();
const receiver = accounts.items.find((a) => a.name === "Acme – Treasury");
const transfer = await venly.transfers.createFiat(account.id, {
  receiverAccountId: receiver.id, currency: "EUR", amount: 25,
  idempotencyKey: crypto.randomUUID(),
});
step(5, `Transfer ${transfer.id} is ${transfer.status} (${transferState(transfer).phase})`);

// 6. Follow it to completion.
venly.mock.advanceTransfer(transfer.id);
const done = await venly.transfers.get(account.id, transfer.id);
step(6, `Transfer is ${done.status} (${transferState(done).phase})`);

venly.mock.simulations.ledger.verify();
const phase = transferState(done).phase;
if (phase !== "succeeded") {
  console.error(`Unexpected final phase: ${phase}`);
  process.exit(1);
}
console.log("\nDone. The mock ledger balances.");
console.log("This flow is mock-only: the venly.mock calls and the seeded receiver account do not exist in staging.");
console.log("For staging, see the README section \"Quickstart\" and start with a read such as accounts.list().");
