import { after, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { ReactElement } from "react";
import { QueryClient } from "@tanstack/react-query";
import { GlobalWindow } from "happy-dom";
import type { PayoutSendFlowProps } from "../registry/blocks/send.js";

// Clicks through the send screens when the first answer is lost or refused, the
// way a person would, and counts the payments that exist at the end.

const window = new GlobalWindow({ url: "http://localhost/" });
for (const name of ["window", "document", "navigator", "HTMLElement", "HTMLInputElement", "Element", "Node", "Event", "InputEvent", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"] as const) {
  const value = name === "window" ? window : (window as never as Record<string, unknown>)[name];
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
after(() => window.happyDOM.close());

// React looks for a DOM when it loads.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { FundflowClient, VenlyFinanceClient } = await import("@venlyfinance/sdk");
const { VenlyProvider } = await import("@venlyfinance/react");
const { PayoutSendFlow, PlatformTransferFlow } = await import("../registry/blocks/send.js");
const { createMockAuthAdapter } = await import("../registry/blocks/auth.js");

const PAYER = "a10c2d31-2222-4b20-8c63-000000000005";
const OTHER = "a10c2d31-2222-4b20-8c63-000000000001";
const RECIPIENT = {
  key: "r1", label: "Supplier", accountHolderName: "Acme Corporation B.V.", bankName: "Example Bank N.V.",
  rail: "SEPA", fiatCurrency: "EUR", last4: "3000", accountStatus: "ACTIVE",
  route: { id: "pr9e3b21-cccc-4f20-8da3-000000000001", status: "ACTIVE", depositAssetName: "USDC", depositAssetChain: "BASE", fiatCurrency: "EUR" },
} as unknown as PayoutSendFlowProps["recipients"]["rows"][number];

type Send = (method: string, path: string, options?: { body?: Record<string, unknown> }) => Promise<unknown>;
type Post = { path: string; body: Record<string, unknown> };

/** A screen on the mock API. `answer` decides what the nth write to `path` comes back as. */
async function screen(t: TestContext, path: RegExp, answer: (nth: number, carryOut: () => Promise<unknown>) => Promise<unknown>) {
  const verifier = createMockAuthAdapter();
  await verifier.signIn("demo@mock.bank", "demo");
  const finance = new VenlyFinanceClient({ environment: "mock" });
  const fundflow = new FundflowClient({ environment: "mock" });
  // The default cache timers would keep the test process alive for minutes.
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: 0 }, mutations: { gcTime: 0 } } });
  const mock = finance.mock as unknown as { request: Send };
  const send = mock.request.bind(mock);
  const posts: Post[] = [];
  const reads: string[] = [];
  mock.request = async (method, at, options) => {
    if (method === "GET") reads.push(at);
    if (method !== "POST" || !path.test(at)) return send(method, at, options);
    posts.push({ path: at, body: { ...options?.body } });
    return answer(posts.length, () => send(method, at, options));
  };

  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  t.after(() => act(async () => root.unmount()));
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 60))));
  const show = async (flow: ReactElement) => {
    await act(async () =>
      root.render(
        <VenlyProvider finance={finance} fundflow={fundflow} queryClient={queryClient}>
          {flow}
        </VenlyProvider>,
      ),
    );
    await settle();
  };
  const button = (text: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes(text));
  const press = async (text: string) => {
    const target = button(text);
    assert.ok(target && !target.disabled, `no "${text}" button to press in: ${host.textContent}`);
    await act(async () => target.click());
    await settle();
  };
  const type = (selector: string, value: string, nth = 0) =>
    act(async () => {
      const input = host.querySelectorAll<HTMLInputElement>(selector)[nth]!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  /** Enters the one-time code, then presses the button that commits. */
  const commit = async (text: string) => {
    for (let i = 0; i < 6; i++) await type("input:not([type=hidden])", "0", i);
    await press(text);
  };
  return { finance, verifier, posts, reads, show, settle, button, press, type, commit };
}

/** The SDK hands amounts to the wire as exact decimals. */
const amount = (value: unknown) => Number((value as { text?: string }).text ?? value);
const lost = () => new TypeError("Failed to fetch");
const refused = () =>
  Object.assign(new Error("Insufficient funds"), { status: 402, outcome: "not_applied", errors: [{ code: "insufficient-funds" }] });

test("a payout with a lost answer is paid once: through a refusal, a new code and an account switch", async (t) => {
  const s = await screen(t, /\/payouts$/, async (nth, carryOut) => {
    if (nth === 2) throw refused();
    const answer = await carryOut();
    if (nth === 1) throw lost();
    return answer;
  });
  const flow = (accountId: string) => (
    <PayoutSendFlow accountId={accountId} recipients={{ rows: [RECIPIENT] }} verifier={s.verifier} initialRecipientKey="r1" />
  );
  await s.show(flow(PAYER));
  await s.type("#vf-payout-amount", "40");
  await s.press("Review payout");
  await s.press("Request payout of 40");
  await s.commit("Request payout of 40");
  assert.equal(s.posts.length, 1);
  assert.ok(s.button("Check again"), "a lost answer offers the same request again");
  assert.equal(s.button("Back to amount"), undefined, "and no way to compose a second payout");

  await s.press("Check again");
  assert.equal(s.posts.length, 2);
  assert.ok(s.button("Check again"), "a refusal does not settle the first attempt");
  assert.equal(s.button("Back to amount"), undefined);

  await s.show(flow(OTHER));
  s.reads.length = 0;
  await s.commit("Request payout of 40");
  assert.equal(s.posts.length, 3);
  assert.equal(new Set(s.posts.map((p) => p.body.idempotencyKey)).size, 1, "one key");
  assert.deepEqual([...new Set(s.posts.map((p) => p.path))], [`/accounts/${PAYER}/payouts`], "one account");

  const detail = () => s.reads.filter((path) => /\/payouts\//.test(path));
  for (let i = 0; i < 20 && detail().length === 0; i++) await s.settle();
  assert.ok(detail().length > 0 && detail().every((path) => path.startsWith(`/accounts/${PAYER}/`)), `shown from the account that paid: ${detail()}`);
  const paid = await s.finance.payouts.list(PAYER, { size: 100 });
  assert.equal(paid.items.filter((p) => Number(p.cryptoAmount) === 40).length, 1, "one payout");
});

test("once a lost payout is found, the next one is a payout of its own", async (t) => {
  const s = await screen(t, /\/payouts$/, async (nth, carryOut) => {
    const answer = await carryOut();
    if (nth === 1) throw lost();
    return answer;
  });
  const created: string[] = [];
  // With onCreated the parent decides what comes next, and may leave the screen open.
  await s.show(
    <PayoutSendFlow accountId={PAYER} recipients={{ rows: [RECIPIENT] }} verifier={s.verifier} initialRecipientKey="r1" onCreated={(id) => created.push(id)} />,
  );
  await s.type("#vf-payout-amount", "40");
  await s.press("Review payout");
  await s.press("Request payout of 40");
  await s.commit("Request payout of 40");
  await s.press("Check again");
  assert.equal(created.length, 1);

  await s.press("Back");
  await s.press("Edit");
  await s.type("#vf-payout-amount", "25");
  await s.press("Review payout");
  await s.press("Request payout of 25");
  await s.commit("Request payout of 25");
  assert.deepEqual(s.posts.map((p) => amount(p.body.cryptoAmount)), [40, 40, 25], "the amount on the button is the amount sent");
  assert.notEqual(s.posts[2]!.body.idempotencyKey, s.posts[0]!.body.idempotencyKey);
  assert.equal(created.length, 2);
});

test("a refused transfer can be corrected and sent; a lost one only repeated", async (t) => {
  const s = await screen(t, /\/transfers\/fiat$/, async (nth, carryOut) => {
    if (nth === 1) throw refused();
    const answer = await carryOut();
    if (nth === 2) throw lost();
    return answer;
  });
  await s.show(<PlatformTransferFlow senderAccountId={OTHER} platformName="Mock Bank" verifier={s.verifier} />);
  await s.press("Ada Lovelace");
  await s.type("#vf-send-amount", "30");
  await s.press("Review transfer");
  await s.press("Send 30");
  await s.commit("Send 30");
  await s.press("Back");
  await s.press("Edit");
  await s.type("#vf-send-amount", "20");
  await s.press("Review transfer");
  await s.press("Send 20");
  await s.commit("Send 20");
  assert.deepEqual(s.posts.map((p) => amount(p.body.amount)), [30, 20]);
  assert.notEqual(s.posts[1]!.body.idempotencyKey, s.posts[0]!.body.idempotencyKey, "the refused key is spent");

  assert.ok(s.button("Back")?.disabled, "no way back to the form while the answer is open");
  await s.press("Check again");
  assert.deepEqual(s.posts[2], s.posts[1], "the identical request");
});
