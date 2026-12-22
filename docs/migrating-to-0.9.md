# Migrating to 0.9

## Upgrade if you create anything

Versions 0.4 to 0.8 resolve to `undefined` when these calls succeed:

- `payouts.request`
- `virtualBankAccounts.create`
- `paymentRequests.create`, `createByCardProvider`, `update`, `settle`, `reverse`, `reverseByReference`

The API carried the request out; only the answer was lost. If you worked around it
by sending again with a new key, look for duplicates:
`payouts.iterate(accountId)` lists what was created.

Three more calls were wrong against the live API and are fixed:

| Call | Before | Now |
|---|---|---|
| `wallets.list` | rows without `asset` or `amount`, read as a zero balance | one row per asset, with the wallet's `walletId` and `chain` |
| `webhooks.create`, `update` | the typed `authenticationMethod.type` names were answered with 400 | `API_KEY` and `BASIC_AUTHENTICATION`; the old names are translated |
| `paymentRequests.settleByReference` | sent one object where the API takes a list | sends a list; `settleBatchByReference` takes several |

`referenceData.chains()` failed on use, and the Fundflow `staging` token URL
pointed at the wrong host.

## Things to change

**Retries.** The SDK no longer repeats a write the API would carry out twice:
parties, accounts, beneficiaries, routes, webhooks and everything in Fundflow. You
will see an error with `outcome: "unknown"` where 0.8 silently sent the request
again. Read the resource before trying once more.

**Errors.** A lost connection used to surface as the raw `fetch` error. It is now a
`VenlyConnectionError` with the original on `cause`. `VenlyApiError` and
`VenlyAuthError` keep their fields.

**Untrustworthy answers throw.** You get a `VenlyResponseError` where 0.8 returned
`undefined` or `[]`, and also when the resource has no ID, is not the one you asked for,
or belongs to another account or party. The error's `body` does not show up in logs, and
is left out when the data is not yours. `list()` still reports `resultPresent: false`.

**Tenant header.** `headers: { "x-tenant-id": … }` still works. It must be a UUID and must
not contradict `tenantId`.

**Amounts.** `0.1 + 0.2`, `NaN` and other numbers that are not what they look like
are refused before sending. Pass decimal strings. Plain numbers of up to 15 digits
work as before.

**Deadline.** A call gives up after 60 seconds in total. Set `timeoutMs` to change it.

**Node 20.** Earlier versions declared Node 18, where every write failed because it has no
global `crypto`.

## Things the compiler will point out

- `payoutBankAccounts.register` requires what the API requires: `label`, `bankName`,
  the full `bankAddress`, and the details for the chosen rail.
- `parties.list` rows have no verification state and `payouts.list` rows no
  beneficiary. The API never sent them there; use `get`.
- `payout.failureReason` is a set of codes, such as `RETURNED_BY_BANK`. Treat an
  unfamiliar one as unknown.
- Pay-in sessions end at `PAYMENT_RECEIVED`. Follow the money with `payIns`.
- Payment-request amounts have `crypto` as a decimal string.
- Fields the API can send as `null` are typed that way, so `!== undefined` is no longer
  enough. On `Payout`: `rail`, `settledFiatAmount`, `sendTxHash`, `completedAt`,
  `failureReason`. On `PayoutRoute`: `depositAddress`. On `VirtualBankAccount`: the bank
  details and `referenceCode`. On `Webhook`: `name`.
- Webhook `authenticationMethod.type` is `"API_KEY"` or `"BASIC_AUTHENTICATION"`. The old
  names still work at runtime but no longer compile.
- `FinanceComponents["schemas"]` keeps the 0.8 names as aliases, except the
  `IdempotentResponse…` types, which described something the API does not send, and the
  helpers `BatchItemFailure`, `CardProvider`, `Reference`, `Sort`, `SortOrder` and
  `ResponseEnvelope`.

## Mock mode

The mock now answers with the shapes above and is validated against the contract.
Tests that relied on the old ones, or that registered beneficiaries without a bank
address, need the same corrections as production code. A reused idempotency key is
`422 idempotency-conflict`, as documented, where the mock used to say 409.
