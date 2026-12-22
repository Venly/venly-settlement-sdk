import { after, test } from "node:test";
import assert from "node:assert/strict";
import { QueryClient } from "@tanstack/react-query";
import { GlobalWindow } from "happy-dom";
import type { PayoutSendFlowProps } from "../registry/blocks/send.js";

// Clicks through a payout whose first answer is lost, the way a person would.
// Everything here is about one number: how many payouts exist at the end.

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
const { PayoutSendFlow } = await import("../registry/blocks/send.js");
const { createMockAuthAdapter } = await import("../registry/blocks/auth.js");

const PAYER = "a10c2d31-2222-4b20-8c63-000000000005";
const OTHER = "a10c2d31-2222-4b20-8c63-000000000001";
const RECIPIENT = {
  key: "r1", label: "Supplier", accountHolderName: "Acme Corporation B.V.", bankName: "Example Bank N.V.",
  rail: "SEPA", fiatCurrency: "EUR", last4: "3000", accountStatus: "ACTIVE",
  route: { id: "pr9e3b21-cccc-4f20-8da3-000000000001", status: "ACTIVE", depositAssetName: "USDC", depositAssetChain: "BASE", fiatCurrency: "EUR" },
} as unknown as PayoutSendFlowProps["recipients"]["rows"][number];

type Send = (method: string, path: string, options?: { body?: { idempotencyKey?: string } }) => Promise<unknown>;

test("a payout with a lost answer is paid once: through a refusal, a new code and an account switch", async (t) => {
  const verifier = createMockAuthAdapter();
  await verifier.signIn("demo@mock.bank", "demo");
  const finance = new VenlyFinanceClient({ environment: "mock" });
  const mock = finance.mock as unknown as { request: Send };
  const send = mock.request.bind(mock);
  const posts: { path: string; key?: string }[] = [];
  const reads: string[] = [];
  mock.request = async (method, path, options) => {
    if (method === "GET" && /\/payouts\//.test(path)) reads.push(path);
    if (method !== "POST" || !path.endsWith("/payouts")) return send(method, path, options);
    posts.push({ path, key: options?.body?.idempotencyKey });
    if (posts.length === 2) {
      throw Object.assign(new Error("Insufficient funds"), { status: 402, outcome: "not_applied", errors: [{ code: "insufficient-funds" }] });
    }
    const answer = await send(method, path, options);
    if (posts.length === 1) throw new TypeError("Failed to fetch");
    return answer;
  };

  // The default cache timers would keep the test process alive for minutes.
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: 0 }, mutations: { gcTime: 0 } } });
  const fundflow = new FundflowClient({ environment: "mock" });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  t.after(() => act(async () => root.unmount()));
  const show = (accountId: string) =>
    act(async () =>
      root.render(
        <VenlyProvider finance={finance} fundflow={fundflow} queryClient={queryClient}>
          <PayoutSendFlow accountId={accountId} recipients={{ rows: [RECIPIENT] }} verifier={verifier} initialRecipientKey="r1" />
        </VenlyProvider>,
      ),
    );
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 60))));
  const button = (text: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes(text));
  const press = async (text: string) => {
    const target = button(text);
    assert.ok(target && !target.disabled, `no "${text}" button to press in: ${host.textContent}`);
    await act(async () => target.click());
    await settle();
  };
  const type = (input: HTMLInputElement, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const enterCode = async () => {
    const slots = Array.from(host.querySelectorAll<HTMLInputElement>("input:not([type=hidden])"));
    assert.equal(slots.length, 6);
    for (const slot of slots) await type(slot, "0");
    await press("Request payout of 40");
  };

  await show(PAYER);
  await settle();
  await type(host.querySelector<HTMLInputElement>("#vf-payout-amount")!, "40");
  await press("Review payout");
  await press("Request payout of 40");
  await enterCode();
  assert.equal(posts.length, 1);
  assert.ok(button("Check again"), "a lost answer offers the same request again");
  assert.equal(button("Back to amount"), undefined, "and no way to compose a second payout");

  await press("Check again");
  assert.equal(posts.length, 2);
  assert.ok(button("Check again"), "a refusal does not settle the first attempt");
  assert.equal(button("Back to amount"), undefined);

  await show(OTHER);
  await enterCode();
  assert.equal(posts.length, 3);
  assert.equal(new Set(posts.map((p) => p.key)).size, 1, "one key");
  assert.deepEqual([...new Set(posts.map((p) => p.path))], [`/accounts/${PAYER}/payouts`], "one account");

  for (let i = 0; i < 20 && reads.length === 0; i++) await settle();
  const paid = await finance.payouts.list(PAYER, { size: 100 });
  assert.equal(paid.items.filter((p) => Number(p.cryptoAmount) === 40).length, 1, "one payout");
  assert.ok(reads.length > 0 && reads.every((path) => path.startsWith(`/accounts/${PAYER}/`)), `shown from the account that paid: ${reads}`);
});
