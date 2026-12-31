/**
 * The write/prepare-tool safety gate. This is the core safety property of the
 * server, enforced in code with a test per tool, not a policy note.
 *
 * Three execution planes, one gate:
 *   1. Mock (default). VENLY_ENV=mock, or unset. Writes execute against
 *      local fixtures: zero credentials, zero network.
 *   2. Sandbox-write (opt-in). VENLY_ENV=qa or staging, plus the separate
 *      operator flag VENLY_MCP_SANDBOX_WRITES=true, plus dedicated tenant
 *      test credentials. Allow-listed writes execute against that QA or
 *      staging tenant. The environment alone never arms writes, so
 *      existing read sessions stay read-only.
 *   3. Everything else, production included. Reads only. Writes refuse
 *      before touching any client, with or without the flag.
 *
 * Two argument rules apply on every plane, before any client access:
 *   1. credential-shaped-parameter – an argument's KEY looks like a
 *      credential (secret, api key, token, password, private key) or its
 *      VALUE is shaped like one (Bearer header, JWT, prefixed API key, PEM
 *      private key). Credentials never belong in tool arguments.
 *   2. unexpected-parameter – a top-level field the tool does not document.
 *      Tool schemas are loose objects, so unknown fields reach this gate
 *      instead of being stripped by validation and silently dropped.
 *
 * Base-URL overrides (VENLY_FINANCE_BASE_URL, VENLY_FUNDFLOW_BASE_URL,
 * VENLY_TOKEN_URL) refuse writes on every plane. The sandbox-write profile
 * pins the QA/staging destinations; an ambiguous target is refused rather
 * than guessed at. prepare_decision and quote_x402_payment stay mock-only:
 * they call refuseWrite, and because they are not on SANDBOX_WRITE_TOOLS the flag cannot open them.
 *
 * Reads are unaffected: this gate covers mutations and preparation tools
 * only.
 */

import {
  ENVIRONMENT_FLAG,
  SANDBOX_WRITE_ENVIRONMENTS,
  SANDBOX_WRITES_FLAG,
  resolveVenlyEnvironment,
  sandboxWritesEnabled,
  type VenlyEnvironment,
} from "./constants.js";
import { errorResult } from "./results.js";

export type EnvLike = Record<string, string | undefined>;

/** Env vars that can point this process at real infrastructure. */
export const BASE_URL_VARS = [
  "VENLY_FINANCE_BASE_URL",
  "VENLY_FUNDFLOW_BASE_URL",
  "VENLY_TOKEN_URL",
] as const;

export type SandboxRefusalRule =
  | "non-mock-base-url"
  | "credential-shaped-parameter"
  | "unexpected-parameter"
  | "sandbox-write-refused"
  | "missing-idempotency-key";

export interface SandboxRefusal {
  rule: SandboxRefusalRule;
  message: string;
}

/**
 * Tools the sandbox-write profile may execute against QA/staging. Every
 * other write or prepare tool stays mock-only. Owners must still confirm
 * each tenant and rail is test-only before an operator enables the profile.
 */
export const SANDBOX_WRITE_TOOLS: ReadonlySet<string> = new Set([
  "create_party",
  "create_account",
  "create_virtual_bank_account",
  "create_fiat_transfer",
  "create_crypto_transfer",
  "approve_ramp_request",
  "reject_ramp_request",
  "create_payment_session",
  "register_payout_bank_account",
  "create_payout_route",
  "prepare_payout_ownership_proof",
  "complete_payout_ownership_proof",
  "request_payout",
]);

/** Tools that stay mock-only even when the sandbox-write profile is on. */
export const MOCK_ONLY_WRITE_TOOLS: ReadonlySet<string> = new Set([
  "prepare_decision",
  "quote_x402_payment",
]);

/**
 * Writes the Finance API deduplicates by the caller-supplied idempotencyKey
 * in the body. In the sandbox-write profile these refuse without one,
 * because a server-minted key turns a retry after a lost response into a
 * second instruction. Mock keeps minting, as before.
 */
export const IDEMPOTENCY_KEY_TOOLS: ReadonlySet<string> = new Set([
  "create_virtual_bank_account",
  "create_fiat_transfer",
  "create_crypto_transfer",
  "create_payment_session",
  "request_payout",
]);

/**
 * Rule 1: the sandbox boundary. Null means the session is the mock sandbox
 * (zero credentials, zero network) and the tool may execute against fixtures.
 */
