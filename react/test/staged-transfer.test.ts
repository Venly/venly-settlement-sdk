import { test } from "node:test";
import assert from "node:assert/strict";
import {
  StagedTransferController,
  validateDraft,
  type TransferDraft,
  mayHaveGoneThrough,
  stillUnresolved,
} from "../src/flows/staged-transfer.js";
import { mockClients, waitFor } from "./helpers.js";
import type { VenlyClients } from "../src/provider.js";

function fiatDraft(
  overrides?: Partial<{ senderAccountId: string; amount: number }>,
): TransferDraft {
  return {
    kind: "fiat",
    senderAccountId: overrides?.senderAccountId ?? "acc-1",
    body: {
      receiverAccountId: "acc-2",
      currency: "EUR",
      amount: overrides?.amount ?? 250,
      description: "test payout",
    },
  };
}

/** The mock store enforces referential integrity: sender must exist. */
async function seededDraft(clients: VenlyClients): Promise<TransferDraft> {
  const accounts = await clients.finance.accounts.list();
  const [sender, receiver] = accounts.items;
  return {
    kind: "fiat",
    senderAccountId: sender!.id!,
    body: {
      receiverAccountId: receiver?.id ?? sender!.id!,
      currency: "EUR",
      amount: 250,
      description: "test payout",
    },
  };
}

test("validateDraft flags missing account and non-positive amounts", () => {
  assert.deepEqual(validateDraft(fiatDraft()), []);
  assert.ok(validateDraft(fiatDraft({ senderAccountId: "" })).length > 0);
  assert.ok(validateDraft(fiatDraft({ amount: 0 })).length > 0);
  assert.ok(validateDraft(fiatDraft({ amount: -5 })).length > 0);
});

test("stage() pins one idempotency key and edit() discards it", () => {
  const c = new StagedTransferController(mockClients());
  assert.equal(c.stage(fiatDraft()), true);
  const s1 = c.getSnapshot();
  assert.equal(s1.phase, "staged");
  const key1 = s1.phase === "staged" ? s1.staged.idempotencyKey : "";
  assert.ok(key1.length > 10);

  c.edit();
  assert.equal(c.getSnapshot().phase, "draft");
  c.stage(fiatDraft());
  const s2 = c.getSnapshot();
  const key2 = s2.phase === "staged" ? s2.staged.idempotencyKey : "";
  assert.notEqual(key1, key2, "a new staging gets a new key");
  c.dispose();
});

test("invalid draft never stages", () => {
  const c = new StagedTransferController(mockClients());
  assert.equal(c.stage(fiatDraft({ amount: 0 })), false);
  const s = c.getSnapshot();
  assert.equal(s.phase, "draft");
  assert.ok(s.phase === "draft" && s.issues.length > 0);
  c.dispose();
});

test("confirm() executes with the pinned key and polls to completed", async () => {
  const clients = mockClients();
  const c = new StagedTransferController(clients, { pollIntervalMs: 5, maxPollMs: 4_000 });
  c.stage(await seededDraft(clients));
  const staged = c.getSnapshot();
  const pinned = staged.phase === "staged" ? staged.staged.idempotencyKey : "";

  await c.confirm();
  const afterSubmit = c.getSnapshot();
  assert.ok(
    afterSubmit.phase === "pending" || afterSubmit.phase === "completed",
    `unexpected phase ${afterSubmit.phase}`,
  );

  // The create call carried exactly the pinned key.
  const createCall = clients.finance.mock!.calls.find((call) =>
    call.path.endsWith("/transfers/fiat"),
  );
  assert.ok(createCall, "create call recorded");
  assert.equal((createCall!.body as { idempotencyKey?: string }).idempotencyKey, pinned);

  if (afterSubmit.phase === "pending") {
    clients.finance.mock!.advanceTransfer(afterSubmit.transfer.id!, "COMPLETED");
    await waitFor(() => c.getSnapshot().phase === "completed");
  }
  const done = c.getSnapshot();
  assert.equal(done.phase, "completed");
  assert.equal(done.phase === "completed" && done.transfer.status, "COMPLETED");
  c.dispose();
});

test("a transfer that fails downstream lands in failed/transfer-failed", async () => {
  const clients = mockClients();
  const c = new StagedTransferController(clients, { pollIntervalMs: 5, maxPollMs: 4_000 });
  c.stage(await seededDraft(clients));
  await c.confirm();
  const s = c.getSnapshot();
  if (s.phase === "pending") {
    clients.finance.mock!.advanceTransfer(s.transfer.id!, "FAILED");
    await waitFor(() => c.getSnapshot().phase === "failed");
  }
  const done = c.getSnapshot();
  assert.equal(done.phase, "failed");
  assert.equal(done.phase === "failed" && done.reason, "transfer-failed");
  c.dispose();
});

test("a rejected submit lands in failed/submit-error with the API error attached", async () => {
  const clients = mockClients();
  clients.finance.mock!.failNext("VALIDATION_ERROR");
  const c = new StagedTransferController(clients, { pollIntervalMs: 5 });
  c.stage(fiatDraft());
  await c.confirm();
  const s = c.getSnapshot();
  assert.equal(s.phase, "failed");
  assert.equal(s.phase === "failed" && s.reason, "submit-error");
  assert.ok(s.phase === "failed" && s.error, "error object kept for rendering");
  c.dispose();
});

