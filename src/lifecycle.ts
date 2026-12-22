import type { components } from "./generated/finance.js";

type schemas = components["schemas"];

/** What a status means for the money, so callers never compare status strings themselves. */
export interface MoneyState {
  /**
   * - `pending`: still moving. Nothing to book yet.
   * - `succeeded`: the money arrived.
   * - `failed`: it never arrived.
   * - `returned`: it was sent back.
   * - `unknown`: a status this SDK version does not know. Never treat it as paid.
   */
  phase: "pending" | "succeeded" | "failed" | "returned" | "unknown";
  /** No later status follows. False for a completed payout: it can still be returned. */
  final: boolean;
  /** A person should look at it before anything else is booked or sent. */
  needsReview: boolean;
}

const PENDING: MoneyState = { phase: "pending", final: false, needsReview: false };
const FAILED: MoneyState = { phase: "failed", final: true, needsReview: true };
const RETURNED: MoneyState = { phase: "returned", final: true, needsReview: true };
const SUCCEEDED: MoneyState = { phase: "succeeded", final: true, needsReview: false };
const UNKNOWN: MoneyState = { phase: "unknown", final: false, needsReview: true };

const PAYOUT: Record<schemas["PayoutStatus"], MoneyState> = {
  REQUESTED: PENDING,
  SENDING: PENDING,
  PROVIDER_PROCESSING: PENDING,
  // The receiving bank can bounce it days later: COMPLETED -> RETURNED.
  COMPLETED: { ...SUCCEEDED, final: false },
  REJECTED: FAILED,
  FAILED,
  RETURNED,
};

const TRANSFER: Record<schemas["TransferStatus"], MoneyState> = {
  PENDING,
  COMPLETED: SUCCEEDED,
  FAILED,
};

const PAY_IN: Record<schemas["PayInStatus"], MoneyState> = {
  RECEIVED: PENDING,
  SETTLING: PENDING,
  SETTLED: SUCCEEDED,
  FAILED,
  RETURNED,
};

const read = (table: Record<string, MoneyState>, status: string | undefined): MoneyState =>
  status !== undefined && Object.hasOwn(table, status) ? table[status] : UNKNOWN;

/** Where a payout's money is. */
export const payoutState = (payout: { status?: string }): MoneyState => read(PAYOUT, payout.status);

/** Where a transfer's money is. */
export const transferState = (transfer: { status?: string }): MoneyState => read(TRANSFER, transfer.status);

/** Where a pay-in's money is. A settled pay-in does not say which invoice it pays. */
export const payInState = (payIn: { status?: string }): MoneyState => read(PAY_IN, payIn.status);
