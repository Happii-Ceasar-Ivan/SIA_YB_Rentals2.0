import type { Invoice, InvoiceLine, Reservation } from "@/api";
import { branchLabel } from "@/components/site/branch-labels";
import { formatPeso } from "@/components/site/format";

// What /book/pay/[id] and /book/done/[id] show, decided ONLY from the server's
// reservation and invoice. Pure functions (no React) so every state is unit-tested.
// Nothing here adds, multiplies or rounds a price.

export interface PaySnapshot {
  reservation: Reservation;
  /** null when the reservation has no invoice (e.g. cancelled before one existed). */
  invoice: Invoice | null;
}

const DONE = new Set(["CONFIRMED", "ACTIVE", "COMPLETED"]);

export type PayOutcome =
  /** Pending payment, hold still open: show Pay. `holdExpiresMs` null = the server sent no time. */
  | { kind: "pay"; holdExpiresMs: number | null }
  /** The server says CONFIRMED or later. */
  | { kind: "confirmed" }
  /** The invoice is PAID but the reservation is not CONFIRMED yet. */
  | { kind: "paidConfirming" }
  /** The hold ended. `endedAt` is the server's time (may be null). */
  | { kind: "holdEnded"; endedAt: string | null }
  | { kind: "refunded" }
  /** Cancelled, or VOID for another reason. */
  | { kind: "cancelled" };

/**
 * Precedence: confirmed > paid-but-confirming > hold ended > refunded > cancelled or VOID >
 * pay. `nowMs` is only used to hide Pay once the server's hold_expires_at has passed (the
 * server still refuses an expired hold with 409 VOID).
 */
export function classifyPay(s: PaySnapshot, nowMs: number): PayOutcome {
  const { reservation: r, invoice: inv } = s;
  if (DONE.has(r.status)) return { kind: "confirmed" };
  if (inv?.status === "PAID") return { kind: "paidConfirming" };

  const holdEnded =
    (r.status === "CANCELLED" && r.cancel_reason === "HOLD_EXPIRED") ||
    inv?.void_reason === "HOLD_EXPIRED";
  if (holdEnded) {
    return {
      kind: "holdEnded",
      endedAt: r.cancelled_at ?? inv?.voided_at ?? r.hold_expires_at,
    };
  }
  if (inv?.status === "REFUNDED") return { kind: "refunded" };
  if (r.status === "CANCELLED" || inv?.status === "VOID" || !inv)
    return { kind: "cancelled" };

  // PENDING_PAYMENT with a PENDING invoice.
  const ms = r.hold_expires_at === null ? null : Date.parse(r.hold_expires_at);
  const expiresMs = ms === null || Number.isNaN(ms) ? null : ms;
  if (expiresMs !== null && expiresMs <= nowMs)
    return { kind: "holdEnded", endedAt: r.hold_expires_at };
  return { kind: "pay", holdExpiresMs: expiresMs };
}

// ---- countdown ----

/** Whole seconds left until the server's hold_expires_at (never negative). */
export function secondsLeft(holdExpiresMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((holdExpiresMs - nowMs) / 1000));
}

/** "14:59". Minutes are not capped at 59: a hold is 15 minutes, but never wrap. */
export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

/** Remaining seconds at which the screen reader hears an update (not every second). */
export const ANNOUNCE_AT = [600, 300, 120, 60, 30] as const;

/** The announcement bucket for `left` seconds: changes only when a threshold is crossed. */
export function announceBucket(left: number): number {
  if (left <= 0) return 0;
  for (let i = ANNOUNCE_AT.length - 1; i >= 0; i--)
    if (left <= ANNOUNCE_AT[i]) return ANNOUNCE_AT[i];
  return -1; // above every threshold: the opening message
}

function spoken(seconds: number): string {
  if (seconds < 60) return `${seconds} seconds`;
  const m = Math.ceil(seconds / 60);
  return `${m} ${m === 1 ? "minute" : "minutes"}`;
}

/** Screen-reader text for a bucket. `left` is used only for the opening message. */
export function announcement(bucket: number, left: number): string {
  if (bucket === 0) return "Your hold has ended.";
  if (bucket === -1) return `You have about ${spoken(left)} to pay.`;
  return `${spoken(bucket)} left to pay.`;
}

// ---- invoice line labels (built from the code: the server sends no text) ----

export function payLineLabel(line: InvoiceLine): {
  label: string;
  note?: string;
} {
  switch (line.code) {
    case "RENTAL":
      return {
        label: `Rental, ${line.quantity} ${line.quantity === 1 ? "day" : "days"}`,
        note:
          line.unit_amount === null
            ? undefined
            : `PHP ${formatPeso(line.unit_amount)} a day`,
      };
    case "DROPOFF":
      return {
        label: "Drop-off at another branch",
        note: line.to ? `Return at ${branchLabel(line.to)}` : undefined,
      };
    case "PENALTY":
      return {
        label: "Late return",
        note:
          line.hours_late === undefined
            ? undefined
            : `${line.hours_late} ${line.hours_late === 1 ? "hour" : "hours"} late`,
      };
    case "WAIVER":
      return { label: "Waiver" };
  }
}