test("a submit with no answer can be confirmed again, under the same key", async () => {
  const clients = mockClients();
  const c = new StagedTransferController(clients, { pollIntervalMs: 5 });
  c.stage(await seededDraft(clients));
  clients.finance.mock!.failNext({ status: 503, code: "unavailable", message: "gone" });
  await c.confirm();
  const lost = c.getSnapshot();
  assert.ok(lost.phase === "failed" && lost.unresolved, "a 503 on a write proves nothing");

  await c.confirm();
  const after = c.getSnapshot();
  assert.ok(after.phase === "pending" || after.phase === "completed", `resumed, got ${after.phase}`);
  const keys = clients.finance.mock!.calls
    .filter((call) => call.route?.startsWith("POST /accounts/{senderAccountId}/transfers"))
    .map((call) => call.idempotencyKey);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1], "a new key could move the money twice");
  c.dispose();
});

test("a refused submit cannot be confirmed again: its key is spent", async () => {
  const clients = mockClients();
  const c = new StagedTransferController(clients, { pollIntervalMs: 5 });
  c.stage(await seededDraft(clients));
  clients.finance.mock!.failNext("VALIDATION_ERROR");
  await c.confirm();
  await c.confirm();
  const s = c.getSnapshot();
  assert.ok(s.phase === "failed" && !s.unresolved);
  assert.equal(clients.finance.mock!.calls.filter((call) => call.method === "POST").length, 1);
  c.dispose();
});

test("a refusal after an unclear attempt does not unlock a new payment", async () => {
  for (const refusal of ["VALIDATION_ERROR", { status: 429, code: "slow-down", message: "wait" }, { status: 402, code: "insufficient-funds", message: "spent" }] as const) {
    const clients = mockClients();
    const c = new StagedTransferController(clients, { pollIntervalMs: 5 });
    c.stage(await seededDraft(clients));
    clients.finance.mock!.failNext({ status: 503, code: "unavailable", message: "gone" });
    await c.confirm();
    clients.finance.mock!.failNext(refusal);
    await c.confirm();
    const s = c.getSnapshot();
    assert.ok(s.phase === "failed" && s.unresolved, "the first attempt is still open");
    assert.equal(c.stage(await seededDraft(clients)), false, "and nothing new can be staged over it");
    await c.confirm();
    assert.notEqual(c.getSnapshot().phase, "failed", "the same request can still be confirmed");
    const keys = clients.finance.mock!.calls.filter((call) => /transfers\/(fiat|crypto)$/.test(call.path)).map((call) => call.idempotencyKey);
    assert.equal(new Set(keys).size, 1);
    c.dispose();
  }
});

test("nothing can be staged over a submission that is running", async () => {
  const clients = mockClients();
  const c = new StagedTransferController(clients, { pollIntervalMs: 5 });
  c.stage(await seededDraft(clients));
  clients.finance.mock!.delayNext(20);
  const running = c.confirm();
  assert.equal(c.getSnapshot().phase, "submitting");
  assert.equal(c.stage(await seededDraft(clients)), false);
  await running;
  c.dispose();
});

test("a staged draft is a copy: editing the original changes nothing that is sent", async () => {
  const clients = mockClients();
  const c = new StagedTransferController(clients, { pollIntervalMs: 5 });
  const draft = await seededDraft(clients);
  c.stage(draft);
  clients.finance.mock!.failNext({ status: 503, code: "unavailable", message: "gone" });
  await c.confirm();
  draft.body.description = "edited while waiting";
  await c.confirm();
  const bodies = clients.finance.mock!.calls.filter((call) => /transfers\/(fiat|crypto)$/.test(call.path)).map((call) => call.body);
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[1], bodies[0]);
  c.dispose();
});

test("a key the caller brought is never declared free by a 422", async () => {
  const clients = mockClients();
  const c = new StagedTransferController(clients, { pollIntervalMs: 5 });
  const draft = await seededDraft(clients);
  c.stage({ ...draft, body: { ...draft.body, idempotencyKey: "bill-7" } } as typeof draft);
  clients.finance.mock!.failNext({ status: 503, code: "unavailable", message: "gone" });
  await c.confirm();
  clients.finance.mock!.failNext({ status: 422, code: "idempotency-conflict", message: "used" });
  await c.confirm();
  const s = c.getSnapshot();
  assert.ok(s.phase === "failed" && s.unresolved, "bill-7 may have been paid by an earlier request");
  c.dispose();
});

test("stillUnresolved: only the API saying the original failed settles an open attempt", () => {
  const spent = { status: 422, errors: [{ code: "idempotency-conflict" }] };
  assert.equal(stillUnresolved(true, { status: 400, outcome: "not_applied" }), true);
  assert.equal(stillUnresolved(true, spent), false);
  assert.equal(stillUnresolved(false, { ...spent, outcome: "unknown" }), true, "the key belongs to some other request");
  assert.equal(stillUnresolved(false, { status: 400, outcome: "not_applied" }), false);
});

