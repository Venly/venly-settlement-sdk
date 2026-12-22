import { abortable } from "./abort.js";
import { TokenManager } from "./auth.js";
import { parseJson, stringifyJson } from "./decimal.js";
import {
  VenlyApiError,
  VenlyAuthError,
  VenlyConnectionError,
  VenlyResponseError,
  VenlyTimeoutError,
  type ApiErrorBody,
  type RequestOutcome,
} from "./errors.js";

/**
 * When a request may be sent again.
 *
 * - `safe`: repeating it changes nothing. Retried on any transient failure.
 * - `keyed`: the API deduplicates it by the idempotency key in the body.
 *   Retried on any transient failure, always with the same key.
 * - `once`: the API would carry it out twice. Retried only when the API said it
 *   did not process it, or it never left this machine.
 */
export type RetryClass = "safe" | "keyed" | "once";

export interface RequestOptions {
  /** Query string parameters; undefined values are dropped. */
  query?: Record<string, string | number | boolean | readonly (string | number)[] | undefined>;
  /** JSON request body. */
  body?: unknown;
  /**
   * Sent as the `Idempotency-Key` header. The APIs deduplicate on the body's
   * `idempotencyKey`, not on this header, so on its own it does not make a
   * retry safe.
   */
  idempotencyKey?: string;
  /** Extra headers, merged last. */
  headers?: Record<string, string>;
  /** AbortSignal to cancel the request (not retried after abort). */
  signal?: AbortSignal;
  /**
   * How to read a successful body. "json" (default) parses; "text" returns
   * the raw string (e.g. CSV exports); "binary" returns an ArrayBuffer.
   */
  responseType?: "json" | "text" | "binary";
  /**
   * Default: `safe` for GET, HEAD, PUT and DELETE; `keyed` when the body
   * carries an `idempotencyKey`; otherwise `once`.
   */
  retry?: RetryClass;
  /** Overrides the client's `timeoutMs` for this request. */
  timeoutMs?: number;
  /** Contract operation, for `onEvent`. */
  operation?: { id: string; path: string };
}

/**
 * The single seam every resource namespace calls through. `HttpClient` is the
 * network implementation; `MockTransport` (environment: "mock") is the
 * fixture-backed one.
 */
export interface Transport {
  request<T>(method: string, path: string, options?: RequestOptions): Promise<T>;
}

/**
 * Something that happened to a request. Carries no headers, bodies, tokens or
 * resource IDs, so it can go straight to logs and metrics.
 */
export interface VenlyClientEvent {
  type: "request" | "response" | "retry" | "failure";
  /** Contract operation, e.g. `requestPayout`. Absent for `client.request()`. */
  operation?: string;
  method: string;
  /** Route template, e.g. `/accounts/{accountId}/payouts`. Absent for `client.request()`. */
  path?: string;
  /** 1 for the first send. */
  attempt: number;
  status?: number;
  /** Milliseconds since the call started. */
  elapsedMs: number;
  /** Before the next attempt; `retry` events only. */
  delayMs?: number;
  correlationId?: string;
  errorCode?: string;
  /** What the failure left behind; `failure` events only. */
  outcome?: RequestOutcome;
}

export interface HttpClientOptions {
  baseUrl: string;
  tokenManager: TokenManager;
  fetch: typeof fetch;
  /** Total attempts per request including the first. Default 3. */
  maxAttempts?: number;
  /** Base backoff delay in ms; grows exponentially with jitter. Default 250. */
  backoffMs?: number;
  /** Total time per call: token, attempts and backoff together. Default 60000. */
  timeoutMs?: number;
  userAgent?: string;
  /** Whether this API deduplicates writes by an `idempotencyKey` in the body. Default true. */
  deduplicates?: boolean;
  /** Observes requests. Exceptions it throws are ignored. */
  onEvent?: (event: VenlyClientEvent) => void;
}

