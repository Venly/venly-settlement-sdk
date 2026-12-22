/** One entry from the API's `errors[]` array. */
export interface ApiErrorBody {
  code?: string;
  message?: string;
  /** Unique identifier for tracing the error in Venly's logs. Quote this when escalating to support. */
  traceCode?: string;
}

/**
 * What a failed call did on the server.
 *
 * - `not_applied`: nothing changed. The request was refused or never sent.
 * - `unknown`: the request may have been carried out. Never start a fresh
 *   attempt with a new idempotency key; repeat the same call with the error's
 *   `idempotencyKey`, or read the resource back first.
 * - `applied`: the API reported success but its answer could not be trusted.
 */
export type RequestOutcome = "not_applied" | "unknown" | "applied";

interface VenlyErrorContext {
  outcome: RequestOutcome;
  idempotencyKey?: string;
  attempts?: number;
  correlationId?: string;
  cause?: unknown;
}

/** Base class of every error the clients throw, apart from a caller's own abort reason. */
export class VenlyError extends Error {
  readonly outcome: RequestOutcome;
  /**
   * The key the request carried, including one the SDK generated. Persist it
   * when `outcome` is not `not_applied`: it is what makes the retry safe.
   * Only set for operations the API deduplicates.
   */
  readonly idempotencyKey?: string;
  /** How many times the request was sent, when the transport failed it. */
  readonly attempts?: number;
  /** `X-Correlation-Id` of the last response, for support. */
  readonly correlationId?: string;

  constructor(message: string, context: VenlyErrorContext) {
    super(message, context.cause === undefined ? undefined : { cause: context.cause });
    this.name = "VenlyError";
    this.outcome = context.outcome;
    this.idempotencyKey = context.idempotencyKey;
    this.attempts = context.attempts;
    this.correlationId = context.correlationId;
  }
}

function changesState(method: string): boolean {
  return method !== "GET" && method !== "HEAD";
}

/** Thrown for any non-2xx API response, and for a 2xx envelope that says `success: false`. */
export class VenlyApiError extends VenlyError {
  readonly status: number;
  readonly errors: ApiErrorBody[];
  readonly method: string;
  readonly path: string;
  /** Raw parsed response body, when the response was JSON. */
  readonly body: unknown;

  constructor(opts: {
    status: number;
    errors: ApiErrorBody[];
    method: string;
    path: string;
    body: unknown;
    idempotencyKey?: string;
    attempts?: number;
    correlationId?: string;
    /** Set when an earlier attempt or the envelope says more than this status does. */
    outcome?: RequestOutcome;
  }) {
    const first = opts.errors[0];
    const detail = first
      ? `${first.code ?? "UNKNOWN"}: ${first.message ?? "no message"}` +
        (first.traceCode ? ` (traceCode ${first.traceCode})` : "")
      : `HTTP ${opts.status}`;
    // The key was used before. 409: that request is still running. 422: it
    // failed, or it was a different one, which may have gone through.
    const keyUsed = (opts.status === 409 || opts.status === 422) && first?.code === "idempotency-conflict";
    const undecided = opts.status >= 500 || opts.status === 408 || keyUsed;
    super(`${opts.method} ${opts.path} failed with ${opts.status} – ${detail}`, {
      outcome: opts.outcome ?? (undecided && changesState(opts.method) ? "unknown" : "not_applied"),
      idempotencyKey: opts.idempotencyKey,
      attempts: opts.attempts ?? 1,
      correlationId: opts.correlationId,
    });
    this.name = "VenlyApiError";
    this.status = opts.status;
    this.errors = opts.errors;
    this.method = opts.method;
    this.path = opts.path;
    this.body = opts.body;
  }

  /** First error code. Codes are stable; messages are not. */
  get code(): string | undefined {
    return this.errors[0]?.code;
  }

  /** First traceCode in the error list, if any. */
  get traceCode(): string | undefined {
    return this.errors.find((e) => e.traceCode)?.traceCode;
  }
}

/**
 * Thrown when no response arrived: the connection failed, or dropped before the
 * answer. The original failure is on `cause`.
 */
export class VenlyConnectionError extends VenlyError {
  readonly method: string;
  readonly path: string;

  constructor(message: string, opts: { method: string; path: string } & VenlyErrorContext) {
    super(`${opts.method} ${opts.path} ${message}`, opts);
    this.name = "VenlyConnectionError";
    this.method = opts.method;
    this.path = opts.path;
  }
}

/** Thrown when `timeoutMs` ran out across token acquisition, attempts and backoff. */
export class VenlyTimeoutError extends VenlyConnectionError {
  constructor(message: string, opts: { method: string; path: string } & VenlyErrorContext) {
    super(message, opts);
    this.name = "VenlyTimeoutError";
  }
}

/**
 * Thrown when the API answered 2xx but the body is not the documented resource:
 * not JSON, no result, no ID, or a different resource or account than the one
 * asked for. For a write, `outcome` is `applied`: treat the money as moved and
 * read the resource back rather than sending the request again under a new key.
 */
export class VenlyResponseError extends VenlyError {
  readonly method: string;
  readonly path: string;
  readonly reason: string;
  /**
   * What came back. Not enumerable, so logging the error does not log payment
   * data, and absent when it belongs to a resource you did not ask for.
   */
  declare readonly body?: unknown;

  constructor(opts: {
    method: string;
    path: string;
    reason: string;
    body?: unknown;
    idempotencyKey?: string;
    attempts?: number;
    correlationId?: string;
    cause?: unknown;
  }) {
    super(`${opts.method} ${opts.path} answered with an unusable response: ${opts.reason}`, {
      ...opts,
      outcome: changesState(opts.method) ? "applied" : "not_applied",
    });
    this.name = "VenlyResponseError";
    this.method = opts.method;
    this.path = opts.path;
    this.reason = opts.reason;
    Object.defineProperty(this, "body", { value: opts.body, enumerable: false });
  }
}

export type VenlyRequestErrorCode =
  | "invalid-path-parameter"
  | "invalid-amount"
  | "invalid-tenant"
  | "invalid-idempotency-key"
  | "account-out-of-scope";

/** Thrown before anything is sent: the call itself is wrong. */
export class VenlyRequestError extends VenlyError {
  readonly code: VenlyRequestErrorCode;

  constructor(code: VenlyRequestErrorCode, message: string) {
    super(message, { outcome: "not_applied" });
    this.name = "VenlyRequestError";
    this.code = code;
  }
}

/**
 * Thrown when the OAuth2 token endpoint rejects the client credentials, or answers
 * with a success status whose body carries no usable `access_token`. The second
 * case is caught at the auth boundary on purpose: caching a token-less payload would
 * send `Bearer undefined` on every later request and surface as a 401 somewhere else.
 */
export class VenlyAuthError extends VenlyError {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown, reason?: string) {
    const succeeded = status >= 200 && status < 300;
    super(
      reason
        ? succeeded
          ? `OAuth2 token response (${status}) is unusable: ${reason}`
          : `OAuth2 token request failed with ${status}: ${reason}`
        : `OAuth2 token request failed with ${status}`,
      { outcome: "not_applied" },
    );
    this.name = "VenlyAuthError";
    this.status = status;
    this.body = body;
  }
}
