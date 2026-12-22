// What a failure leaves behind. The rule under test: the SDK never repeats a
// request the API would carry out twice, and an error always says whether the
// money may have moved and which key makes a retry safe.
import test from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import {
  VenlyFinanceClient, FundflowClient, VenlyApiError, VenlyAuthError, VenlyConnectionError,
  VenlyError, VenlyRequestError, VenlyResponseError, VenlyTimeoutError, TokenManager, exactDecimal,
} from "../dist/esm/index.js";
import { financeOperations } from "../dist/esm/generated/finance-operations.js";
import { fundflowOperations } from "../dist/esm/generated/fundflow-operations.js";
import { mockFetch, jsonResponse, tokenResponse, clientOptions, requested } from "./helpers.mjs";

const ok = (result, init) => jsonResponse({ success: true, result }, init);
const refusal = (status, code, headers) => jsonResponse({ success: false, errors: [{ code, message: code }] }, { status, headers });
const PAYOUT = { payoutRouteId: "r-1", cryptoAmount: 100 };
const payout = { id: "p-1", accountId: "acc-1", status: "REQUESTED" };

/** A client whose answers come from a list, one per attempt. Functions run; errors are thrown. */
function scripted(Client, answers, extra) {
  const fetch = mockFetch((url, init, calls) => {
    const next = answers[calls.filter((c) => c.kind === "api").length - 1];
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next(url, init) : next;
  });
  return { client: new Client(clientOptions(fetch, extra)), fetch };
}
const finance = (answers, extra) => scripted(VenlyFinanceClient, answers, extra);
const fundflow = (answers, extra) => scripted(FundflowClient, answers, extra);
const dropped = () => new TypeError("socket hang up");
const failure = async (promise) => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail("expected a rejection");
};
const bodies = (fetch) => fetch.apiCalls().map((c) => JSON.parse(c.init.body));

// ── Repeating writes ───────────────────────────────────────────────────

test("a write the API does not deduplicate is sent once, whatever happens to the answer", async () => {
  const writes = {
    "webhooks.create": (c) => c.webhooks.create({ url: "https://x.example", authenticationMethod: { type: "API_KEY", headerName: "k", apiKey: "s" } }),
    "parties.create": (c) => c.parties.create({ partyType: "INDIVIDUAL" }),
    "payoutRoutes.create": (c) => c.payoutRoutes.create("acc-1", {}),
    "payoutBankAccounts.register": (c) => c.payoutBankAccounts.register("p-1", {}),
  };
  for (const [name, call] of Object.entries(writes)) {
    for (const answer of [dropped(), refusal(502, "bad-gateway"), refusal(503, "unavailable"), refusal(504, "timeout")]) {
      const { client, fetch } = finance([answer, ok({ id: "second" })]);
      const error = await failure(call(client));
      assert.equal(fetch.apiCalls().length, 1, `${name} must not be repeated`);
      assert.equal(error.outcome, "unknown");
      assert.equal(error.idempotencyKey, undefined, "no key to offer: the API would ignore it");
    }
  }
});

test("fundflow: a ramp request is never created twice, nor an approval repeated", async () => {
  for (const answer of [dropped(), refusal(503, "unavailable")]) {
    const created = fundflow([answer, ok({ id: "second" })]);
    assert.equal((await failure(created.client.rampRequests.create({ amount: 1 }))).outcome, "unknown");
    assert.equal(created.fetch.apiCalls().length, 1);
    const approved = fundflow([answer, ok({ id: "r-1" })]);
    assert.equal((await failure(approved.client.rampRequests.approve("r-1", { version: 1 }))).outcome, "unknown");
    assert.equal(approved.fetch.apiCalls().length, 1);
  }
});

test("the operation table marks exactly the operations the API deduplicates as keyed", () => {
  const keyed = (table) => Object.entries(table).filter(([, o]) => o.retry === "keyed").map(([id]) => id).sort();
  assert.deepEqual(keyed(fundflowOperations), []);
  const documented = ["createCryptoTransfer", "createFiatTransfer", "createPayInSession", "createVirtualBankAccount", "requestPayout"];
  const cards = Object.entries(financeOperations).filter(([, o]) => o.path.includes("payment-requests")).map(([id]) => id);
  assert.deepEqual(keyed(financeOperations), [...documented, ...cards].sort());
});

