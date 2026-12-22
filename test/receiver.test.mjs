// The receiving side: is this delivery from Venly, have we seen it, and what
// does the status mean for the money.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { parseWebhook, VenlyWebhookError, payoutState, transferState, payInState } from "../dist/esm/index.js";

const apiKey = { type: "API_KEY", headerName: "X-Webhook-Key", apiKey: "whsec_9f2c41ab7d" };
const basic = { type: "BASIC_AUTHENTICATION", username: "venly", password: "pässword" };
const event = (eventType, result) => JSON.stringify({ eventType, result });
const completed = event("PAYOUT_COMPLETED", { payoutId: "p-1", accountId: "a-1", status: "COMPLETED", occurredAt: "2026-08-19T10:05:18Z" });
const deliver = (body, headers = { "x-webhook-key": apiKey.apiKey }, credentials = apiKey) => parseWebhook({ body, headers, credentials });

test("a delivery with the registered credentials is read, whatever the header container", () => {
  for (const headers of [{ "x-webhook-key": apiKey.apiKey }, { "X-WEBHOOK-KEY": [apiKey.apiKey] }, new Headers({ "X-Webhook-Key": apiKey.apiKey })]) {
    const parsed = deliver(completed, headers);
    assert.equal(parsed.eventType, "PAYOUT_COMPLETED");
    assert.equal(parsed.result.payoutId, "p-1");
  }
  const authorization = `Basic ${Buffer.from("venly:pässword").toString("base64")}`;
  assert.equal(deliver(completed, { authorization }, basic).eventType, "PAYOUT_COMPLETED");
});

test("anything else is refused before the body is read", () => {
  const cases = [
    [{}, apiKey],
    [{ "x-webhook-key": "" }, apiKey],
    [{ "x-webhook-key": apiKey.apiKey + "x" }, apiKey],
    [{ "x-webhook-key": apiKey.apiKey.slice(0, -1) }, apiKey],
    [{ "x-webhook-key": [apiKey.apiKey, apiKey.apiKey] }, apiKey],
    [{ "x-webhook-key": "" }, { ...apiKey, apiKey: "" }],
    [{ authorization: "Basic dmVubHk6" }, { ...basic, password: "" }],
    [{ authorization: "Bearer x" }, basic],
  ];
  for (const [headers, credentials] of cases) {
    assert.throws(() => deliver("not json", headers, credentials), { name: "VenlyWebhookError", code: "unauthenticated" });
  }
});

test("a body that is not an event is malformed, not a crash", () => {
  for (const body of ["", "null", "[]", "{}", '{"eventType":"X"}', '{"eventType":"X","result":[]}', '{"eventType":1,"result":{}}']) {
    assert.throws(() => deliver(body), (e) => e instanceof VenlyWebhookError && e.code === "malformed", body);
  }
});

test("a redelivery has the same key; a different occurrence does not", () => {
  const key = (type, result) => deliver(event(type, result)).deduplicationKey;
  assert.equal(deliver(completed).deduplicationKey, deliver(completed).deduplicationKey);
  assert.notEqual(key("PAYOUT_COMPLETED", { payoutId: "p-1" }), key("PAYOUT_RETURNED", { payoutId: "p-1" }), "a return is news");
  const route = (occurrenceId) => key("PAYOUT_ROUTE_AWAITING_OWNERSHIP_PROOF", { payoutRouteId: "r-1", occurrenceId });
  assert.notEqual(route("o-1"), route("o-2"), "a route can wait for a signature twice");
  const verdict = (occurredAt) => key("PARTY_VERIFICATION_COMPLETED", { partyId: "x", status: "VERIFIED", occurredAt });
  assert.notEqual(verdict("2026-01-01"), verdict("2026-02-01"), "a party can be verified again");
});

test("an event type this SDK does not know is delivered, with a usable key", () => {
  const unknown = event("SOMETHING_NEW", { thingId: "t-1" });
  assert.equal(deliver(unknown).eventType, "SOMETHING_NEW");
  assert.equal(deliver(unknown).deduplicationKey, deliver(unknown).deduplicationKey);
  assert.notEqual(deliver(unknown).deduplicationKey, deliver(event("SOMETHING_NEW", { thingId: "t-2" })).deduplicationKey);
});

const { schemas } = parse(readFileSync(new URL("../specs/finance.yaml", import.meta.url), "utf8")).components;

test("every documented status has a meaning, and only arrival counts as success", () => {
  const states = { PayoutStatus: payoutState, TransferStatus: transferState, PayInStatus: payInState };
  const succeeded = [];
  for (const [name, state] of Object.entries(states)) {
    for (const status of schemas[name].enum) {
      const { phase } = state({ status });
      assert.notEqual(phase, "unknown", `${name}.${status}`);
      if (phase === "succeeded") succeeded.push(`${name}.${status}`);
    }
  }
  assert.deepEqual(succeeded, ["PayoutStatus.COMPLETED", "TransferStatus.COMPLETED", "PayInStatus.SETTLED"]);
});

test("a completed payout is not final, and a return needs a person", () => {
  assert.deepEqual(payoutState({ status: "COMPLETED" }), { phase: "succeeded", final: false, needsReview: false });
  assert.deepEqual(payoutState({ status: "RETURNED" }), { phase: "returned", final: true, needsReview: true });
  assert.equal(transferState({ status: "COMPLETED" }).final, true);
});

test("a status from the future, a missing one or a prototype name is never success", () => {
  for (const status of ["SOME_FUTURE_STATE", "completed", "", undefined, "toString", "__proto__"]) {
    assert.deepEqual(payoutState({ status }), { phase: "unknown", final: false, needsReview: true });
  }
});