/** 429 means refused before processing; the others leave the outcome open. */
const TRANSIENT = new Set([429, 502, 503, 504]);
/** Failures raised before a connection exists, so the request was not sent. */
const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);

function wasNotSent(error: unknown): boolean {
  const { code, cause } = (error ?? {}) as { code?: string; cause?: { code?: string } };
  return NOT_SENT.has(code ?? "") || NOT_SENT.has(cause?.code ?? "");
}

function defaultRetry(method: string, body: unknown, deduplicates: boolean): RetryClass {
  const { idempotencyKey, version } = (body ?? {}) as { idempotencyKey?: unknown; version?: unknown };
  // Repeating a versioned PUT that went through answers "stale version".
  if (method === "PUT" && version !== undefined) return "once";
  if (method !== "POST" && method !== "PATCH") return "safe";
  return deduplicates && typeof idempotencyKey === "string" && idempotencyKey ? "keyed" : "once";
}

const sleep = (ms: number, signal: AbortSignal): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return abortable(new Promise<void>((resolve) => (timer = setTimeout(resolve, ms))), signal).finally(() =>
    clearTimeout(timer),
  );
};

/** Retry-After as milliseconds: seconds or an HTTP date. */
function retryAfter(res: Response): number | undefined {
  const value = res.headers.get("Retry-After");
  if (!value) return undefined;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return ms > 0 ? ms : undefined;
}

/**
 * Transport shared by every resource namespace: bearer auth with refresh,
 * retries that respect whether an operation may run twice, one deadline per
 * call, and errors that say what a failure left behind.
 */
export class HttpClient implements Transport {
  private readonly opts: Required<Omit<HttpClientOptions, "onEvent">> & Pick<HttpClientOptions, "onEvent">;

  constructor(opts: HttpClientOptions) {
    this.opts = {
      ...opts,
      maxAttempts: opts.maxAttempts ?? 3,
      backoffMs: opts.backoffMs ?? 250,
      timeoutMs: opts.timeoutMs ?? 60_000,
      userAgent: opts.userAgent ?? "venly-sdk",
      deduplicates: opts.deduplicates ?? true,
    };
  }

