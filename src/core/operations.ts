import { VenlyRequestError, VenlyResponseError } from "./errors.js";
import { wireAmount } from "./decimal.js";
import type { Page, PagingInfo } from "./pagination.js";
import type { RequestOptions, RetryClass, Transport } from "./http.js";

/** One API operation, as generated from the contract. */
export interface OperationSpec {
  readonly method: string;
  readonly path: string;
  readonly retry: RetryClass;
  /** Body field that carries the idempotency key, for operations the API deduplicates. */
  readonly key?: string;
  /** Body fields that are decimals on the wire. `[]` marks an array. */
  readonly decimals?: readonly string[];
  readonly result: "object" | "array" | "page" | "ack" | "none" | "text" | "binary";
  /** The result (or each item) has an `id`. */
  readonly id?: boolean;
  /** Path parameter that names the returned resource itself. */
  readonly self?: string;
  /** Path parameter -> result fields, one of which must equal it. */
  readonly links?: Readonly<Record<string, readonly string[]>>;
}

/** Per-call options accepted by every resource method. */
export interface CallOptions {
  headers?: Record<string, string>;
  /** Cancels the call. The promise rejects with the signal's reason. */
  signal?: AbortSignal;
  /**
   * Key for operations the API deduplicates. Ignored by the API everywhere
   * else. Generated when omitted; persist your own before sending when a retry
   * must survive a restart.
   */
  idempotencyKey?: string;
  /** Overrides the client's `timeoutMs` for this call. */
  timeoutMs?: number;
  /** Sent as `X-Correlation-Id`, tying Venly's logs to yours. */
  correlationId?: string;
}

export interface FinanceCallOptions extends CallOptions {
  /** Overrides the client's `tenantId` for this call. */
  tenantId?: string;
}

export interface OperationInput {
  path?: Record<string, string>;
  query?: object;
  body?: unknown;
}

interface Envelope {
  success?: boolean;
  result?: unknown;
  pagination?: PagingInfo;
}

type Json = Record<string, unknown>;

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const same = (a: unknown, b: unknown): boolean =>
  typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();

function fillPath(template: string, params: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value: unknown = params[name];
    // An empty or missing ID would silently address a different endpoint.
    if (typeof value !== "string" || !value.trim() || value === "." || value === "..") {
      throw new VenlyRequestError("invalid-path-parameter", `${name} must be a non-empty string, got ${JSON.stringify(value)}.`);
    }
    return encodeURIComponent(value);
  });
}

/** Rewrites one field, copying only the objects on the way to it. */
function rewrite(node: unknown, segments: string[], change: (value: unknown) => unknown): unknown {
  if (node === undefined || node === null) return node;
  const [head, ...rest] = segments;
  if (head === undefined) return change(node);
  if (head === "[]") return Array.isArray(node) ? node.map((item) => rewrite(item, rest, change)) : node;
  if (!isObject(node) || node[head] === undefined) return node;
  return { ...node, [head]: rewrite(node[head], rest, change) };
}

const segmentsOf = (path: string): string[] => path.split(".").flatMap((s) => (s.endsWith("[]") ? [s.slice(0, -2), "[]"] : [s])).filter(Boolean);

/**
 * Runs every named method. It owns what must hold for each call: the path is
 * well formed, amounts are exact, the idempotency key is where the API reads
 * it, a call stays inside its tenant and accounts, and the answer is the
 * resource that was asked for.
 */
export class Operations<Id extends string> {
  private readonly accounts?: ReadonlySet<string>;

  constructor(
    private readonly transport: Transport,
    private readonly table: Readonly<Record<Id, OperationSpec>>,
    private readonly scope: { tenantId?: string; accountIds?: readonly string[] } = {},
  ) {
    if (scope.accountIds) this.accounts = new Set(scope.accountIds.map((id) => id.toLowerCase()));
  }

  /** A single resource. */
  async one<T>(id: Id, input: OperationInput, opts?: FinanceCallOptions): Promise<T> {
    const { envelope, key } = await this.send(id, input, opts);
    return this.checkOne(id, input, envelope, key) as T;
  }

  /** A collection. `resultPresent` is false when the API left the result out. */
  async page<T>(id: Id, input: OperationInput, opts?: FinanceCallOptions): Promise<Page<T>> {
    const { envelope } = await this.send(id, input, opts);
    const items = envelope?.result;
    if (!Array.isArray(items)) return { items: [], resultPresent: false, pagination: envelope?.pagination };
    for (const item of items) this.checkLinks(id, input, item);
    return { items: items as T[], resultPresent: true, pagination: envelope?.pagination };
  }

