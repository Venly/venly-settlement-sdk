import type { components } from "./generated/finance.js";

type schemas = components["schemas"];

/** What you registered as `authenticationMethod`, from your own secret store. */
export type WebhookCredentials =
  | { type: "API_KEY"; headerName: string; apiKey: string }
  | { type: "BASIC_AUTHENTICATION"; username: string; password: string };

export type WebhookEventType = schemas["WebhookEventType"];

export interface WebhookEvent {
  /** Documented types are suggested; new ones can arrive before you upgrade. Ignore what you do not handle. */
  eventType: WebhookEventType | (string & {});
  /** IDs, status and time. Never an amount: read the resource back for that. */
  result: Record<string, unknown>;
  /**
   * The same for every delivery of one occurrence. Store it with the work it
   * triggered, under a unique constraint, and skip a key you already have.
   */
  deduplicationKey: string;
}

/** Thrown by `parseWebhook`. Answer 401 to `unauthenticated` and 400 to `malformed`. */
export class VenlyWebhookError extends Error {
  readonly code: "unauthenticated" | "malformed";

  constructor(code: "unauthenticated" | "malformed", message: string) {
    super(message);
    this.name = "VenlyWebhookError";
    this.code = code;
  }
}

/**
 * Checks that a delivery came from Venly and reads it.
 *
 * Deliveries repeat and arrive out of order. Acknowledge with a 2xx, then queue
 * the work: skip a known `deduplicationKey`, fetch the resource, and act on what
 * the API says now rather than on the event.
 */
export function parseWebhook(delivery: {
  headers: Headers | Record<string, string | string[] | undefined>;
  /** The raw request body. */
  body: string;
  credentials: WebhookCredentials;
}): WebhookEvent {
  const { credentials } = delivery;
  const [name, expected] =
    credentials.type === "API_KEY"
      ? [credentials.headerName, credentials.apiKey]
      : ["authorization", `Basic ${base64(`${credentials.username}:${credentials.password}`)}`];
  const received = header(delivery.headers, name);
  // An empty stored secret must not accept an empty header.
  const configured = credentials.type === "API_KEY" ? credentials.apiKey : credentials.password;
  if (!configured || received === undefined || !sameSecret(received, expected)) {
    throw new VenlyWebhookError("unauthenticated", "The delivery does not carry the registered webhook credentials.");
  }

  let payload: unknown;
  try {
    payload = JSON.parse(delivery.body);
  } catch {
    throw new VenlyWebhookError("malformed", "The delivery body is not JSON.");
  }
  const { eventType, result } = (payload ?? {}) as { eventType?: unknown; result?: unknown };
  if (typeof eventType !== "string" || !eventType || typeof result !== "object" || result === null || Array.isArray(result)) {
    throw new VenlyWebhookError("malformed", "The delivery has no eventType and result.");
  }
  const fields = result as Record<string, unknown>;
  return { eventType, result: fields, deduplicationKey: deduplicationKey(eventType, fields) };
}

/** The fields that make one occurrence of an event unique. */
const IDENTITY: [prefix: string, fields: string[]][] = [
  ["PAYOUT_ROUTE_", ["payoutRouteId", "occurrenceId"]],
  ["PAYOUT_", ["payoutId"]],
  ["PAY_IN_", ["payInId"]],
  ["TRANSFER_", ["transferId"]],
  ["VIRTUAL_BANK_ACCOUNT_", ["virtualBankAccountId"]],
  ["ACCOUNT_WALLETS_", ["walletPairId"]],
  // Fires again on a re-verification of the same party.
  ["PARTY_VERIFICATION_", ["partyId", "status", "occurredAt"]],
];

function deduplicationKey(eventType: string, result: Record<string, unknown>): string {
  const fields = IDENTITY.find(([prefix]) => eventType.startsWith(prefix))?.[1];
  const values = fields?.map((field) => result[field]);
  // An event we cannot identify is keyed on all it says; a redelivery repeats it verbatim.
  return values?.every((value) => typeof value === "string" && value)
    ? [eventType, ...values].join(":")
    : `${eventType}:${JSON.stringify(result)}`;
}

function header(headers: Headers | Record<string, string | string[] | undefined>, name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const values = Object.entries(headers).filter(([key]) => key.toLowerCase() === name.toLowerCase()).flatMap(([, value]) => value ?? []);
  return values.length === 1 ? values[0] : undefined;
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const base64 = (text: string): string => btoa(String.fromCharCode(...bytes(text)));

/** Compares without stopping at the first difference. */
function sameSecret(received: string, expected: string): boolean {
  const [a, b] = [bytes(received), bytes(expected)];
  let difference = a.length ^ b.length;
  for (let i = 0; i < b.length; i += 1) difference |= (a[i] ?? 0) ^ b[i];
  return difference === 0;
}