test("a keyed write is repeated with the same key and body until it is answered", async () => {
  const { client, fetch } = finance([dropped(), refusal(503, "unavailable"), ok(payout)]);
  const result = await client.payouts.request("acc-1", PAYOUT);
  assert.equal(result.id, "p-1");
  const sent = bodies(fetch);
  assert.equal(sent.length, 3);
  assert.ok(sent[0].idempotencyKey);
  assert.deepEqual(sent[1], sent[0]);
  assert.deepEqual(sent[2], sent[0]);
});

test("an unclear payout hands back the key that makes trying again safe", async () => {
  const { client, fetch } = finance([dropped(), dropped(), dropped(), ok(payout)]);
  const error = await failure(client.payouts.request("acc-1", PAYOUT));
  assert.ok(error instanceof VenlyConnectionError && error instanceof VenlyError);
  assert.equal(error.outcome, "unknown");
  assert.equal(error.attempts, 3);
  assert.equal(error.cause.message, "socket hang up");
  assert.equal(error.idempotencyKey, bodies(fetch)[0].idempotencyKey);

  await client.payouts.request("acc-1", PAYOUT, { idempotencyKey: error.idempotencyKey });
  assert.deepEqual(bodies(fetch)[3], bodies(fetch)[0], "the retry is the same request");
});

test("409 idempotency-conflict means still running: wait, then take the original answer", async () => {
  const { client, fetch } = finance([dropped(), refusal(409, "idempotency-conflict"), ok(payout)]);
  assert.equal((await client.payouts.request("acc-1", PAYOUT)).id, "p-1");
  assert.equal(fetch.apiCalls().length, 3);

  const stuck = finance(Array(3).fill(refusal(409, "idempotency-conflict")).map((r) => () => r.clone()));
  assert.equal((await failure(stuck.client.payouts.request("acc-1", PAYOUT))).outcome, "unknown");
  const stale = finance([refusal(409, "concurrent-modification")]);
  assert.equal((await failure(stale.client.parties.update("p-1", {}))).outcome, "not_applied");
  assert.equal(stale.fetch.apiCalls().length, 1, "a stale version is not transient");
});

test("422 idempotency-conflict never proves that nothing was paid", async () => {
  // The original failed, or the key was used for a different body that went through.
  const { client } = finance([dropped(), refusal(422, "idempotency-conflict")]);
  const error = await failure(client.payouts.request("acc-1", PAYOUT));
  assert.equal(error.code, "idempotency-conflict");
  assert.equal(error.outcome, "unknown");
});

test("a later refusal does not hide that an earlier attempt may have gone through", async () => {
  for (const last of [refusal(400, "invalid-request"), refusal(403, "forbidden"), refusal(429, "slow-down")]) {
    const { client } = finance([dropped(), last], { maxAttempts: 2 });
    assert.equal((await failure(client.payouts.request("acc-1", PAYOUT))).outcome, "unknown");
  }
});

test("a plain refusal is final and says nothing happened", async () => {
  const { client, fetch } = finance([refusal(422, "route-not-active")]);
  const error = await failure(client.payouts.request("acc-1", PAYOUT));
  assert.equal(error.outcome, "not_applied");
  assert.equal(error.code, "route-not-active");
  assert.equal(fetch.apiCalls().length, 1);
});

test("429 and a refused connection are retried for every write: nothing was processed", async () => {
  const refused = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
  for (const first of [refusal(429, "slow-down"), refused]) {
    const { client, fetch } = finance([first, ok({ id: "p-1" })]);
    assert.equal((await client.parties.create({ partyType: "INDIVIDUAL" })).id, "p-1");
    assert.equal(fetch.apiCalls().length, 2);
  }
  const never = finance([refused, refused], { maxAttempts: 2 });
  assert.equal((await failure(never.client.parties.create({}))).outcome, "not_applied");
});