  /** A bare array. A missing result is an error: it is not the same as "none". */
  async array<T>(id: Id, input: OperationInput, opts?: FinanceCallOptions): Promise<T[]> {
    const page = await this.page<T>(id, input, opts);
    if (!page.resultPresent) throw this.unusable(id, input, "the result collection is missing", undefined);
    return page.items;
  }

  /** An array that answers a batch: one entry per item sent, each with a resource under `field`. */
  async batch<T>(id: Id, input: { body: unknown[] }, field: string, opts?: FinanceCallOptions): Promise<T[]> {
    const { envelope, key } = await this.send(id, input, opts);
    const items = envelope?.result;
    const complete =
      Array.isArray(items) &&
      items.length === input.body.length &&
      items.every((item) => isObject(item) && isObject(item[field]) && typeof item[field].id === "string");
    if (!complete) throw this.unusable(id, input, "not every batch item was answered", envelope, key);
    return items as T[];
  }

  /** The body as sent: void, text or binary. */
  async raw<T>(id: Id, input: OperationInput, opts?: FinanceCallOptions): Promise<T> {
    return (await this.send(id, input, opts)).envelope as T;
  }

  private async send(
    id: Id,
    input: OperationInput,
    opts: FinanceCallOptions = {},
  ): Promise<{ envelope: Envelope | undefined; key?: string }> {
    const spec = this.table[id];
    this.checkScope(id, input);
    const { correlationId, idempotencyKey, headers, tenantId, ...rest } = opts;

    let body = input.body;
    for (const field of spec.decimals ?? []) {
      body = rewrite(body, segmentsOf(field), (value) => wireAmount(field, value));
    }
    let key: string | undefined;
    if (spec.key) ({ body, key } = withKey(body, spec.key, idempotencyKey));

    const options: RequestOptions = {
      ...rest,
      operation: { id, path: spec.path },
      retry: spec.retry,
      idempotencyKey: key ?? (spec.key ? undefined : idempotencyKey),
      headers: {
        ...withTenant(headers, tenantId ?? this.scope.tenantId),
        ...(correlationId === undefined ? {} : { "X-Correlation-Id": correlationId }),
      },
      ...(input.query ? { query: input.query as RequestOptions["query"] } : {}),
      ...(body === undefined ? {} : { body }),
      ...(spec.result === "text" || spec.result === "binary" ? { responseType: spec.result } : {}),
    };
    const envelope = await this.transport.request<Envelope | undefined>(
      spec.method,
      fillPath(spec.path, input.path ?? {}),
      options,
    );
    return { envelope, key };
  }

  /**
   * A client bound to accounts fails closed: only operations that name one of
   * those accounts run. Reads that reveal the account in the answer are checked
   * once it arrives.
   */
  private checkScope(id: Id, input: OperationInput): void {
    if (!this.accounts) return;
    const spec = this.table[id];
    const named =
      input.path?.accountId ??
      input.path?.senderAccountId ??
      ((input.query as Json | undefined)?.accountId as string | undefined);
    if (named !== undefined ? this.accounts.has(String(named).toLowerCase()) : ANSWER_SCOPED.has(id) || ACCOUNT_FREE.has(id)) return;
    throw new VenlyRequestError(
      "account-out-of-scope",
      named === undefined
        ? `${spec.method} ${spec.path} is not limited to one account, and this client is bound to specific accounts.`
        : "This client is not bound to that account.",
    );
  }

  private checkOne(id: Id, input: OperationInput, envelope: Envelope | undefined, key?: string): unknown {
    const spec = this.table[id];
    let result = envelope?.result;
    if (!isObject(result)) throw this.unusable(id, input, "the result is missing", envelope, key);
    // SDK 0.4 to 0.8 expected `{ createdResourceId, response }`. The API has
    // never sent it, but proxies and fixtures written against those versions do.
    if (isObject(result.response) && result.id === undefined) {
      if (result.createdResourceId !== undefined && !same(result.createdResourceId, result.response.id)) {
        throw this.unusable(id, input, "createdResourceId and response.id disagree", envelope, key);
      }
      result = result.response;
    }
    const resource = result as Json;
    if (spec.id && (typeof resource.id !== "string" || !resource.id)) {
      throw this.unusable(id, input, "the resource has no id", envelope, key);
    }
    if (spec.self && !same(resource.id, input.path?.[spec.self])) {
      throw this.unusable(id, input, "the resource is not the one requested", undefined, key);
    }
    this.checkLinks(id, input, resource, key);
    return resource;
  }

