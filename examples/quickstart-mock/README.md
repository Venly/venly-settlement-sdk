# Quickstart (mock mode)

Run the Venly Finance SDK end to end without credentials or network access.

```bash
npm install
npm start
```

Or from an empty folder, with the published package:

```bash
npm init -y && npm pkg set type=module
npm install @venlyfinance/sdk
curl -fsSLO https://raw.githubusercontent.com/Venly/venly-settlement-sdk/main/examples/quickstart-mock/quickstart.mjs
node quickstart.mjs
```

What it does, all in the SDK's mock mode:

1. Creates a customer (`parties.create`) and an account (`accounts.create`).
2. Plays the verification step (`mock.advanceVerification`). Live, Venly verifies the account; creating a party starts KYC/KYB, it does not complete it.
3. Gives the account a EUR IBAN (`virtualBankAccounts.create`) whose target asset is EURC.
4. Funds it with a simulated incoming bank transfer (`mock.simulations.inbound.credit`).
5. Sends 25 EUR to another account (`transfers.createFiat`). The transfer starts `PENDING`.
6. Moves it to `COMPLETED` (`mock.advanceTransfer`) and checks the mock ledger balances.

Everything here is simulated. The `mock` calls and the seeded receiver account exist only in mock mode. For staging, create the client with `environment: "staging"` plus `clientId` and `clientSecret`, leave out the `mock` calls, and see the root README section "Quickstart" for what staging needs: Venly verification, the funding method Venly confirms for your staging tenant, a receiver account in your tenant, and polling the transfer status.