test("client.request() repeats a POST only when its body carries a key", async () => {
  const plain = finance([refusal(503, "x"), ok({})]);
  await assert.rejects(plain.client.request("POST", "/new-thing", { body: { a: 1 }, idempotencyKey: "header-only" }), VenlyApiError);
  assert.equal(plain.fetch.apiCalls().length, 1, "the header alone protects nothing");
  const keyed = finance([refusal(503, "x"), ok({})]);
  await keyed.client.request("POST", "/new-thing", { body: { idempotencyKey: "k" } });
  assert.equal(keyed.fetch.apiCalls().length, 2);
});

test("the key on an error is always the one the API saw", async () => {
  const raw = finance([refusal(503, "x"), refusal(503, "x"), refusal(503, "x")]);
  const error = await failure(raw.client.request("POST", "/new-thing", { body: { idempotencyKey: "in-body" }, idempotencyKey: "in-header" }));
  assert.equal(error.idempotencyKey, "in-body");
  assert.equal(raw.fetch.apiCalls()[0].init.headers["Idempotency-Key"], "in-body");

  const nested = finance([refusal(500, "x")]);
  const card = { idempotencyKey: "outer", cardProviderReference: {}, paymentRequest: { amount: 1, currency: "USD", idempotencyKey: "inner" } };
  assert.equal((await failure(nested.client.paymentRequests.createByCardProvider(card))).idempotencyKey, "inner");

  const item = (idempotencyKey) => ({ paymentRequestReference: {}, amount: 1, currency: "USD", idempotencyKey });
  for (const answer of [ok([]), dropped()]) {
    const one = finance([answer, answer, answer].map((a) => (a instanceof Error ? a : () => a.clone())));
    const single = await failure(one.client.paymentRequests.settleByReference(item(undefined)));
    assert.notEqual(single.outcome, "not_applied");
    assert.equal(single.idempotencyKey, bodies(one.fetch)[0][0].idempotencyKey);
    const two = finance([answer, answer, answer].map((a) => (a instanceof Error ? a : () => a.clone())));
    const several = await failure(two.client.paymentRequests.settleBatchByReference([item("a"), item("b")]));
    assert.equal(several.idempotencyKey, undefined, "two keys, so the caller has to use its own");
  }
});

test("losing the token after an unclear attempt does not turn it into a refusal", async () => {
  const fetch = mockFetch(() => refusal(502, "bad-gateway"), {
    tokens: (n) => (n === 1 ? tokenResponse({ expiresIn: -10 }) : jsonResponse({ error: "invalid_client" }, { status: 401 })),
  });
  const error = await failure(new VenlyFinanceClient(clientOptions(fetch)).payouts.request("acc-1", PAYOUT));
  assert.equal(error.outcome, "unknown");
  assert.ok(error.idempotencyKey);
  assert.ok(error.cause instanceof VenlyAuthError);
});

test("a key refused on a fresh call says nothing about the request that used it first", async () => {
  const { client } = finance([refusal(422, "idempotency-conflict")]);
  const error = await failure(client.payouts.request("acc-1", { ...PAYOUT, idempotencyKey: "bill-7" }));
  assert.equal(error.outcome, "unknown", "the first request may have been paid, with a slightly different body");
});

test("client.request() classifies by what the API does, however it is called", async () => {
  const lower = finance([refusal(503, "x"), ok({})]);
  await failure(lower.client.request("post", "/parties", { body: {} }));
  assert.equal(lower.fetch.apiCalls().length, 1);
  assert.equal(lower.fetch.apiCalls()[0].init.method, "POST");
  const ramp = fundflow([refusal(503, "x"), ok({})]);
  await failure(ramp.client.request("POST", "/v1/ramp-requests", { body: { amount: 5, idempotencyKey: "k" } }));
  assert.equal(ramp.fetch.apiCalls().length, 1, "Fundflow ignores the key");
  const known = finance([refusal(503, "x"), ok({})]);
  await failure(known.client.request("POST", "/parties", { body: { idempotencyKey: "k" } }));
  assert.equal(known.fetch.apiCalls().length, 1, "this operation ignores the key");
  const versioned = fundflow([refusal(503, "x"), ok({})]);
  await failure(versioned.client.request("PUT", "/v1/ramp-requests/r/amount", { body: { amount: 5, version: 2 } }));
  assert.equal(versioned.fetch.apiCalls().length, 1);
});