export function checkSandboxBoundary(tool: string, env: EnvLike): SandboxRefusal | null {
  let environment: string;
  try {
    environment = resolveVenlyEnvironment(env);
  } catch {
    // An unrecognised environment value is not a reason to guess: fail closed.
    return {
      rule: "non-mock-base-url",
      message:
        `${tool} refused: ${ENVIRONMENT_FLAG} is set to an unrecognised value, so this session ` +
        `cannot be confirmed as the mock sandbox. Write and prepare tools on this MCP execute ` +
        `only against the mock sandbox – never a live base URL. No request was sent. ` +
        `Set ${ENVIRONMENT_FLAG}=mock to execute.`,
    };
  }
  if (environment !== "mock") {
    return {
      rule: "non-mock-base-url",
      message:
        `${tool} refused: this session resolves to ${ENVIRONMENT_FLAG}=${environment}, which is a ` +
        `real base URL, and the write/prepare tools on this MCP execute only against the mock ` +
        `sandbox – enforced in code, not by convention. No request was sent and nothing changed. ` +
        `Run with ${ENVIRONMENT_FLAG}=mock (zero credentials, zero network) to execute this tool; ` +
        `live mutations belong to your own reviewed integration over @venlyfinance/sdk.`,
    };
  }
  const pointed = BASE_URL_VARS.filter((key) => Boolean(env[key]));
  if (pointed.length > 0) return baseUrlOverrideRefusal(tool, pointed, "mock");
  return null;
}

/** The base-URL override refusal, worded for the profile that hit it. */
function baseUrlOverrideRefusal(
  tool: string,
  pointed: string[],
  profile: "mock" | "sandbox-write",
): SandboxRefusal {
  const named = `${pointed.join(", ")} ${pointed.length === 1 ? "is" : "are"} set`;
  if (profile === "sandbox-write") {
    return {
      rule: "non-mock-base-url",
      message:
        `${tool} refused: ${named}, so this session points away from the pinned ` +
        `${ENVIRONMENT_FLAG} destination. The sandbox-write profile pins the QA and staging ` +
        `base URLs, so an override is refused rather than guessed at. No request was sent. ` +
        `Unset the base-URL override(s) to execute.`,
    };
  }
  return {
    rule: "non-mock-base-url",
    message:
      `${tool} refused: ${named}, so this ` +
      `session is pointed at a non-mock base URL even though ${ENVIRONMENT_FLAG} resolves to mock. ` +
      `Write and prepare tools execute only against the mock sandbox, so an ambiguous target is ` +
      `refused rather than guessed at. No request was sent. Unset the base-URL override(s) to ` +
      `execute in the sandbox.`,
  };
}

/**
 * Key names that read as credentials. Keys are normalised (lowercase,
 * separators stripped) so `client_secret`, `clientSecret` and `client-secret`
 * all match. Deliberately narrow: `idempotencyKey` and `referenceCode` are
 * legitimate parameters and must never trip this.
 */
function credentialShapedKey(key: string): string | null {
  const normalised = key.toLowerCase().replace(/[-_.]/g, "");
  if (normalised.includes("secret")) return "the key names a secret";
  if (normalised.includes("password") || normalised.includes("passphrase")) {
    return "the key names a password";
  }
  if (normalised.includes("credential")) return "the key names a credential";
  if (normalised.includes("apikey")) return "the key names an API key";
  if (normalised.includes("bearer")) return "the key names a bearer token";
  if (
    normalised.includes("privatekey") ||
    normalised.includes("privkey") ||
    normalised.includes("signingkey") ||
    normalised.includes("signerkey")
  ) {
    return "the key names a private key";
  }
  if (normalised.includes("mnemonic") || normalised.includes("seedphrase")) {
    return "the key names a wallet seed";
  }
  if (normalised === "token" || normalised.endsWith("token")) {
    return "the key names a token";
  }
  return null;
}

/**
 * Value shapes that are unambiguously credentials. Deliberately conservative:
 * long opaque strings are NOT flagged, because legitimate parameters carry
 * them (0x addresses, ownership-proof signatures, IBANs).
 */
function credentialShapedValue(value: string, keyHint = ""): string | null {
  if (/^Bearer\s+\S+/i.test(value)) return "the value is a Bearer authorization header";
  if (/^eyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]*$/.test(value)) return "the value is shaped like a JWT";
  if (/^(sk|rk|pk)[-_](live|test|prod)[-_][A-Za-z0-9]{8,}$/i.test(value)) {
    return "the value is shaped like a prefixed API key";
  }
  if (value.includes("-----BEGIN") && value.includes("PRIVATE KEY-----")) {
    return "the value is a PEM private key";
  }
  // 0x + 64 hex is ambiguous: a transaction hash and a raw 32-byte private
  // key share the shape. The key name resolves it - hash-named parameters
  // (blockchainTransactionHash et al.) are the one legitimate carrier; the
  // same value under any other name is treated as a raw private key.
  if (/^0x[0-9a-fA-F]{64}$/.test(value) && !keyHint.toLowerCase().includes("hash")) {
    return "the value is shaped like a raw 32-byte private key";
  }
  return null;
}

