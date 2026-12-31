/**
 * The opt-in sandbox-write profile, proven per tool through the MCP client.
 * Mock stays the default. QA/staging alone never writes. The profile needs
 * the separate flag plus dedicated test credentials, refuses production and
 * base-URL overrides, requires caller-supplied idempotency keys where the
 * API deduplicates, and keeps prepare_decision and quote_x402_payment
 * mock-only. No test here touches a network: the client is the in-memory
 * double, so "no client call" proves no request was built.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  IDEMPOTENCY_KEY_TOOLS,
  MOCK_ONLY_WRITE_TOOLS,
  SANDBOX_WRITE_TOOLS,
  checkWriteGate,
  findUnexpectedParam,
} from "../src/safety.ts";
import { SANDBOX_WRITES_FLAG, sandboxWritesEnabled } from "../src/constants.ts";
import { makeHarness, callToolJson, MockVenlyClient } from "./helpers.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";

const SANDBOX_ENV = {
  VENLY_ENV: "staging",
  [SANDBOX_WRITES_FLAG]: "true",
  VENLY_CLIENT_ID: "test-tenant-id",
  VENLY_CLIENT_SECRET: "test-tenant-secret",
} as const;

/** Allow-listed tools with a minimal valid argument set for sandbox calls. */
const SANDBOX_CALLS: Record<string, Record<string, unknown>> = {
  create_party: { partyType: "ORGANISATION", name: "Sandbox Tenant BV" },
  create_account: { externalId: "acct-x", chain: "BASE", partyId: "party-1" },
  create_virtual_bank_account: {
    accountId: "acct-1",
    name: "EUR Receipts",
    inCurrency: "EUR",
    targetCryptocurrency: "USDC",
    idempotencyKey: "vban-key-1",
  },
  create_fiat_transfer: {
    senderAccountId: "acct-1",
    receiverAccountId: "acct-2",
    currency: "EUR",
    amount: 25,
    idempotencyKey: "fiat-key-1",
  },
  create_crypto_transfer: {
    senderAccountId: "acct-1",
    receiverAccountId: "acct-2",
    chain: "BASE",
    asset: "USDC",
    amount: 10,
    idempotencyKey: "crypto-key-1",
  },
  approve_ramp_request: { id: "rr-1", version: 1 },
  reject_ramp_request: { id: "rr-1", version: 1 },
  create_payment_session: {
    accountId: "acct-1",
    inAmount: "250.00",
    inCurrency: "EUR",
    outCryptocurrency: "USDC",
    callbackUrl: "https://example.com/webhooks/pay-in",
    idempotencyKey: "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  },
  register_payout_bank_account: {
    partyId: "party-1",
    rail: "SEPA",
    fiatCurrency: "EUR",
    label: "Supplier",
    accountHolderName: "Supplier GmbH",
    bankName: "Supplier Bank AG",
    bankAddress: { street1: "Main Street 1", city: "Berlin", region: "BE", postalCode: "10115", country: "DE" },
    iban: "DE89370400440532013000",
    bic: "DEUTDEDBFRA",
  },
  create_payout_route: {
    accountId: "acct-1",
    payoutBankAccountId: "pba-1",
    chain: "BASE",
    asset: "USDC",
  },
  prepare_payout_ownership_proof: { accountId: "acct-1", routeId: "route-1" },
  complete_payout_ownership_proof: {
    accountId: "acct-1",
    routeId: "route-1",
    message: "sign me",
    signature: "0xsigned",
  },
  request_payout: {
    accountId: "acct-1",
    payoutRouteId: "route-1",
    cryptoAmount: 10,
    idempotencyKey: "payout-key-1",
  },
};

const MOCK_ONLY_CALLS: Record<string, Record<string, unknown>> = {
  prepare_decision: {
    recordType: "verification",
    recordId: "acct-1",
    proposal: "Approve verification",
    reason: "Evidence complete.",
  },
  quote_x402_payment: { action: "stage_transfer", amount: "1.50", payTo: "0xabc" },
};

test("the allow-list and the mock-only list partition the write tools", () => {
  for (const tool of Object.keys(SANDBOX_CALLS)) {
    assert.ok(SANDBOX_WRITE_TOOLS.has(tool), `${tool} must be sandbox-capable`);
    assert.ok(!MOCK_ONLY_WRITE_TOOLS.has(tool), `${tool} must not be mock-only`);
  }
  for (const tool of Object.keys(MOCK_ONLY_CALLS)) {
    assert.ok(MOCK_ONLY_WRITE_TOOLS.has(tool), `${tool} must stay mock-only`);
    assert.ok(!SANDBOX_WRITE_TOOLS.has(tool), `${tool} must not be sandbox-capable`);
  }
  for (const tool of IDEMPOTENCY_KEY_TOOLS) {
    assert.ok(SANDBOX_WRITE_TOOLS.has(tool), `${tool} needs sandbox access to require a key`);
  }
});

test("only true or 1 enables the sandbox-write flag", () => {
  assert.equal(sandboxWritesEnabled({ [SANDBOX_WRITES_FLAG]: "true" }), true);
  assert.equal(sandboxWritesEnabled({ [SANDBOX_WRITES_FLAG]: "TRUE" }), true);
  assert.equal(sandboxWritesEnabled({ [SANDBOX_WRITES_FLAG]: "1" }), true);
  assert.equal(sandboxWritesEnabled({ [SANDBOX_WRITES_FLAG]: "yes" }), false);
  assert.equal(sandboxWritesEnabled({ [SANDBOX_WRITES_FLAG]: "enabled" }), false);
  assert.equal(sandboxWritesEnabled({}), false);
});

// ── The profile executes, per tool, and reports the real environment ───────

for (const [tool, args] of Object.entries(SANDBOX_CALLS)) {
  test(`${tool} executes on staging under the sandbox-write profile`, async () => {
    const h = await makeHarness({ ...SANDBOX_ENV });
    const result = await callToolJson(h.client, tool, { ...args });
    assert.equal(result.isError, false, `${tool} must execute, got ${JSON.stringify(result.data)}`);
    assert.equal(result.data.environment, "staging");
    assert.equal(result.data.mode, "staging");
    assert.equal(result.data.dryRun, false);
    assert.ok(h.mock.calls.length > 0, `${tool} must reach the client`);
    await h.close();
  });
}

test("create_party executes on qa and reports qa, not mock", async () => {
  const h = await makeHarness({ ...SANDBOX_ENV, VENLY_ENV: "qa" });
  const result = await callToolJson(h.client, "create_party", {
    partyType: "ORGANISATION",
    name: "QA Tenant BV",
  });
  assert.equal(result.isError, false);
  assert.equal(result.data.environment, "qa");
  assert.equal(result.data.mode, "qa");
  await h.close();
});

// ── The environment alone never arms writes ────────────────────────────────

for (const [tool, args] of Object.entries(SANDBOX_CALLS)) {
  test(`${tool} still refuses qa with credentials but without the flag`, async () => {
    const h = await makeHarness({
      VENLY_ENV: "qa",
      VENLY_CLIENT_ID: "test-tenant-id",
      VENLY_CLIENT_SECRET: "test-tenant-secret",
    });
    const result = await callToolJson(h.client, tool, { ...args, confirm: true });
    assert.equal(result.isError, true, `${tool} must refuse without the opt-in flag`);
    assert.match(String(result.raw.content?.[0]?.text ?? ""), /No request was sent/i);
    assert.equal(h.mock.calls.length, 0, `${tool} must not touch the client`);
    await h.close();
  });
}

// ── Production refuses even with the flag, per tool ────────────────────────

for (const [tool, args] of Object.entries({ ...SANDBOX_CALLS, ...MOCK_ONLY_CALLS })) {
  test(`${tool} refuses production even with the sandbox-write flag`, async () => {
    const h = await makeHarness({
      ...SANDBOX_ENV,
      VENLY_ENV: "production",
    });
    const result = await callToolJson(h.client, tool, { ...args });
    assert.equal(result.isError, true, `${tool} must refuse production`);
    assert.match(String(result.raw.content?.[0]?.text ?? ""), /production/i);
    assert.equal(h.mock.calls.length, 0, `${tool} must not touch the client`);
    await h.close();
  });
}

// ── Pinned destinations and dedicated credentials, per tool ────────────────

for (const [tool, args] of Object.entries(SANDBOX_CALLS)) {
  test(`${tool} refuses a base-URL override under the sandbox-write profile`, async () => {
    const h = await makeHarness({
      ...SANDBOX_ENV,
      VENLY_FINANCE_BASE_URL: "https://api.venlyfinance.com/v1",
    });
    const result = await callToolJson(h.client, tool, { ...args });
    assert.equal(result.isError, true, `${tool} must refuse an override`);
    assert.match(String(result.raw.content?.[0]?.text ?? ""), /VENLY_FINANCE_BASE_URL/);
    assert.equal(h.mock.calls.length, 0);
    await h.close();
  });

  test(`${tool} refuses the sandbox-write profile without test credentials`, async () => {
    const h = await makeHarness({
      VENLY_ENV: "staging",
      [SANDBOX_WRITES_FLAG]: "true",
    });
    const result = await callToolJson(h.client, tool, { ...args });
    assert.equal(result.isError, true, `${tool} must refuse without credentials`);
    assert.match(String(result.raw.content?.[0]?.text ?? ""), /VENLY_CLIENT_ID/);
    assert.equal(h.mock.calls.length, 0);
    await h.close();
  });
}

// ── Mock-only tools stay mock-only ─────────────────────────────────────────

for (const [tool, args] of Object.entries(MOCK_ONLY_CALLS)) {
  test(`${tool} stays mock-only under the sandbox-write profile`, async () => {
    const h = await makeHarness({ ...SANDBOX_ENV });
    const result = await callToolJson(h.client, tool, { ...args });
    assert.equal(result.isError, true, `${tool} must refuse on staging`);
    assert.match(String(result.raw.content?.[0]?.text ?? ""), /mock sandbox/i);
    assert.equal(h.mock.calls.length, 0);
    await h.close();
  });

  test(`${tool} still executes in mock with the flag set`, async () => {
    const h = await makeHarness({
      VENLY_ENV: "mock",
      [SANDBOX_WRITES_FLAG]: "true",
    });
    const result = await callToolJson(h.client, tool, { ...args });
    assert.equal(result.isError, false, `${tool} must keep working in mock`);
    await h.close();
  });
}

// ── Idempotency: caller-supplied keys in sandbox, minting only in mock ─────

for (const tool of IDEMPOTENCY_KEY_TOOLS) {
  test(`${tool} refuses the sandbox-write profile without an idempotencyKey`, async () => {
    const args = { ...SANDBOX_CALLS[tool] };
    delete args.idempotencyKey;
    const h = await makeHarness({ ...SANDBOX_ENV });
    const result = await callToolJson(h.client, tool, args);
    assert.equal(result.isError, true, `${tool} must refuse without a caller key`);
    assert.match(String(result.raw.content?.[0]?.text ?? ""), /idempotencyKey/);
    assert.equal(h.mock.calls.length, 0);
    await h.close();
  });

  test(`${tool} still mints a key in mock when the caller omits one`, async () => {
    const args = { ...SANDBOX_CALLS[tool] };
    delete args.idempotencyKey;
    const h = await makeHarness({ VENLY_ENV: "mock" });
    const result = await callToolJson(h.client, tool, args);
    assert.equal(result.isError, false, `${tool} must keep mock behaviour`);
    assert.equal(result.data.environment, "mock");
    await h.close();
  });
}

test("a caller key reaches the client verbatim, so a retry reuses one instruction", async () => {
  const h = await makeHarness({ ...SANDBOX_ENV });
  const args = {
    senderAccountId: "acct-1",
    receiverAccountId: "acct-2",
    currency: "EUR",
    amount: 25,
    idempotencyKey: "order-42-attempt-1",
  };
  const first = await callToolJson(h.client, "create_fiat_transfer", args);
  assert.equal(first.isError, false);
  const firstKey = (h.mock.lastBody.createFiatTransfer as { idempotencyKey?: string }).idempotencyKey;
  // The lost-response retry: same call, same key.
  const second = await callToolJson(h.client, "create_fiat_transfer", args);
  assert.equal(second.isError, false);
  const secondKey = (h.mock.lastBody.createFiatTransfer as { idempotencyKey?: string }).idempotencyKey;
  assert.equal(firstKey, "order-42-attempt-1");
  assert.equal(secondKey, "order-42-attempt-1");
  await h.close();
});

test("the gate names the missing-key rule without touching the client", () => {
  const refusal = checkWriteGate(
    "create_fiat_transfer",
    { senderAccountId: "a", receiverAccountId: "b", currency: "EUR", amount: 1 },
    { ...SANDBOX_ENV },
    { allowedFields: ["senderAccountId", "receiverAccountId", "currency", "amount", "idempotencyKey"] },
  );
  assert.ok(refusal);
  assert.equal(refusal.rule, "missing-idempotency-key");
});

// ── Unknown and credential-shaped fields refuse before any client call ─────

test("an unknown clientSecret field refuses in mock instead of being stripped", async () => {
  const h = await makeHarness({ VENLY_ENV: "mock" });
  const result = await callToolJson(h.client, "create_party", {
    partyType: "ORGANISATION",
    name: "Acme",
    clientSecret: "not-a-tool-argument",
  });
  assert.equal(result.isError, true);
  assert.match(String(result.raw.content?.[0]?.text ?? ""), /credential/i);
  assert.equal(h.mock.calls.length, 0);
  await h.close();
});

test("an unknown clientSecret field refuses under the sandbox-write profile", async () => {
  const h = await makeHarness({ ...SANDBOX_ENV });
  const result = await callToolJson(h.client, "create_fiat_transfer", {
    ...SANDBOX_CALLS.create_fiat_transfer,
    clientSecret: "not-a-tool-argument",
  });
  assert.equal(result.isError, true);
  assert.match(String(result.raw.content?.[0]?.text ?? ""), /credential/i);
  assert.equal(h.mock.calls.length, 0);
  await h.close();
});

test("a credential-shaped field nested in an inline party refuses", async () => {
  const h = await makeHarness({ VENLY_ENV: "mock" });
  const result = await callToolJson(h.client, "create_account", {
    externalId: "acct-x",
    chain: "BASE",
    party: { partyType: "ORGANISATION", name: "Acme", privateKey: "0x" + "ab".repeat(32) },
  });
  assert.equal(result.isError, true);
  assert.match(String(result.raw.content?.[0]?.text ?? ""), /credential/i);
  assert.equal(h.mock.calls.length, 0);
  await h.close();
});

test("an unexpected benign field refuses instead of being dropped", async () => {
  const h = await makeHarness({ ...SANDBOX_ENV });
  const result = await callToolJson(h.client, "create_party", {
    partyType: "ORGANISATION",
    name: "Acme",
    nickname: "acme",
  });
  assert.equal(result.isError, true);
  assert.match(String(result.raw.content?.[0]?.text ?? ""), /unexpected parameter "nickname"/);
  assert.equal(h.mock.calls.length, 0);
  await h.close();
});

test("findUnexpectedParam names the first undocumented field", () => {
  assert.equal(findUnexpectedParam({ a: 1, b: 2 }, ["a", "b"]), null);
  assert.equal(findUnexpectedParam({ a: 1, clientSecret: "x" }, ["a"]), "clientSecret");
  assert.equal(findUnexpectedParam("not-an-object", ["a"]), null);
});

// ── The flag never changes mock behaviour ──────────────────────────────────

test("mock writes still execute with the flag set and report mock", async () => {
  const h = await makeHarness({
    VENLY_ENV: "mock",
    [SANDBOX_WRITES_FLAG]: "true",
  });
  const result = await callToolJson(h.client, "create_party", {
    partyType: "ORGANISATION",
    name: "Acme",
  });
  assert.equal(result.isError, false);
  assert.equal(result.data.mode, "mock");
  assert.equal(result.data.environment, "mock");
  await h.close();
});

test("a nested unexpected field refuses and does not call the client", async () => {
  const h = await makeHarness({ ...SANDBOX_ENV });
  const result = await callToolJson(h.client, "create_account", {
    externalId: "acct-x",
    chain: "BASE",
    party: { partyType: "ORGANISATION", name: "Acme", nickname: "extra" },
  });
  assert.equal(result.isError, true);
  assert.match(String(result.raw.content?.[0]?.text ?? ""), /unexpected parameter "party\.nickname"/);
  assert.equal(h.mock.calls.length, 0);
  await h.close();
});

test("an empty-string top-level field refuses", async () => {
  const h = await makeHarness({ ...SANDBOX_ENV });
  const result = await callToolJson(h.client, "create_party", {
    partyType: "ORGANISATION",
    name: "Acme",
    "": 1,
  });
  assert.equal(result.isError, true);
  assert.match(String(result.raw.content?.[0]?.text ?? ""), /unexpected parameter/);
  assert.equal(h.mock.calls.length, 0);
  await h.close();
});

test("a whitespace-only idempotency key refuses in the sandbox-write profile", async () => {
  const h = await makeHarness({ ...SANDBOX_ENV });
  const result = await callToolJson(h.client, "create_fiat_transfer", {
    ...SANDBOX_CALLS.create_fiat_transfer,
    idempotencyKey: "   ",
  });
  assert.equal(result.isError, true);
  assert.match(String(result.raw.content?.[0]?.text ?? ""), /idempotencyKey/);
  assert.equal(h.mock.calls.length, 0);
  await h.close();
});

test("a non-UUID payment-session key refuses in the sandbox-write profile", async () => {
  const h = await makeHarness({ ...SANDBOX_ENV });
  const result = await callToolJson(h.client, "create_payment_session", {
    ...SANDBOX_CALLS.create_payment_session,
    idempotencyKey: "session-key-1",
  });
  assert.equal(result.isError, true);
  assert.match(String(result.raw.content?.[0]?.text ?? ""), /UUID/);
  assert.equal(h.mock.calls.length, 0);
  await h.close();
});

async function connectMock(clientImpl: MockVenlyClient, env: Record<string, string | undefined>) {
  const server = createServer({ client: clientImpl, env });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "lost-response", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

const LOST_RESPONSE_TOOLS = [
  "create_virtual_bank_account",
  "create_fiat_transfer",
  "create_crypto_transfer",
  "create_payment_session",
  "request_payout",
] as const;

for (const tool of LOST_RESPONSE_TOOLS) {
  test(tool + " stores one instruction when the first sandbox response is lost", async () => {
    const mock = new MockVenlyClient();
    const stored = new Map<string, unknown>();
    let lost = false;
    const keys: string[] = [];
    const wrap = (method: string, bodyIndex: number) => {
      const original = (mock as any)[method].bind(mock);
      (mock as any)[method] = async (...args: any[]) => {
        const body = args[bodyIndex] ?? {};
        const key = String(body.idempotencyKey ?? "");
        keys.push(key);
        if (!stored.has(key)) stored.set(key, await original(...args));
        const record = stored.get(key);
        if (!lost) {
          lost = true;
          throw new Error("response lost after the instruction was stored");
        }
        return record;
      };
    };
    if (tool === "create_virtual_bank_account") wrap("createVirtualBankAccount", 1);
    if (tool === "create_fiat_transfer") wrap("createCurrentFiatTransfer", 1);
    if (tool === "create_crypto_transfer") wrap("createCryptoTransfer", 1);
    if (tool === "create_payment_session") wrap("createPayInSession", 1);
    if (tool === "request_payout") wrap("requestPayout", 1);

    const h = await connectMock(mock, { ...SANDBOX_ENV });
    const args = { ...SANDBOX_CALLS[tool] };
    const first = await callToolJson(h.client, tool, args);
    assert.equal(first.isError, true, tool + " first call should surface the lost response");
    const second = await callToolJson(h.client, tool, args);
    assert.equal(second.isError, false, tool + " retry should return the stored record");
    assert.equal(stored.size, 1, tool + " must store one instruction");
    assert.equal(keys.length, 2);
    assert.equal(keys[0], args.idempotencyKey);
    assert.equal(keys[1], args.idempotencyKey);
    assert.deepEqual(second.data.result, stored.get(String(args.idempotencyKey)));
    await h.close();
  });
}

test("a later env mutation does not change the environment reported by a sandbox write", async () => {
  const env: Record<string, string | undefined> = { ...SANDBOX_ENV };
  const mock = new MockVenlyClient();
  const h = await connectMock(mock, env);
  env.VENLY_ENV = "qa";
  const result = await callToolJson(h.client, "create_party", { ...SANDBOX_CALLS.create_party });
  assert.equal(result.isError, false);
  assert.equal(result.data.environment, "staging");
  assert.equal(result.data.mode, "staging");
  await h.close();
});