test("empty idempotency keys are refused before sending", async () => {
  const { client, fetch } = finance([]);
  await assert.rejects(client.payouts.request("acc-1", { ...PAYOUT, idempotencyKey: " " }), { code: "invalid-idempotency-key" });
  await assert.rejects(client.payouts.request("acc-1", PAYOUT, { idempotencyKey: "" }), { code: "invalid-idempotency-key" });
  assert.equal(fetch.calls.length, 0);
});

// ── Deadlines, aborts, token ───────────────────────────────────────────

const hang = (_url, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));

test("one deadline covers the whole call and a timed-out payout stays recoverable", async () => {
  const { client } = finance([hang], { timeoutMs: 40 });
  const error = await failure(client.payouts.request("acc-1", PAYOUT));
  assert.ok(error instanceof VenlyTimeoutError);
  assert.equal(error.outcome, "unknown");
  assert.ok(error.idempotencyKey);
});

test("the deadline holds even when fetch ignores the signal or the token endpoint hangs", async () => {
  const deaf = finance([() => new Promise(() => {})], { timeoutMs: 40 });
  assert.ok((await failure(deaf.client.parties.get("p"))) instanceof VenlyTimeoutError);
  const fetch = mockFetch(() => ok({}), { tokens: () => new Promise(() => {}) });
  const error = await failure(new VenlyFinanceClient(clientOptions(fetch, { timeoutMs: 40 })).payouts.request("a", PAYOUT));
  assert.ok(error instanceof VenlyTimeoutError);
  assert.equal(error.outcome, "not_applied", "without a token nothing was sent");
});

test("a very long timeout is long, not instant", async () => {
  for (const timeoutMs of [Infinity, 30 * 24 * 3600 * 1000]) {
    const { client } = finance([async () => { await new Promise((r) => setTimeout(r, 15)); return ok(payout); }], { timeoutMs });
    assert.equal((await client.payouts.request("acc-1", PAYOUT)).id, "p-1");
  }
});

test("a Retry-After past the deadline fails now instead of waiting for nothing", async () => {
  const { client } = finance([refusal(429, "slow-down", { "Retry-After": "120" })], { timeoutMs: 5_000 });
  const started = Date.now();
  assert.equal((await failure(client.parties.list())).status, 429);
  assert.ok(Date.now() - started < 1_000);
});

test("aborting rejects with the caller's reason, before and during a call", async () => {
  const reason = new Error("user left");
  const before = finance([ok(payout)]);
  assert.equal(await failure(before.client.payouts.request("acc-1", PAYOUT, { signal: AbortSignal.abort(reason) })), reason);
  assert.equal(before.fetch.apiCalls().length, 0);
  const during = new AbortController();
  const { client, fetch } = finance([hang]);
  setTimeout(() => during.abort(reason), 20);
  assert.equal(await failure(client.payouts.request("acc-1", PAYOUT, { signal: during.signal })), reason);
  assert.equal(fetch.apiCalls().length, 1);
});

test("a token request that hangs is given up, headers or body, so later calls recover", async () => {
  const stalled = new Response(new ReadableStream({ start() {} }));
  for (const first of [() => new Promise(() => {}), () => stalled]) {
    let requests = 0;
    const tokens = new TokenManager({
      tokenUrl: "https://auth.invalid/token", clientId: "a", clientSecret: "b", timeoutMs: 30,
      fetch: async () => ((requests += 1) === 1 ? first() : tokenResponse()),
    });
    await failure(tokens.getToken());
    assert.equal(await tokens.getToken(), "tok-1");
  }
});

test("a slow token endpoint still works with a short timeout", async () => {
  const fetch = mockFetch((url) => requested(url), { tokens: () => new Promise((resolve) => setTimeout(() => resolve(tokenResponse()), 60)) });
  const client = new VenlyFinanceClient(clientOptions(fetch, { timeoutMs: 120 }));
  assert.equal((await client.parties.get("a")).id, "a");
  assert.equal(fetch.tokenCallCount(), 1);
});

