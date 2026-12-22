// Every operation in the contract, called through its named method against an
// answer shaped by the contract. This is the test that would have caught 0.8:
// `payouts.request()` resolving to undefined for a payout the API had accepted.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { VenlyFinanceClient, FundflowClient } from "../dist/esm/index.js";
import { financeOperations } from "../dist/esm/generated/finance-operations.js";
import { fundflowOperations } from "../dist/esm/generated/fundflow-operations.js";
import { contract } from "./schema.mjs";
import { mockFetch, jsonResponse, clientOptions } from "./helpers.mjs";
import { financeMethods, fundflowMethods, fundflowUnwrapped } from "./methods.mjs";

const PDF = new Uint8Array([37, 80, 68, 70, 255]);

/** Makes a generated answer consistent with the path it answers. */
function consistent(spec, path, value) {
  const fix = (item) => {
    if (typeof item !== "object" || item === null) return item;
    const next = { ...item };
    if (spec.id) next.id = spec.self ? path[spec.self] : "resource-1";
    for (const [param, fields] of Object.entries(spec.links ?? {})) next[fields[0]] = path[param];
    return next;
  };
  return Array.isArray(value) ? value.map(fix) : fix(value);
}

function replay(Client, api, table, methods) {
  const spec = contract(api);
  for (const [id, call] of Object.entries(methods)) {
    const operation = table[id];
    test(`${api}: ${id} reaches ${operation.method} ${operation.path} and returns the contract's result`, async () => {
      const { op } = spec.operations[id];
      const { status, schema } = spec.success(op);
      const path = Object.fromEntries([...operation.path.matchAll(/\{(\w+)\}/g)].map(([, name]) => [name, `${name}-1`]));
      const requestSchema = spec.request(op);
      const body = requestSchema && spec.example(requestSchema);
      const answer = schema && spec.example(schema);
      if (answer && "result" in answer) answer.result = consistent(operation, path, answer.result);
      if (answer) answer.success = true;

      const fetch = mockFetch(() =>
        operation.result === "binary" ? new Response(PDF, { status })
        : operation.result === "none" ? new Response(null, { status: 204 })
        : operation.result === "text" ? new Response("id,status\n1,OK", { status })
        : jsonResponse(answer, { status }),
      );
      const result = await call(new Client(clientOptions(fetch, { maxAttempts: 1 })), path, body);

      assert.equal(fetch.apiCalls().length, 1);
      const [{ url, init }] = fetch.apiCalls();
      const expectedPath = operation.path.replace(/\{(\w+)\}/g, (_, name) => path[name]);
      assert.ok(new URL(url).pathname.endsWith(expectedPath), `${url} should end with ${expectedPath}`);
      assert.equal(init.method, operation.method);
      if (body === undefined) assert.equal(init.body, undefined);
      else assert.deepEqual(JSON.parse(init.body), JSON.parse(JSON.stringify(body)), "the body goes out unchanged");

      if (operation.result === "none") assert.equal(result, undefined);
      else if (operation.result === "binary") assert.deepEqual(new Uint8Array(result), PDF);
      else if (operation.result === "text") assert.equal(result, "id,status\n1,OK");
      else if (operation.result === "ack") assert.equal(result.success, true);
      else {
        const got = result.items ?? (id === "getSupportedChains" ? result[0] : result);
        assert.deepEqual(JSON.parse(JSON.stringify(got)), JSON.parse(JSON.stringify(answer.result)));
      }
    });
  }
}

replay(VenlyFinanceClient, "finance", financeOperations, financeMethods);
replay(FundflowClient, "fundflow", fundflowOperations, fundflowMethods);

test("coverage: every contract operation has a named method or a stated reason not to", () => {
  assert.deepEqual(Object.keys(financeMethods).sort(), Object.keys(financeOperations).sort());
  assert.deepEqual([...Object.keys(fundflowMethods), ...fundflowUnwrapped].sort(), Object.keys(fundflowOperations).sort());
});

