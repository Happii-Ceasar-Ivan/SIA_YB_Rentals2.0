import { ApiProblem, type Invoice, type Refund, type Reservation } from "@/api";

// What /booking/payment-return shows, decided ONLY from the server's reservation and
// invoice. The gateway's `status` in the URL proves nothing: it only says which copy fits
// while the server has not decided yet (success -> keep checking; failed/cancelled ->
// "payment not completed"). Pure functions, no React, so every state is unit-tested.

export type GatewayStatus = "success" | "failed" | "cancelled";

export interface ReturnQuery {
  invoiceId: string;
  reservationId: string;
  status: GatewayStatus;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES: readonly string[] = ["success", "failed", "cancelled"];

type Params = { [key: string]: string | string[] | undefined };
const one = (v: string | string[] | undefined) =>
  typeof v === "string" ? v : undefined;

/** The gateway's redirect query, or null when anything is missing or malformed. */
export function parseReturnQuery(p: Params): ReturnQuery | null {
  const invoiceId = one(p.invoice);
  const reservationId = one(p.reservation);
  const status = one(p.status);
  if (!invoiceId || !reservationId || !status) return null;
  if (!UUID.test(invoiceId) || !UUID.test(reservationId)) return null;
  if (!STATUSES.includes(status)) return null;
  return { invoiceId, reservationId, status: status as GatewayStatus };
}

export interface Snapshot {
  reservation: Reservation;
  invoice: Invoice;
}

/** Refunds for a payment that reached an expired hold (billing: INVOICE_VOID or HOLD_EXPIRED). */
const LATE_REFUND: readonly Refund["reason"][] = [
  "INVOICE_VOID",
  "HOLD_EXPIRED",
];

export type Outcome =
  /** The server says CONFIRMED (or later: ACTIVE, COMPLETED). */
  | { kind: "confirmed" }
  /** The hold ended before the payment arrived; the server refunds these rows. */
  | { kind: "lateRefund"; refunds: Refund[] }
  /** The hold ended with no payment. `endedAt` is the server's time (may be null). */
  | { kind: "holdEnded"; endedAt: string | null }
  /** Every payment was refunded (e.g. cancelled after paying). */
  | { kind: "refunded"; refunds: Refund[] }
  /** Cancelled or VOID for another reason. */
  | { kind: "cancelled" }
  /** Not decided yet: keep checking. `for` = what we are waiting for. */
  | { kind: "waiting"; for: "confirmation" | "refund" }
  /** The gateway said failed or cancelled and the server shows no payment. */
  | {
      kind: "notCompleted";
      canRetry: boolean;
      holdExpiresAt: string | null;
    };

const DONE = new Set(["CONFIRMED", "ACTIVE", "COMPLETED"]);

/**
 * Precedence: confirmed > hold expired (late refund / waiting for the refund / hold
 * ended) > refunded > cancelled or VOID > pending (waiting or not completed).
 * `nowMs` only decides whether "Pay again" is offered before the hold ends; the server
 * still refuses an expired hold (409 VOID).
 */
export function classify(
  { reservation: r, invoice: inv }: Snapshot,
  gateway: GatewayStatus,
  nowMs: number,
): Outcome {
  if (DONE.has(r.status)) return { kind: "confirmed" };

  const holdExpired =
    (r.status === "CANCELLED" && r.cancel_reason === "HOLD_EXPIRED") ||
    inv.void_reason === "HOLD_EXPIRED";
  if (holdExpired) {
    const late = inv.refunds.filter((x) => LATE_REFUND.includes(x.reason));
    if (late.length > 0) return { kind: "lateRefund", refunds: late };
    // A payment (or the gateway's word that one went through) but no refund row yet:
    // billing is still closing the invoice. Don't say "nothing was charged" yet.
    if (
      inv.payments.length > 0 ||
      inv.status === "PAID" ||
      gateway === "success"
    )
      return { kind: "waiting", for: "refund" };
    return { kind: "holdEnded", endedAt: r.cancelled_at ?? inv.voided_at };
  }

  if (inv.status === "REFUNDED")
    return { kind: "refunded", refunds: inv.refunds };
  if (r.status === "CANCELLED" || inv.status === "VOID")
    return { kind: "cancelled" };

  // PENDING_PAYMENT from here on.
  if (inv.status === "PAID" || gateway === "success")
    return { kind: "waiting", for: "confirmation" };
  const holdOpen =
    r.hold_expires_at !== null && Date.parse(r.hold_expires_at) > nowMs;
  return {
    kind: "notCompleted",
    canRetry: inv.status === "PENDING" && holdOpen,
    holdExpiresAt: r.hold_expires_at,
  };
}

/** The booking and invoice must point at each other, else treat the return as not found. */
export function matches(s: Snapshot, q: ReturnQuery): boolean {
  const reservationInvoice =
    s.reservation.invoice_id === q.invoiceId &&
    (s.invoice.kind === undefined || s.invoice.kind === "RESERVATION");
  const returnInvoice =
    s.reservation.return_invoice_id === q.invoiceId &&
    (s.invoice.kind === undefined || s.invoice.kind === "RETURN");
  return (
    s.reservation.id === q.reservationId &&
    s.invoice.invoice_id === q.invoiceId &&
    s.invoice.reservation_id === s.reservation.id &&
    (reservationInvoice || returnInvoice)
  );
}

/** 5xx or 429 while polling: try again on the next tick instead of giving up. */
export function isTransient(err: unknown): boolean {
  return err instanceof ApiProblem && (err.status >= 500 || err.status === 429);
}

export interface PollOptions {
  load: () => Promise<Snapshot>;
  decide: (s: Snapshot) => Outcome;
  /** Total time to keep checking (NFR-PERF-003: 60 s). 0 = check once. */
  budgetMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** Delay before the 2nd check; grows by 1.5x up to `maxDelayMs`. */
  firstDelayMs?: number;
  maxDelayMs?: number;
  /** Each fresh snapshot, decided or not (the page shows "checking" meanwhile). */
  onSnapshot?: (s: Snapshot, o: Outcome) => void;
  isCancelled?: () => boolean;
}

export type PollResult =
  | { type: "settled"; snapshot: Snapshot; outcome: Outcome }
  /** Budget used up while still waiting; `last` is the last answer, if any. */
  | { type: "timeout"; last: { snapshot: Snapshot; outcome: Outcome } | null }
  | { type: "error"; error: unknown }
  | { type: "cancelled" };

/** Checks until the outcome is decided, the budget runs out, or a hard error. */
export async function pollOutcome(o: PollOptions): Promise<PollResult> {
  const start = o.now();
  let delay = o.firstDelayMs ?? 500;
  const max = o.maxDelayMs ?? 3000;
  let last: { snapshot: Snapshot; outcome: Outcome } | null = null;
  for (;;) {
    try {
      const snapshot = await o.load();
      if (o.isCancelled?.()) return { type: "cancelled" };
      const outcome = o.decide(snapshot);
      o.onSnapshot?.(snapshot, outcome);
      if (outcome.kind !== "waiting")
        return { type: "settled", snapshot, outcome };
      last = { snapshot, outcome };
    } catch (error) {
      if (o.isCancelled?.()) return { type: "cancelled" };
      if (!isTransient(error)) return { type: "error", error };
    }
    if (o.now() - start + delay > o.budgetMs) return { type: "timeout", last };
    await o.sleep(delay);
    if (o.isCancelled?.()) return { type: "cancelled" };
    delay = Math.min(Math.round(delay * 1.5), max);
  }
}

// ---- display helpers (formatting only) ----

const MANILA = "Asia/Manila";

const timeFmt = new Intl.DateTimeFormat("en-PH", {
  timeZone: MANILA,
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});
const dayFmt = new Intl.DateTimeFormat("en-PH", {
  timeZone: MANILA,
  day: "numeric",
  month: "short",
  year: "numeric",
});

/** "10:15 am, 6 Dec 2026" in Manila time, or null for a missing/bad value. */
export function formatManilaTime(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const time = timeFmt
    .format(d)
    .replace(/\s?([AP])M$/i, (_m, p: string) => ` ${p.toLowerCase()}m`);
  const p = Object.fromEntries(
    dayFmt.formatToParts(d).map((x) => [x.type, x.value]),
  );
  const month = p.month.replace(/\.$/, "").replace("Sept", "Sep");
  return `${time}, ${p.day} ${month} ${p.year}`;
}

const localParts = new Intl.DateTimeFormat("en-CA", {
  timeZone: MANILA,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Any ISO instant -> Manila local "YYYY-MM-DDTHH:mm" (the /search URL format). */
export function toManilaLocal(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = Object.fromEntries(
    localParts.formatToParts(d).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** /search with the same dates, branches and class as this reservation. */
export function searchAgainHref(r: Reservation): string {
  const sp = new URLSearchParams();
  sp.set("branch", r.branch);
  if (r.return_branch !== r.branch) sp.set("return_branch", r.return_branch);
  sp.set("class", r.vehicle_class);
  const start = toManilaLocal(r.start_at);
  const end = toManilaLocal(r.end_at);
  if (start) sp.set("start", start);
  if (end) sp.set("end", end);
  return `/search?${sp.toString()}`;
}