  async request<T>(verb: string, path: string, options: RequestOptions = {}): Promise<T> {
    // fetch sends "post" as POST, so it has to be classified as one.
    const method = verb.toUpperCase();
    const started = Date.now();
    // Timers beyond 2^31-1 ms fire at once.
    const timeoutMs = Math.min(options.timeoutMs ?? this.opts.timeoutMs, 2 ** 31 - 1);
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(new DeadlineReached()), timeoutMs);
    const cancel = () => deadline.abort(options.signal?.reason);
    if (options.signal?.aborted) cancel();
    else options.signal?.addEventListener("abort", cancel, { once: true });
    const attempt = { count: 0 };
    const emit = (event: Pick<VenlyClientEvent, "type"> & Partial<VenlyClientEvent>) => {
      try {
        const seen: unknown = this.opts.onEvent?.({
          operation: options.operation?.id,
          method,
          path: options.operation?.path,
          attempt: attempt.count,
          elapsedMs: Date.now() - started,
          ...event,
        });
        // An async observer reports its failure here instead of ending the process.
        void Promise.resolve(seen).catch(() => {});
      } catch {
        // An observer must never change what happens to a payment.
      }
    };
    try {
      return await this.run<T>(method, path, options, { signal: deadline.signal, started, timeoutMs, attempt, emit });
    } catch (error) {
      const { outcome, status, code, correlationId } = error as Partial<VenlyApiError>;
      emit({ type: "failure", outcome, status, errorCode: code, correlationId });
      throw error;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", cancel);
    }
  }

  private async run<T>(
    method: string,
    path: string,
    options: RequestOptions,
    run: {
      signal: AbortSignal;
      started: number;
      timeoutMs: number;
      attempt: { count: number };
      emit: (event: Pick<VenlyClientEvent, "type"> & Partial<VenlyClientEvent>) => void;
    },
  ): Promise<T> {
    const { signal, attempt, emit } = run;
    const writes = method !== "GET" && method !== "HEAD";
    const retry = options.retry ?? defaultRetry(method, options.body, this.opts.deduplicates);
    const url = this.buildUrl(path, options.query);
    const payload = options.body === undefined ? undefined : stringifyJson(options.body);
    const headers: Record<string, string> = {
      Accept: options.responseType === "binary" ? "*/*" : "application/json",
      "User-Agent": this.opts.userAgent,
      ...options.headers,
    };
    if (payload !== undefined) headers["Content-Type"] = "application/json";
    // The key the API sees is the one in the body. It is also the one to report.
    const bodyKey = (options.body as { idempotencyKey?: unknown } | undefined)?.idempotencyKey;
    const key = typeof bodyKey === "string" ? bodyKey : options.idempotencyKey;
    if (method === "POST" || method === "PUT" || method === "PATCH") {
      headers["Idempotency-Key"] = key ?? crypto.randomUUID();
    }

    /** True from the first send that may have reached the API without a clear refusal. */
    let undecided = false;
    let retriedAuth = false;
    const context = () => ({
      method,
      path,
      attempts: attempt.count,
      idempotencyKey: retry === "keyed" ? key : undefined,
      outcome: (undecided && writes ? "unknown" : "not_applied") as RequestOutcome,
    });
    /** Our own deadline becomes a typed error; the caller's abort keeps its reason. */
    const interrupted = (): unknown =>
      signal.reason instanceof DeadlineReached
        ? new VenlyTimeoutError(`did not finish within ${run.timeoutMs} ms`, { ...context(), cause: signal.reason })
        : signal.reason;
    const backoff = async (delayMs: number, why: Partial<VenlyClientEvent>) => {
      emit({ type: "retry", delayMs, ...why });
      try {
        await sleep(delayMs, signal);
      } catch {
        throw interrupted();
      }
    };
    /** A wait past the deadline would only end in a less useful error. */
    const fits = (delayMs: number) => Date.now() - run.started + delayMs < run.timeoutMs;

    for (;;) {
      if (signal.aborted) throw interrupted();
      const token = await this.token(signal, backoff).catch((error: unknown) => {
        if (signal.aborted) throw interrupted();
        // Once an attempt may have gone through, that matters more than why the next one could not start.
        if (error instanceof VenlyAuthError && !undecided) throw error;
        throw new VenlyConnectionError("could not get an access token", { ...context(), cause: error });
      });
      headers["Authorization"] = `Bearer ${token}`;
      attempt.count += 1;
      emit({ type: "request" });

      let res: Response;
      let text: string | ArrayBuffer | undefined;
      try {
        res = await abortable(this.opts.fetch(url, { method, headers, body: payload, signal }), signal);
        // Reading belongs to the attempt: a connection can drop half way through the answer.
        if (res.status !== 204) {
          const read: Promise<string | ArrayBuffer> =
            res.ok && options.responseType === "binary" ? res.arrayBuffer() : res.text();
          text = await abortable(read, signal);
        }
      } catch (error) {
        const notSent = wasNotSent(error);
        undecided ||= !notSent;
        if (signal.aborted) throw interrupted();
        const delay = this.backoffDelay(attempt.count);
        if ((retry !== "once" || notSent) && attempt.count < this.opts.maxAttempts && fits(delay)) {
          await backoff(delay, {});
          continue;
        }
        throw new VenlyConnectionError(
          `got no response after ${attempt.count} attempt(s): ${error instanceof Error ? error.message : String(error)}`,
          { ...context(), cause: error },
        );
      }

      const correlationId = res.headers.get("X-Correlation-Id") ?? undefined;
      emit({ type: "response", status: res.status, correlationId });

      if (res.ok) {
        if (text === undefined) return undefined as T;
        if (typeof text !== "string" || options.responseType === "text") return text as T;
        let parsed: unknown;
        try {
          parsed = text ? parseJson(text) : undefined;
        } catch (cause) {
          throw new VenlyResponseError({ ...context(), reason: "the body is not JSON", body: text, correlationId, cause });
        }
        if ((parsed as { success?: unknown } | undefined)?.success === false) {
          // Not a documented answer: assume nothing about what a write did.
          throw this.apiError(res.status, parsed, { ...context(), outcome: writes ? "unknown" : "not_applied" }, correlationId);
        }
        return parsed as T;
      }

      // One transparent re-auth on 401: the token may have been revoked early.
      if (res.status === 401 && !retriedAuth) {
        retriedAuth = true;
        attempt.count -= 1;
        this.opts.tokenManager.invalidate(token);
        continue;
      }

      // An earlier attempt may have gone through. Only a replay refused because
      // the original failed settles that; any other answer is about this attempt.
      const body = parseOrUndefined(text);
      const settled = res.status === 422 && firstCode(body) === "idempotency-conflict";
      const failure = this.apiError(
        res.status,
        body,
        { ...context(), outcome: !undecided || !writes ? undefined : settled ? "not_applied" : "unknown" },
        correlationId,
      );
      // The key is held by an attempt that is still running: the documented
      // answer is to wait and repeat the same call.
      const running = retry === "keyed" && res.status === 409 && failure.code === "idempotency-conflict";
      const refused = res.status === 429;
      if (!refused && (TRANSIENT.has(res.status) || running)) undecided = true;
      const mayRepeat = running || (TRANSIENT.has(res.status) && (refused || retry !== "once"));
      const delay = retryAfter(res) ?? this.backoffDelay(attempt.count);
      if (mayRepeat && attempt.count < this.opts.maxAttempts && fits(delay)) {
        await backoff(delay, { status: res.status, errorCode: failure.code, correlationId });
        continue;
      }
      throw failure;
    }
  }

  /** Nothing has been sent to the API yet, so a failing token endpoint is safe to retry. */
  private async token(
    signal: AbortSignal,
    backoff: (delayMs: number, why: Partial<VenlyClientEvent>) => Promise<void>,
  ): Promise<string> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await abortable(this.opts.tokenManager.getToken(), signal);
      } catch (error) {
        const transient = error instanceof VenlyAuthError ? TRANSIENT.has(error.status) : !signal.aborted;
        if (!transient || attempt >= this.opts.maxAttempts) throw error;
        await backoff(this.backoffDelay(attempt), {});
      }
    }
  }

  private buildUrl(path: string, query?: RequestOptions["query"]): string {
    const url = new URL(this.opts.baseUrl.replace(/\/$/, "") + path);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v === undefined) continue;
      // Array params (e.g. supportedRampTypes) repeat the key per value.
      if (Array.isArray(v)) {
        for (const item of v) url.searchParams.append(k, String(item));
      } else {
        url.searchParams.set(k, String(v));
      }
    }
    return url.toString();
  }

  private backoffDelay(attempt: number): number {
    const base = this.opts.backoffMs * 2 ** (attempt - 1);
    return base + Math.random() * base;
  }

  private apiError(
    status: number,
    body: unknown,
    context: { method: string; path: string; attempts: number; idempotencyKey?: string; outcome?: RequestOutcome },
    correlationId?: string,
  ): VenlyApiError {
    return new VenlyApiError({ ...context, status, body, correlationId, errors: errorList(body) });
  }
}

class DeadlineReached extends Error {}

function errorList(body: unknown): ApiErrorBody[] {
  const errors = (body as { errors?: unknown } | null | undefined)?.errors;
  return Array.isArray(errors) ? (errors as ApiErrorBody[]) : [];
}

const firstCode = (body: unknown): string | undefined => errorList(body)[0]?.code;

function parseOrUndefined(text: string | ArrayBuffer | undefined): unknown {
  try {
    return typeof text === "string" ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}
