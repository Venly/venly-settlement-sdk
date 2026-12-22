import { abortable } from "./abort.js";
import { VenlyAuthError } from "./errors.js";

export interface TokenManagerOptions {
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  fetch: typeof fetch;
  /** Seconds subtracted from the token lifetime before it counts as expired. Default 30. */
  expirySkewSeconds?: number;
  /**
   * Give up on a token request after this many ms. Callers share one request, so
   * without a limit of its own a hanging one would block every later call.
   * Default 15000.
   */
  timeoutMs?: number;
}

interface CachedToken {
  accessToken: string;
  /** Epoch millis after which we refresh. */
  refreshAfter: number;
}

/**
 * OAuth2 client-credentials token manager.
 *
 * Venly tokens expire after ~5 minutes; this caches the token, refreshes it
 * `expirySkewSeconds` before expiry, and single-flights concurrent refreshes
 * so N parallel requests trigger one token call, not N.
 */
export class TokenManager {
  private readonly opts: Required<TokenManagerOptions>;
  private cached: CachedToken | null = null;
  private inflight: Promise<string> | null = null;

  constructor(opts: TokenManagerOptions) {
    this.opts = { ...opts, expirySkewSeconds: opts.expirySkewSeconds ?? 30, timeoutMs: opts.timeoutMs ?? 15_000 };
  }

  async getToken(): Promise<string> {
    if (this.cached && Date.now() < this.cached.refreshAfter) {
      return this.cached.accessToken;
    }
    if (!this.inflight) {
      this.inflight = this.fetchToken().finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  /**
   * Drop the cached token, forcing a refresh on the next request (used after a
   * 401). Pass the rejected token so a request that lost the race does not
   * discard the fresh one another request just fetched.
   */
  invalidate(rejected?: string): void {
    if (rejected === undefined || this.cached?.accessToken === rejected) this.cached = null;
  }

  private fetchToken(): Promise<string> {
    // Not AbortSignal.timeout: Node lets the process exit while one is pending,
    // so a script waiting only for a token would end without an error.
    const deadline = new AbortController();
    const timer = setTimeout(
      () => deadline.abort(new DOMException(`token request timed out after ${this.opts.timeoutMs}ms`, "TimeoutError")),
      this.opts.timeoutMs,
    );
    return abortable(this.requestToken(deadline.signal), deadline.signal).finally(() => clearTimeout(timer));
  }

  private async requestToken(signal: AbortSignal): Promise<string> {
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: this.opts.clientId,
      client_secret: this.opts.clientSecret,
    });
    const res = await this.opts.fetch(this.opts.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal,
    });
    // A connection lost here is a connection error, not a bad token response.
    const text = await res.text();
    let json: unknown;
    let isJson = true;
    try {
      json = JSON.parse(text);
    } catch {
      isJson = false;
    }
    if (!res.ok) throw new VenlyAuthError(res.status, isJson ? json : text);
    // The auth boundary validates the payload shape. A success status with no usable
    // access_token must throw here, not be cached and fail later as a 401 that blames
    // the wrong thing.
    if (!isJson) throw new VenlyAuthError(res.status, undefined, "token response was not JSON");
    const payload = (json ?? {}) as { access_token?: unknown; expires_in?: unknown };
    if (typeof payload.access_token !== "string" || payload.access_token.length === 0) {
      throw new VenlyAuthError(res.status, json, "token response carried no access_token");
    }
    const lifetimeSeconds =
      typeof payload.expires_in === "number" && Number.isFinite(payload.expires_in)
        ? payload.expires_in
        : 300;
    this.cached = {
      accessToken: payload.access_token,
      refreshAfter:
        Date.now() + Math.max(lifetimeSeconds - this.opts.expirySkewSeconds, 0) * 1000,
    };
    return this.cached.accessToken;
  }
}
