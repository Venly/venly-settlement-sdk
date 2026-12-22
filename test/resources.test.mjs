import test from "node:test";
import assert from "node:assert/strict";
import { VenlyFinanceClient, FundflowClient } from "../dist/esm/index.js";
import { mockFetch, jsonResponse, clientOptions } from "./helpers.mjs";

test("finance: staging environment picks the staging base URL", async () => {
  const fetch = mockFetch(() => jsonResponse({ success: true, result: [] }));
  const client = new VenlyFinanceClient(clientOptions(fetch));

  await client.accounts.list();

  assert.ok(
    fetch.apiCalls()[0].url.startsWith("https://api-staging.venlyfinance.com/v1/accounts"),
  );
  assert.ok(fetch.calls[0].url.startsWith("https://login-staging.venly.io/"));
});

// Regression net for the v0.1.0 stale-spec bug: the base and token URLs are
// pinned to the exact strings in the live published specs. A mocked-transport
// suite cannot catch a wrong hardcoded URL any other way.
test("finance: production and staging URLs are pinned to the live spec values", async () => {
  const expectations = [
    {
      environment: "production",
      base: "https://api.venlyfinance.com/v1/accounts",
      token: "https://login.venly.io/auth/realms/VenlyFinance/protocol/openid-connect/token",
    },
    {
      environment: "staging",
      base: "https://api-staging.venlyfinance.com/v1/accounts",
      token:
        "https://login-staging.venly.io/auth/realms/VenlyFinance/protocol/openid-connect/token",
    },
  ];
  for (const { environment, base, token } of expectations) {
    const fetch = mockFetch(() => jsonResponse({ success: true, result: [] }));
    const client = new VenlyFinanceClient({
      clientId: "id",
      clientSecret: "secret",
      environment,
      fetch,
    });
    await client.accounts.list();
    assert.ok(
      fetch.apiCalls()[0].url.startsWith(base),
      `${environment} base URL drifted: ${fetch.apiCalls()[0].url}`,
    );
    assert.equal(fetch.calls[0].url, token, `${environment} token URL drifted`);
  }
});

test("finance: envelope is unwrapped so methods return the result directly", async () => {
  const fetch = mockFetch(() =>
    jsonResponse({ success: true, result: { id: "acc-1", status: "ACTIVE" } }),
  );
  const client = new VenlyFinanceClient(clientOptions(fetch));

  const account = await client.accounts.get("acc-1");
  assert.deepEqual(account, { id: "acc-1", status: "ACTIVE" });
});

test("finance: happy path per resource namespace hits the right path/method", async () => {
  const fetch = mockFetch((url, { method }) => {
    const path = new URL(url).pathname;
    if (method === "GET") return jsonResponse({ success: true, result: [] });
    if (path.endsWith("/payment-requests/settlements")) {
      return jsonResponse({ success: true, result: [{ index: 0, paymentRequest: { id: "pr-1" } }] });
    }
    return jsonResponse({ success: true, result: { id: "pr-1" } });
  });
  const client = new VenlyFinanceClient(clientOptions(fetch));

  await client.parties.create({ partyType: "INDIVIDUAL", firstName: "A", lastName: "B" });
  await client.wallets.list("acc-1");
  await client.virtualBankAccounts.create("acc-1", { name: "EUR", inCurrency: "EUR" });
  await client.paymentSessions.create("acc-1", {});
  await client.paymentRequests.createByCardProvider({});
  await client.paymentRequests.settle("pr-1", {});
  await client.paymentRequests.reverse("pr-1", {});
  await client.paymentRequests.settleByReference({});
  await client.paymentRequests.reverseByReference({});
  await client.paymentRequests.update("pr-1", {});
  await client.transfers.createFiat("acc-1", {});
  await client.permits.submit("acc-1", "w-1", {});
  await client.allowances.list("acc-1", "w-1");

  const seen = fetch.apiCalls().map((c) => {
    const u = new URL(c.url);
    return `${c.init.method} ${u.pathname}`;
  });
  assert.deepEqual(seen, [
    "POST /v1/parties",
    "GET /v1/accounts/acc-1/wallets",
    "POST /v1/accounts/acc-1/virtual-bank-accounts",
    "POST /v1/accounts/acc-1/fiat-to-crypto/payment-sessions",
    "POST /v1/payment-requests",
    "POST /v1/payment-requests/pr-1/settlements",
    "POST /v1/payment-requests/pr-1/reversal",
    "POST /v1/payment-requests/settlements",
    "POST /v1/payment-requests/reversals",
    "PATCH /v1/payment-requests/pr-1",
    "POST /v1/accounts/acc-1/transfers/fiat",
    "POST /v1/accounts/acc-1/wallets/w-1/permits",
    "GET /v1/accounts/acc-1/wallets/w-1/allowances",
  ]);
});

test("finance: request() escape hatch applies auth and idempotency", async () => {
  const fetch = mockFetch(() => jsonResponse({ ok: true }));
  const client = new VenlyFinanceClient(clientOptions(fetch));

  const res = await client.request("POST", "/some/unwrapped/endpoint", { body: { x: 1 } });
  assert.deepEqual(res, { ok: true });

  const call = fetch.apiCalls()[0];
  assert.ok(call.init.headers["Authorization"].startsWith("Bearer "));
  assert.ok(call.init.headers["Idempotency-Key"]);
  assert.equal(call.init.body, JSON.stringify({ x: 1 }));
});

test("fundflow: ramp request lifecycle paths", async () => {
  const fetch = mockFetch((url) => {
    const id = new URL(url).pathname.match(/ramp-requests\/([^/]+)/)?.[1] ?? "r-1";
    return jsonResponse({ success: true, result: { id } });
  });
  const client = new FundflowClient(clientOptions(fetch));

  await client.rampRequests.create({});
  await client.rampRequests.approve("r-1");
  await client.rampRequests.reject("r-2");
  await client.rampRequests.setAmount("r-3", { amount: 10 });
  await client.fees.calculate({});

  const seen = fetch.apiCalls().map((c) => `${c.init.method} ${new URL(c.url).pathname}`);
  assert.deepEqual(seen, [
    "POST /v1/ramp-requests",
    "POST /v1/ramp-requests/r-1/approve",
    "POST /v1/ramp-requests/r-2/reject",
    "PUT /v1/ramp-requests/r-3/amount",
    "POST /v1/fees/calculate",
  ]);
  assert.ok(fetch.apiCalls()[0].url.startsWith("https://api-fundflow-staging.venly.io/"));
});

test("fundflow: reference data unwraps arrays", async () => {
  const fetch = mockFetch(() =>
    jsonResponse({ success: true, result: [{ symbol: "USDC" }, { symbol: "EURC" }] }),
  );
  const client = new FundflowClient(clientOptions(fetch));

  const currencies = await client.referenceData.cryptoCurrencies();
  assert.equal(currencies.length, 2);
  assert.equal(currencies[0].symbol, "USDC");
});

test("cjs: the CommonJS build is requireable", async () => {
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const cjs = require("../dist/cjs/index.js");
  assert.equal(typeof cjs.VenlyFinanceClient, "function");
  assert.equal(typeof cjs.FundflowClient, "function");
  assert.equal(typeof cjs.VenlyApiError, "function");
});