// The success examples printed in the published reference, sent back verbatim.
const examples = JSON.parse(readFileSync(new URL("./fixtures/published-examples.json", import.meta.url), "utf8"));
examples.getPayout = { ...examples.requestPayout, k: 200, body: undefined };
examples.getWebhook = { ...examples.createWebhook, k: 200, body: undefined };
for (const [id, { body, res, k }] of Object.entries(examples)) {
  test(`published example: ${id} returns the documented resource`, async () => {
    const { path: template } = financeOperations[id];
    const path = Object.fromEntries(
      [...template.matchAll(/\{(\w+)\}/g)].map(([, name]) => [
        name,
        res.result[name] ?? (name === "accountId" ? res.result.senderAccountId : undefined) ?? res.result.id,
      ]),
    );
    const fetch = mockFetch(() => jsonResponse(res, { status: k }));
    const result = await financeMethods[id](new VenlyFinanceClient(clientOptions(fetch)), path, body);
    assert.equal(result.id, res.result.id);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), res.result);
  });
}

test("the wrapped shape SDK 0.8 expected is still understood, and refused when it contradicts itself", async () => {
  const answer = (result) => new VenlyFinanceClient(clientOptions(mockFetch(() => jsonResponse({ success: true, result }))));
  const payout = { id: "p-1", accountId: "acc-1", status: "REQUESTED" };
  const request = (client) => client.payouts.request("acc-1", { payoutRouteId: "r", cryptoAmount: 1 });
  assert.equal((await request(answer({ createdResourceId: "p-1", response: payout }))).id, "p-1");
  await assert.rejects(request(answer({ createdResourceId: "p-2", response: payout })), /disagree/);
});

test("wallets: balance rows come from the wallets the API nests them in", async () => {
  const fetch = mockFetch(() =>
    jsonResponse({
      success: true,
      result: [
        {
          id: "w-1", chain: "BASE", type: "VENLY_MANAGED", address: "0xabc",
          balances: [
            { asset: "USDC", contractAddress: "0x1", amount: { total: "120.50", available: "100.25", reserved: "20.25" } },
            { asset: "USDS", contractAddress: "0x2", amount: { total: "9007199254740993.000000000000000001", available: "0E-18", reserved: "1E-18" } },
          ],
        },
        { id: "w-2", chain: "AVALANCHE", balances: [] },
      ],
    }),
  );
  const client = new VenlyFinanceClient(clientOptions(fetch));
  const { items } = await client.wallets.list("acc-1");
  assert.deepEqual(items.map((r) => [r.walletId, r.chain, r.asset]), [["w-1", "BASE", "USDC"], ["w-1", "BASE", "USDS"]]);
  assert.deepEqual(items[0].amount, { total: 120.5, available: 100.25, reserved: 20.25 });
  assert.deepEqual(items[1].exact, {
    total: "9007199254740993.000000000000000001", available: "0", reserved: "0.000000000000000001",
  });
  assert.equal((await client.wallets.listWallets("acc-1")).items.length, 2, "an empty wallet is still a wallet");
});

test("settleByReference sends the batch the API expects and returns its one payment request", async () => {
  const fetch = mockFetch((url, { body }) =>
    jsonResponse({ success: true, result: JSON.parse(body).map((item, index) => ({ index, idempotencyKey: item.idempotencyKey, paymentRequest: { id: `pr-${index}` } })) }),
  );
  const client = new VenlyFinanceClient(clientOptions(fetch));
  const item = { paymentRequestReference: { externalId: "auth-1" }, amount: "25.00", currency: "USD" };
  assert.equal((await client.paymentRequests.settleByReference(item, { idempotencyKey: "k-1" })).id, "pr-0");
  assert.equal(fetch.apiCalls()[0].init.body, '[{"paymentRequestReference":{"externalId":"auth-1"},"amount":25.00,"currency":"USD","idempotencyKey":"k-1"}]');

  await assert.rejects(client.paymentRequests.settleBatchByReference([item]), { code: "invalid-idempotency-key" });
  const short = new VenlyFinanceClient(clientOptions(mockFetch(() => jsonResponse({ success: true, result: [] }))));
  await assert.rejects(short.paymentRequests.settleByReference(item), /not every batch item was answered/);
});