test("aborting with no reason at all is still an abort", async () => {
  const controller = new AbortController();
  const { client } = finance([hang]);
  setTimeout(() => controller.abort(null), 10);
  assert.equal(await failure(client.parties.get("a", { signal: controller.signal })), null);
});

test("aborting never leaves a rejection nobody handles", async () => {
  const loose = [];
  const note = (reason) => loose.push(reason);
  process.on("unhandledRejection", note);
  const during = new AbortController();
  const fetch = mockFetch(() => ok({ id: "a" }), {
    tokens: () => { during.abort(new Error("left")); throw dropped(); },
  });
  const client = new VenlyFinanceClient(clientOptions(fetch));
  await failure(client.parties.get("a", { signal: AbortSignal.abort() }));
  await failure(client.parties.get("a", { signal: during.signal }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  process.off("unhandledRejection", note);
  assert.deepEqual(loose, []);
});

test("a token endpoint that blips is retried; one that refuses the credentials is not", async () => {
  const answers = [() => jsonResponse({}, { status: 503 }), () => { throw dropped(); }, () => tokenResponse()];
  const flaky = mockFetch((url) => requested(url), { tokens: (n) => answers[n - 1]() });
  assert.equal((await new VenlyFinanceClient(clientOptions(flaky)).parties.get("p-1")).id, "p-1");
  assert.equal(flaky.tokenCallCount(), 3);
  const denied = mockFetch(() => ok({}), { tokens: () => jsonResponse({ error: "invalid_client" }, { status: 401 }) });
  assert.ok((await failure(new VenlyFinanceClient(clientOptions(denied)).parties.get("p"))) instanceof VenlyAuthError);
  assert.equal(denied.tokenCallCount(), 1);
});

test("concurrent 401s refresh the token once", async () => {
  let tokens = 0;
  const fetch = mockFetch((url, { headers }) => (headers.Authorization === "Bearer tok-1" ? refusal(401, "unauthenticated") : requested(url)), {
    tokens: () => tokenResponse({ token: `tok-${(tokens += 1)}` }),
  });
  const client = new VenlyFinanceClient(clientOptions(fetch));
  await client.parties.get("warm").catch(() => {});
  tokens = 1;
  await Promise.all(["a", "b", "c"].map((id) => client.parties.get(id)));
  assert.ok(tokens <= 2, `refreshed ${tokens - 1} times`);
});

// ── Answers that cannot be trusted ─────────────────────────────────────

test("a 2xx that is not the requested resource is an error, never undefined", async () => {
  const cases = [
    ["no result", { success: true }],
    ["null result", { success: true, result: null }],
    ["array result", { success: true, result: [] }],
    ["no id", { success: true, result: { status: "COMPLETED", accountId: "acc-1" } }],
    ["another payout", { success: true, result: { ...payout, id: "p-2" } }],
    ["another account's payout", { success: true, result: { ...payout, accountId: "acc-2" } }],
  ];
  for (const [name, body] of cases) {
    const error = await failure(finance([jsonResponse(body)]).client.payouts.get("acc-1", "p-1"));
    assert.ok(error instanceof VenlyResponseError, name);
    assert.equal(error.outcome, "not_applied", "a read changes nothing");
  }
});

test("an error about someone else's payout does not carry it into the logs", async () => {
  const theirs = { ...payout, accountId: "acc-2", payoutRoute: { beneficiary: { accountHolderName: "Jane Doe" } } };
  const error = await failure(finance([ok(theirs)]).client.payouts.get("acc-1", "p-1"));
  assert.equal(error.body, undefined);
  const unreadable = await failure(finance([ok({ accountHolderName: "Jane Doe" })]).client.payouts.get("acc-1", "p-1"));
  assert.ok(unreadable.body, "still there for whoever asks");
  assert.doesNotMatch(inspect(error, { depth: 9 }) + inspect(unreadable, { depth: 9 }) + JSON.stringify(unreadable), /Jane Doe/);
});

test("an accepted payout with an unreadable answer is reported as applied, with its key", async () => {
  for (const answer of [jsonResponse({ success: true }, { status: 201 }), new Response("<html>", { status: 201 })]) {
    const { client, fetch } = finance([answer, ok(payout)]);
    const error = await failure(client.payouts.request("acc-1", PAYOUT));
    assert.ok(error instanceof VenlyResponseError);
    assert.equal(error.outcome, "applied");
    assert.equal(error.idempotencyKey, bodies(fetch)[0].idempotencyKey);
    assert.equal(fetch.apiCalls().length, 1);
  }
});

test("a 200 that says success: false is a failure", async () => {
  const { client } = finance([jsonResponse({ success: false, errors: [{ code: "nope" }] })]);
  const error = await failure(client.payouts.request("acc-1", PAYOUT));
  assert.ok(error instanceof VenlyApiError);
  assert.equal(error.code, "nope");
  assert.equal(error.outcome, "unknown");
});

test("a missing collection is not an empty one", async () => {
  const { client } = finance([jsonResponse({ success: true })]);
  await assert.rejects(client.payoutRoutes.list("acc-1"), /collection is missing/);
  const foreign = finance([ok([{ id: "t-1", senderAccountId: "x", receiverAccountId: "y" }])]);
  await assert.rejects(foreign.client.transfers.list("acc-1"), /different account/);
});

// ── Tenant, account and path scope ─────────────────────────────────────

const TENANT = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const OTHER = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

test("the tenant goes out on every call, one call can override it, and a malformed one never leaves", async () => {
  const fetch = mockFetch((url) => requested(url));
  const client = new VenlyFinanceClient(clientOptions(fetch, { tenantId: TENANT }));
  await client.parties.get("a");
  await client.parties.get("b", { tenantId: OTHER });
  await new VenlyFinanceClient(clientOptions(fetch)).parties.get("c");
  assert.deepEqual(fetch.apiCalls().map((c) => c.init.headers["x-tenant-id"]), [TENANT, OTHER, undefined]);
  await assert.rejects(client.parties.get("d", { tenantId: "acme" }), { code: "invalid-tenant" });
  assert.equal(fetch.apiCalls().length, 3);
});

test("a raw tenant header cannot switch a client to another tenant", async () => {
  const fetch = mockFetch((url) => requested(url));
  const bound = new VenlyFinanceClient(clientOptions(fetch, { tenantId: TENANT }));
  for (const name of ["x-tenant-id", "X-Tenant-ID"]) {
    await assert.rejects(bound.parties.get("a", { headers: { [name]: OTHER } }), { code: "invalid-tenant" });
  }
  assert.equal(fetch.calls.length, 0);
  await new VenlyFinanceClient(clientOptions(fetch)).parties.get("a", { headers: { "X-Tenant-Id": TENANT, "X-Extra": "1" } });
  const { headers } = fetch.apiCalls()[0].init;
  assert.deepEqual(Object.entries(headers).filter(([name]) => /tenant/i.test(name)), [["x-tenant-id", TENANT]], "sent exactly once");
  assert.equal(headers["X-Extra"], "1");
});

test("client.request() keeps the retry rule for an undefined option and a trailing slash", async () => {
  for (const [path, extra] of [["/parties", { retry: undefined }], ["/parties/", {}], ["/parties/?a=1", {}]]) {
    const { client, fetch } = finance([refusal(503, "x"), ok({})]);
    await failure(client.request("POST", path, { body: { idempotencyKey: "k" }, ...extra }));
    assert.equal(fetch.apiCalls().length, 1, path);
  }
  const { client, fetch } = fundflow([refusal(503, "x"), ok({})]);
  await failure(client.request("POST", "/v1/ramp-requests/", { body: { idempotencyKey: "k" }, retry: undefined }));
  assert.equal(fetch.apiCalls().length, 1);
});

test("client.request() sends a payout without a key once, although payouts.request() repeats", async () => {
  for (const body of [{ cryptoAmount: 1 }, { cryptoAmount: 1, idempotencyKey: "" }]) {
    const { client, fetch } = finance([refusal(503, "x"), refusal(503, "x"), refusal(503, "x")]);
    const error = await failure(client.request("POST", "/accounts/acc-1/payouts", { body }));
    assert.equal(fetch.apiCalls().length, 1);
    assert.equal(error.outcome, "unknown");
  }
});

test("client.request() acts for the client's tenant too", async () => {
  const fetch = mockFetch(() => ok([]));
  const client = new VenlyFinanceClient(clientOptions(fetch, { tenantId: TENANT }));
  await client.request("GET", "/pay-ins");
  assert.equal(fetch.apiCalls()[0].init.headers["x-tenant-id"], TENANT);
  await assert.rejects(client.request("GET", "/pay-ins", { headers: { "X-Tenant-Id": OTHER } }), { code: "invalid-tenant" });
});

test("a client bound to accounts reaches nothing else", async () => {
  const answers = { "/pay-ins/mine": { id: "mine", accountId: "ACC-1" }, "/pay-ins/theirs": { id: "theirs", accountId: "acc-2" } };
  const fetch = mockFetch((url) => {
    const { pathname } = new URL(url);
    const payIn = Object.entries(answers).find(([path]) => pathname.endsWith(path))?.[1];
    return payIn ? ok(payIn) : pathname.endsWith("s") ? ok([]) : requested(url);
  });
  const client = new VenlyFinanceClient(clientOptions(fetch, { accountIds: ["acc-1"] }));
  await client.payouts.get("acc-1", "p-1");
  await client.transfers.list("ACC-1");
  await client.payIns.list({ accountId: "acc-1" });
  await client.supportedAssets.list();
  assert.equal((await client.payIns.get("mine")).id, "mine");
  const sent = fetch.apiCalls().length;

  const outside = { name: "VenlyRequestError", code: "account-out-of-scope" };
  await assert.rejects(client.payouts.request("acc-2", PAYOUT), outside);
  await assert.rejects(client.transfers.createCrypto("acc-2", { amount: 1 }), outside);
  await assert.rejects(client.payIns.list(), outside);
  await assert.rejects(client.accounts.list(), outside);
  await assert.rejects(client.parties.get("p-1"), outside);
  await assert.rejects(client.apiCredentials.create({ name: "x" }), outside);
  await assert.rejects(client.request("GET", "/accounts/acc-2"), outside);
  assert.equal(fetch.apiCalls().length, sent, "refused before sending");
  await assert.rejects(client.payIns.get("theirs"), outside);
});

test("IDs cannot change which endpoint is called", async () => {
  const { client, fetch } = finance([requested]);
  for (const id of [undefined, null, "", "  ", ".", ".."]) {
    await assert.rejects(client.payouts.list(id), { code: "invalid-path-parameter" }, String(id));
  }
  assert.equal(fetch.calls.length, 0);
  await client.parties.get("a/../../webhooks?x=1#y");
  assert.ok(fetch.apiCalls()[0].url.endsWith("/parties/a%2F..%2F..%2Fwebhooks%3Fx%3D1%23y"));
});

// ── Amounts ────────────────────────────────────────────────────────────

test("a decimal string reaches the wire digit for digit, as the number the contract asks for", async () => {
  const cases = { "1.000000000000000001": "1.000000000000000001", "10.50": "10.50", "12345678901234567890.123456789012345678": "12345678901234567890.123456789012345678", "1e-18": "0.000000000000000001", "007.50": "7.50", "00": "0", "0.10": "0.10" };
  for (const [given, expected] of Object.entries(cases)) {
    const { client, fetch } = finance([ok(payout)]);
    await client.payouts.request("acc-1", { ...PAYOUT, cryptoAmount: given, idempotencyKey: "k" });
    assert.equal(fetch.apiCalls()[0].init.body, `{"payoutRouteId":"r-1","cryptoAmount":${expected},"idempotencyKey":"k"}`);
  }
});

test("numbers that are already wrong are refused before sending", async () => {
  const { client, fetch } = finance([]);
  for (const cryptoAmount of [0.1 + 0.2, NaN, Infinity, 1.0000000000000002, "", "1,5", "ten", "0x10", " 1", true, {}]) {
    const error = await failure(client.payouts.request("acc-1", { ...PAYOUT, cryptoAmount }));
    assert.ok(error instanceof VenlyRequestError && error.code === "invalid-amount", String(cryptoAmount));
    assert.equal(error.outcome, "not_applied");
  }
  assert.equal(fetch.calls.length, 0);
});

test("ordinary numbers keep working", async () => {
  for (const amount of [100, 25.5, 0.000001, 1e-7, 123456789.123456, 1000000000000000000000]) {
    const { client, fetch } = finance([ok({ id: "t-1" })]);
    await client.transfers.createCrypto("acc-1", { amount, idempotencyKey: "k" });
    assert.equal(bodies(fetch)[0].amount, amount);
  }
});

test("text that looks like a number in another field stays text", async () => {
  const { client, fetch } = finance([ok({ id: "t-1" })]);
  const description = 'invoice "1.000000000000000001" \\ 12345678901234567890';
  await client.transfers.createCrypto("acc-1", { amount: "1.5", description, idempotencyKey: "k" });
  assert.equal(bodies(fetch)[0].description, description);
});

test("exactDecimal gives back digits a JavaScript number dropped", async () => {
  const raw = '{"success":true,"result":{"id":"p-1","accountId":"acc-1","cryptoAmount":1.000000000000000001,"settledFiatAmount":92.50,"note":"12345678901234567890","payoutRoute":{"fee":9007199254740993}}}';
  const { client } = finance([new Response(raw)]);
  const result = await client.payouts.get("acc-1", "p-1");
  assert.equal(result.cryptoAmount, 1);
  assert.equal(exactDecimal(result, "cryptoAmount"), "1.000000000000000001");
  assert.equal(exactDecimal(result, "settledFiatAmount"), "92.5");
  assert.equal(exactDecimal(result.payoutRoute, "fee"), "9007199254740993");
  assert.equal(result.note, "12345678901234567890", "strings are left alone");
  assert.equal(exactDecimal(result, "failureReason"), undefined);
});

// ── Observability ──────────────────────────────────────────────────────

test("events tell the story of a call without IDs, amounts or secrets, and cannot break it", async () => {
  const events = [];
  const { client } = finance(
    [refusal(503, "unavailable", { "X-Correlation-Id": "corr-1" }), ok(payout)],
    { onEvent: (event) => { events.push(event); throw new Error("observer bug"); } },
  );
  await client.payouts.request("acc-1", { ...PAYOUT, idempotencyKey: "secret-key" });
  assert.deepEqual(events.map((e) => [e.type, e.attempt, e.status]), [
    ["request", 1, undefined], ["response", 1, 503], ["retry", 1, 503], ["request", 2, undefined], ["response", 2, 200],
  ]);
  assert.ok(events.every((e) => e.operation === "requestPayout" && e.path === "/accounts/{accountId}/payouts"));
  assert.equal(events[1].correlationId, "corr-1");
  assert.doesNotMatch(JSON.stringify(events), /acc-1|secret|tok-|"r-1"|cryptoAmount/);
});

test("an async observer that fails does not end the process", async () => {
  const loose = [];
  const note = (reason) => loose.push(reason);
  process.on("unhandledRejection", note);
  const { client } = finance([ok(payout)], { onEvent: async () => { throw new Error("observer bug"); } });
  await client.payouts.request("acc-1", PAYOUT);
  await new Promise((resolve) => setTimeout(resolve, 10));
  process.off("unhandledRejection", note);
  assert.deepEqual(loose, []);
});

test("a failure event carries the outcome; errors carry the correlation ID and no credentials", async () => {
  const events = [];
  const { client, fetch } = finance([refusal(500, "internal-error", { "X-Correlation-Id": "corr-9" })], { onEvent: (e) => events.push(e) });
  const error = await failure(client.payouts.request("acc-1", PAYOUT, { correlationId: "mine-1" }));
  assert.equal(error.correlationId, "corr-9");
  assert.equal(fetch.apiCalls()[0].init.headers["X-Correlation-Id"], "mine-1");
  assert.deepEqual([events.at(-1).type, events.at(-1).outcome, events.at(-1).errorCode], ["failure", "unknown", "internal-error"]);
  assert.doesNotMatch(JSON.stringify(error) + error.stack, /test-secret|Bearer|tok-/);
});