test("a poll that answers after reset() does not bring the old transfer back", async () => {
  const clients = mockClients();
  const c = new StagedTransferController(clients, { pollIntervalMs: 5 });
  c.stage(await seededDraft(clients));
  await c.confirm();
  clients.finance.mock!.delayNext(40, "GET /accounts/{accountId}/transfers/{transferId}");
  await new Promise((resolve) => setTimeout(resolve, 20)); // the poll is waiting for its answer
  c.reset();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(c.getSnapshot().phase, "draft");
  c.dispose();
});

test("reset() during a submission keeps its outcome: the transfer, or the open question", async () => {
  const clients = mockClients();
  const c = new StagedTransferController(clients, { pollIntervalMs: 5 });
  c.stage(await seededDraft(clients));
  clients.finance.mock!.delayNext(20);
  const running = c.confirm();
  c.reset(); // a dialog closed too early
  await running;
  const s = c.getSnapshot();
  assert.ok(s.phase === "pending" && s.transfer.id, "the ID of a payment that went through");
  c.reset();
  assert.equal(c.getSnapshot().phase, "draft");

  c.stage(await seededDraft(clients));
  clients.finance.mock!.failNext({ status: 503, code: "unavailable", message: "gone" });
  const lost = c.confirm();
  c.reset();
  await lost;
  const open = c.getSnapshot();
  assert.ok(open.phase === "failed" && open.unresolved);
  assert.equal(c.stage(await seededDraft(clients)), false, "no second key while the first is open");
  c.dispose();
});

test("an answer that arrives while unmounted is there after the remount, and followed to the end", async () => {
  const clients = mockClients();
  const c = new StagedTransferController(clients, { pollIntervalMs: 5, maxPollMs: 4_000 });
  c.subscribe(() => {});
  c.stage(await seededDraft(clients));
  clients.finance.mock!.delayNext(20);
  const running = c.confirm();
  c.dispose();
  await running;
  const reads = () => clients.finance.mock!.calls.filter((call) => call.method === "GET" && /\/transfers\/[^/]+$/.test(call.path)).length;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(reads(), 0, "nothing polls for a screen that is gone");
  const s = c.getSnapshot();
  assert.ok(s.phase === "pending" && s.transfer.id);
  c.subscribe(() => {});
  await waitFor(() => reads() > 0);
  c.dispose();
});

test("a draft held in a proxy, as some form libraries do, can be staged", async () => {
  const clients = mockClients();
  const c = new StagedTransferController(clients, { pollIntervalMs: 5 });
  const draft = await seededDraft(clients);
  assert.equal(c.stage({ ...draft, body: new Proxy(draft.body, {}) } as TransferDraft), true);
  c.dispose();
});

test("mayHaveGoneThrough: only a clear refusal counts as not sent", () => {
  assert.equal(mayHaveGoneThrough(new TypeError("fetch failed")), true);
  assert.equal(mayHaveGoneThrough({ status: 503 }), true, "SDK 0.8 errors carry no outcome");
  assert.equal(mayHaveGoneThrough({ status: 400 }), false);
  assert.equal(mayHaveGoneThrough({ status: 408 }), true);
  assert.equal(mayHaveGoneThrough({ status: 409, errors: [{ code: "idempotency-conflict" }] }), true, "still running");
  assert.equal(mayHaveGoneThrough({ status: 409, errors: [{ code: "concurrent-modification" }] }), false);
  assert.equal(mayHaveGoneThrough({ status: 503, outcome: "not_applied" }), false);
  assert.equal(mayHaveGoneThrough({ outcome: "applied" }), true);
});

test("StrictMode lifecycle: dispose then re-subscribe revives the controller", async () => {
  // React StrictMode runs mount -> cleanup -> mount on the same instance;
  // the hook's cleanup calls dispose() and the remount re-subscribes.
  const clients = mockClients();
  const c = new StagedTransferController(clients, { pollIntervalMs: 5, maxPollMs: 4_000 });

  c.subscribe(() => {});
  c.dispose(); // simulated StrictMode unmount
  const seen: string[] = [];
  c.subscribe(() => seen.push(c.getSnapshot().phase)); // remount

  c.stage(await seededDraft(clients));
  await c.confirm();
  const s = c.getSnapshot();
  assert.notEqual(s.phase, "submitting", "flow must not stick in submitting after remount");
  assert.ok(
    s.phase === "pending" || s.phase === "completed",
    `unexpected phase ${s.phase}`,
  );
  assert.ok(seen.length > 0, "re-subscribed listener received updates");
  c.dispose();
});

test("confirm() is a no-op unless staged (no double execution)", async () => {
  const clients = mockClients();
  const c = new StagedTransferController(clients, { pollIntervalMs: 5, maxPollMs: 4_000 });
  c.stage(await seededDraft(clients));
  await c.confirm();
  await c.confirm(); // second call: state is no longer "staged"
  const creates = clients.finance.mock!.calls.filter((call) =>
    call.path.endsWith("/transfers/fiat"),
  );
  assert.equal(creates.length, 1);
  c.dispose();
});