  private checkLinks(id: Id, input: OperationInput, item: unknown, key?: string): void {
    if (!isObject(item)) throw this.unusable(id, input, "an entry is not an object", item, key);
    for (const [param, fields] of Object.entries(this.table[id].links ?? {})) {
      const present = fields.filter((field) => item[field] !== undefined && item[field] !== null);
      if (present.length && !present.some((field) => same(item[field], input.path?.[param]))) {
        throw this.unusable(id, input, `the resource belongs to a different ${param.replace(/Id$/, "")}`, undefined, key);
      }
    }
    const asked = (input.query as Json | undefined)?.accountId;
    if (asked !== undefined && item.accountId !== undefined && !same(item.accountId, asked)) {
      throw this.unusable(id, input, "the resource belongs to a different account", undefined, key);
    }
    if (this.accounts && ANSWER_SCOPED.has(id) && !this.accounts.has(String(item.accountId).toLowerCase())) {
      throw new VenlyRequestError("account-out-of-scope", "This client is not bound to the account that owns this resource.");
    }
  }

  private unusable(id: Id, input: OperationInput, reason: string, body: unknown, key?: string): VenlyResponseError {
    const { method, path } = this.table[id];
    return new VenlyResponseError({
      method,
      path: fillPath(path, input.path ?? {}),
      reason,
      body,
      idempotencyKey: key,
    });
  }
}

/**
 * The retry rule of the operation a raw method and path address, if the contract
 * has one. Nothing for a keyed operation: only its body shows whether the caller
 * brought a key, and without one a second send could run twice.
 */
export function retryFor(
  table: Readonly<Record<string, OperationSpec>>,
  method: string,
  path: string,
): RetryClass | undefined {
  const target = path.split("?")[0].replace(/\/+$/, "").split("/");
  const known = Object.values(table).find((spec) => {
    const segments = spec.path.split("/");
    return (
      spec.method === method.toUpperCase() &&
      segments.length === target.length &&
      segments.every((segment, i) => segment.startsWith("{") || segment === target[i])
    );
  })?.retry;
  return known === "keyed" ? undefined : known;
}

/**
 * Headers that name exactly one tenant. A raw header, the only way before 0.9,
 * may set it but not contradict it.
 */
export function withTenant(headers: Record<string, string> = {}, tenantId?: string): Record<string, string> {
  const isTenant = ([name]: [string, string]) => name.toLowerCase() === "x-tenant-id";
  const entries = Object.entries(headers);
  const raw = entries.find(isTenant)?.[1];
  const tenant = tenantId ?? raw;
  if (tenant === undefined) return headers;
  if (!UUID.test(tenant)) throw new VenlyRequestError("invalid-tenant", "tenantId must be the tenant's UUID.");
  if (raw !== undefined && !same(raw, tenant)) {
    throw new VenlyRequestError("invalid-tenant", "The x-tenant-id header names a different tenant than tenantId.");
  }
  return { ...Object.fromEntries(entries.filter((entry) => !isTenant(entry))), "x-tenant-id": tenant };
}

/** Reads that name no account but whose answer carries `accountId`. */
const ANSWER_SCOPED: ReadonlySet<string> = new Set(["getPayIn"]);
/** Reference data that belongs to no account. */
const ACCOUNT_FREE: ReadonlySet<string> = new Set(["listSupportedAssets"]);

/**
 * The body is where the API reads the key, so the body's key wins and a missing
 * one is filled in. The header repeats it for logs along the way. A batch must
 * bring its own keys, and an error can only name one when there is one.
 */
function withKey(body: unknown, at: string, fallback?: string): { body: unknown; key?: string } {
  const reject = (): never => {
    throw new VenlyRequestError("invalid-idempotency-key", "idempotencyKey must be a non-empty string.");
  };
  const valid = (key: unknown): key is string => typeof key === "string" && key.trim() !== "";
  const segments = segmentsOf(at);
  if (segments[0] === "[]") {
    if (!Array.isArray(body) || !body.every((item) => isObject(item) && valid(item.idempotencyKey))) return reject();
    return { body, key: body.length === 1 ? body[0].idempotencyKey : undefined };
  }
  const parents = segments.slice(0, -1);
  const holder = parents.reduce<unknown>((node, name) => (node as Json | undefined)?.[name], body);
  const key = (holder as Json | undefined)?.idempotencyKey ?? fallback ?? crypto.randomUUID();
  if (!valid(key)) return reject();
  const assign = (node: Json, path: string[]): Json => {
    const [head, ...rest] = path;
    if (head !== undefined) return { ...node, [head]: assign((node[head] ?? {}) as Json, rest) };
    return node.idempotencyKey === key ? node : { ...node, idempotencyKey: key };
  };
  return { body: assign((body ?? {}) as Json, parents), key };
}