/**
 * Rule 2: recursive scan of a tool's arguments for credential-shaped keys and
 * values. Returns the first offending path, or null when the args are clean.
 */
export function findCredentialShapedParam(
  args: unknown,
  path = "",
): { path: string; reason: string } | null {
  if (typeof args === "string") {
    const keyHint = path.split(".").pop()?.replace(/\[\d+\]$/, "") ?? "";
    const reason = credentialShapedValue(args, keyHint);
    return reason ? { path: path || "(value)", reason } : null;
  }
  if (Array.isArray(args)) {
    for (let i = 0; i < args.length; i += 1) {
      const hit = findCredentialShapedParam(args[i], `${path}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (args !== null && typeof args === "object") {
    for (const [key, value] of Object.entries(args)) {
      const keyPath = path ? `${path}.${key}` : key;
      const keyReason = credentialShapedKey(key);
      if (keyReason) return { path: keyPath, reason: keyReason };
      const hit = findCredentialShapedParam(value, keyPath);
      if (hit) return hit;
    }
  }
  return null;
}

/**
 * The combined gate every write/prepare tool calls FIRST, before validation
 * and before any client access. Returns a ready-to-return MCP error result
 * when the call must be refused, or null when the sandbox may execute it.
 */
export function refuseNonSandbox(
  tool: string,
  args: unknown,
  env: EnvLike,
): ReturnType<typeof errorResult> | null {
  const credential = findCredentialShapedParam(args);
  if (credential) {
    return errorResult(
      `${tool} refused: parameter "${credential.path}" looks like a credential (${credential.reason}). ` +
        `Write and prepare tools on this MCP never accept credential-shaped parameters – the mock ` +
        `sandbox needs none, and a live credential never belongs in a tool argument. Nothing was ` +
        `sent or stored.`,
    );
  }
  const boundary = checkSandboxBoundary(tool, env);
  if (boundary) return errorResult(boundary.message);
  return null;
}

/**
 * Top-level fields a tool does not document. Tool schemas are loose objects,
 * so these reach the handler instead of being stripped by validation.
 * Returns the first offending field name, or null when args are expected.
 */
const ADDRESS_FIELDS = [
  "addressLine1",
  "addressLine2",
  "city",
  "state",
  "postalCode",
  "country",
] as const;

const PARTY_FIELDS = [
  "partyType",
  "externalId",
  "firstName",
  "lastName",
  "name",
  "vatNumber",
  "address",
] as const;

const BANK_ADDRESS_FIELDS = [
  "street1",
  "city",
  "region",
  "postalCode",
  "country",
] as const;

function unexpectedKeys(
  value: unknown,
  allowedFields: readonly string[],
  path: string,
): string | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const allowed = new Set(allowedFields);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) return path ? path + "." + key : key;
  }
  return null;
}

function nestedUnexpected(args: Record<string, unknown>): string | null {
  const address = unexpectedKeys(args.address, ADDRESS_FIELDS, "address");
  if (address !== null) return address;
  const party = args.party;
  const partyUnexpected = unexpectedKeys(party, PARTY_FIELDS, "party");
  if (partyUnexpected !== null) return partyUnexpected;
  if (party !== null && typeof party === "object" && !Array.isArray(party)) {
    const nestedAddress = unexpectedKeys(
      (party as Record<string, unknown>).address,
      ADDRESS_FIELDS,
      "party.address",
    );
    if (nestedAddress !== null) return nestedAddress;
  }
  const bank = unexpectedKeys(args.bankAddress, BANK_ADDRESS_FIELDS, "bankAddress");
  if (bank !== null) return bank;
  return null;
}

export function findUnexpectedParam(
  args: unknown,
  allowedFields: readonly string[],
): string | null {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return null;
  const top = unexpectedKeys(args, allowedFields, "");
  if (top !== null) return top;
  return nestedUnexpected(args as Record<string, unknown>);
}

/** True when this session runs the opt-in sandbox-write profile. */
export function sandboxWriteActive(env: EnvLike): boolean {
  if (!sandboxWritesEnabled(env)) return false;
  try {
    return (SANDBOX_WRITE_ENVIRONMENTS as readonly string[]).includes(
      resolveVenlyEnvironment(env),
    );
  } catch {
    return false;
  }
}

export interface WriteGatePolicy {
  /** Top-level fields the tool documents. Anything else refuses. */
  allowedFields: readonly string[];
}

/**
 * The gate for allow-listed write tools (SANDBOX_WRITE_TOOLS). Same
 * argument rules as refuseNonSandbox, plus the profile decision. With the
 * opt-in off, a non-mock refusal matches refuseNonSandbox, except that
 * unexpected parameters now refuse on every plane, including mock.
 * prepare_decision and quote_x402_payment also call this gate, and stay
 * mock-only because they are absent from SANDBOX_WRITE_TOOLS.
 */
export function checkWriteGate(
  tool: string,
  args: unknown,
  env: EnvLike,
  policy: WriteGatePolicy,
): SandboxRefusal | null {
  const credential = findCredentialShapedParam(args);
  if (credential) {
    return {
      rule: "credential-shaped-parameter",
      message:
        `${tool} refused: parameter "${credential.path}" looks like a credential (${credential.reason}). ` +
        `Write and prepare tools on this MCP never accept credential-shaped parameters – the mock ` +
        `sandbox needs none, and a live credential never belongs in a tool argument. Nothing was ` +
        `sent or stored.`,
    };
  }
  const unexpected = findUnexpectedParam(args, policy.allowedFields);
  if (unexpected !== null) {
    return {
      rule: "unexpected-parameter",
      message:
        `${tool} refused: unexpected parameter "${unexpected}". Write and prepare tools accept ` +
        `only their documented parameters, and unexpected fields are refused rather than dropped. ` +
        `Nothing was sent or stored.`,
    };
  }
  const boundary = checkSandboxBoundary(tool, env);
  if (!boundary) return null;
  // The default gate refused. Only the sandbox-write profile can still
  // allow this call, and only for a known cause. Every other refusal
  // stands exactly as the default gate worded it.
  let environment: VenlyEnvironment;
  try {
    environment = resolveVenlyEnvironment(env);
  } catch {
    return boundary;
  }
  if (environment === "mock") return boundary;
  if (!sandboxWritesEnabled(env)) return boundary;
  if (environment === "production") {
    return {
      rule: "sandbox-write-refused",
      message:
        `${tool} refused: production writes stay refused even with the sandbox-write profile ` +
        `enabled (${SANDBOX_WRITES_FLAG}=true). The sandbox-write profile executes only against ` +
        `qa or staging, with dedicated tenant test credentials. No request was sent.`,
    };
  }
  if (!SANDBOX_WRITE_TOOLS.has(tool)) return boundary;
  const pointed = BASE_URL_VARS.filter((key) => Boolean(env[key]));
  if (pointed.length > 0) return baseUrlOverrideRefusal(tool, pointed, "sandbox-write");
  if (!env.VENLY_CLIENT_ID || !env.VENLY_CLIENT_SECRET) {
    return {
      rule: "sandbox-write-refused",
      message:
        `${tool} refused: the sandbox-write profile needs dedicated tenant test credentials. ` +
        `Set VENLY_CLIENT_ID and VENLY_CLIENT_SECRET for a QA or staging test tenant. ` +
        `No request was sent.`,
    };
  }
  if (IDEMPOTENCY_KEY_TOOLS.has(tool)) {
    const key = (args as { idempotencyKey?: unknown } | null)?.idempotencyKey;
    if (typeof key !== "string" || key.trim().length === 0) {
      return {
        rule: "missing-idempotency-key",
        message:
          `${tool} refused: the sandbox-write profile requires a caller-supplied idempotencyKey. ` +
          `Supply a stable key for this instruction and reuse the same key on every retry, so a ` +
          `retry after a lost response returns the original record instead of creating a second ` +
          `one. No request was sent.`,
      };
    }
    if (
      tool === "create_payment_session" &&
      !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(key)
    ) {
      return {
        rule: "missing-idempotency-key",
        message:
          tool + " refused: the sandbox-write profile requires a UUID idempotencyKey for a payment session. " +
          "Supply a stable UUID and reuse the same key on every retry. No request was sent.",
      };
    }
  }
  return null;
}

/** checkWriteGate as a ready-to-return MCP error result, or null to run. */
export function refuseWrite(
  tool: string,
  args: unknown,
  env: EnvLike,
  policy: WriteGatePolicy,
): ReturnType<typeof errorResult> | null {
  const refusal = checkWriteGate(tool, args, env, policy);
  return refusal ? errorResult(refusal.message) : null;
}
