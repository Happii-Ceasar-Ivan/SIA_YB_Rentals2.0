import type {
  BranchCode,
  FuelLevel,
  Invoice,
  InvoiceLine,
  PhotoAngle,
  RentalStatus,
  AuditService,
  DlqQueue,
  ReservationStatus,
  Vehicle,
  VehicleClass,
} from "../types";
import { makeUsers, makeVehicles, DAILY_RATE, type MockUser } from "./fixtures";

export interface ReservationRec {
  id: string;
  customer_id: string;
  vehicle_id: number;
  start: string;
  end: string;
  status: ReservationStatus;
  amount: number;
  created_at: string;
  pickup_branch: BranchCode;
  return_branch: BranchCode;
  dropoff_fee_pending: boolean;
  cancel_reason: "CUSTOMER" | "HOLD_EXPIRED" | null;
  cancelled_at: string | null;
  hold_expires_at: string | null;
  invoice_id: string;
}

/** One rental per paid reservation. OVERDUE is not stored: see rentalStatus(). */
export interface RentalRec {
  rental_id: string;
  reservation_id: string;
  status: Exclude<RentalStatus, "OVERDUE">;
  released_at: string | null;
  release_odometer_km: number | null;
  release_fuel: FuelLevel | null;
  returned_at: string | null;
  actual_return_branch: BranchCode | null;
  return_odometer_km: number | null;
  return_fuel: FuelLevel | null;
  hours_late: number | null;
  dropoff_pending: boolean;
  return_invoice_id: string | null;
  photos: {
    phase: "PICKUP" | "RETURN" | "DAMAGE";
    angle: PhotoAngle;
    key: string;
  }[];
  damage_report: { id: string; severity: string; notes: string } | null;
}

export interface MaintenanceRec {
  id: number;
  vehicle_id: number;
  kind: string;
  odometer_km: number;
  notes: string | null;
  recorded_by: string;
  performed_at: string;
}

/** A message sitting in a dead-letter queue (B5). Personal keys are already "[removed]". */
export interface DlqRec {
  message_id: string;
  queue: DlqQueue;
  error: string | null;
  original_routing_key: string | null;
  retries: number;
  body: unknown;
}

/** One audit row (F5). Never holds a password, token or setup link. */
export interface AuditRec {
  service: AuditService;
  id: number;
  at: string;
  actor_id: string | null;
  actor_role: string | null;
  action: string;
  entity: string;
  entity_id: string | null;
  detail: Record<string, unknown>;
}

/** One scheduled rate row (PUT /rates). Append-only; the base card (2026-12-01) is not stored. */
export interface RateScheduleRec {
  branch: BranchCode;
  vehicle_class: VehicleClass;
  effective_from: string;
  daily_rate: number;
  overdue_hourly_rate: number;
}

export interface StoredResponse {
  hash: string;
  status: number;
  body: unknown;
}

export interface MockState {
  users: MockUser[];
  vehicles: Vehicle[];
  reservations: Map<string, ReservationRec>;
  invoices: Map<string, Invoice>;
  rentals: Map<string, RentalRec>;
  maintenance: MaintenanceRec[];
  /** Dead-letter messages (B5). Replaying one removes it. */
  dlq: DlqRec[];
  /** Audit rows of all services (F5). Staff-account changes append to it. */
  audit: AuditRec[];
  nextAuditId: number;
  idempotency: Map<string, StoredResponse>;
  /** User the (mock) refresh cookie belongs to. */
  refreshUserId: string | null;
  /** Value of the simulated JS-readable `yb_csrf` cookie (double submit). */
  csrf: string | null;
  /** Issued access tokens carry this generation; older ones answer 401 (forced expiry). */
  accessGen: number;
  /**
   * D-64 token version, per user and every role: a role or branch change, a disable and a
   * password or two-step reset raise it, so that user's older access tokens answer 401.
   * A token carries accessGen + this number.
   */
  tokenVersions: Record<string, number>;
  /** Rate rows scheduled with PUT /rates (owner_admin). */
  rateSchedule: RateScheduleRec[];
  /** Per-user attempt counters for the mock's rate limits ("export:<id>", "delete:<id>"). */
  limits: Record<string, number>;
  /** Email of the last password-reset request. */
  resetEmail: string | null;
  nextLineId: number;
  /**
   * How long after a payment the reservation turns CONFIRMED (stands in for the
   * billing -> booking event). 0 = at once (default); null = never (stuck confirmation).
   */
  confirmDelayMs: number | null;
  /** Reservation id -> when it confirms (ms), or null = never. */
  pendingConfirm: Map<string, number | null>;
  now: () => number;
}

// Fixed ids so tests and screens can point at seeded rows.
export const SEED = {
  pickupReady: "00000000-0000-4000-8000-0000000000a1", // CONFIRMED, paid, licence ok, MKT, due today
  pickupBlocked: "00000000-0000-4000-8000-0000000000a2", // CONFIRMED, unpaid, no licence, MKT, due today
  activeToday: "00000000-0000-4000-8000-0000000000a3", // ACTIVE, MKT, due back today
  overdue: "00000000-0000-4000-8000-0000000000a4", // ACTIVE, Family SUV, ended exactly 3 h ago
  // Rental ids (a rental has its own id, A-26 DROPPED).
  rentalPickupReady: "00000000-0000-4000-8000-0000000000c1",
  rentalPickupBlocked: "00000000-0000-4000-8000-0000000000c2",
  rentalActiveToday: "00000000-0000-4000-8000-0000000000c3",
  rentalOverdue: "00000000-0000-4000-8000-0000000000c4",
} as const;

const HOUR = 3_600_000;
const MANILA = 8 * HOUR;

/** ISO 8601 with a +08:00 offset (A-23). */
export const toIso = (ms: number): string =>
  new Date(ms + MANILA).toISOString().replace(/\.\d{3}Z$/, "+08:00");
/** YYYY-MM-DD of an instant in Asia/Manila. */
export const manilaDate = (ms: number): string =>
  new Date(ms + MANILA).toISOString().slice(0, 10);
const startOfManilaDay = (ms: number): number =>
  Date.parse(`${manilaDate(ms)}T00:00:00+08:00`);

export const HOLD_MINUTES = 15;
export const PICKUP_ANGLES: PhotoAngle[] = ["FRONT", "REAR", "LEFT", "RIGHT"];

function seedDlq(): DlqRec[] {
  return [
    {
      message_id: `booking.confirmed:${SEED.pickupReady}`,
      queue: "rental.booking.q.dlq",
      error: "KeyError: 'start'",
      original_routing_key: "booking.confirmed",
      retries: 3,
      body: { reservation_id: SEED.pickupReady, email: "[removed]" },
    },
    {
      message_id: `booking.confirmed:${SEED.pickupBlocked}`,
      queue: "rental.booking.q.dlq",
      error: "TimeoutError: fleet service did not answer",
      original_routing_key: "booking.confirmed",
      retries: 3,
      body: { reservation_id: SEED.pickupBlocked, name: "[removed]" },
    },
    {
      message_id: "notification.send:mock-0001",
      queue: "notification.dlq",
      error: "SMTPConnectError: connection refused",
      original_routing_key: "notification.send",
      retries: 3,
      body: { template: "return_receipt", to: "[removed]" },
    },
  ];
}

function seedAudit(): AuditRec[] {
  const row = (
    id: number,
    service: AuditService,
    at: string,
    actor_id: string,
    actor_role: string,
    action: string,
    entity: string,
    entity_id: string | null,
    detail: Record<string, unknown>,
  ): AuditRec => ({
    service,
    id,
    at,
    actor_id,
    actor_role,
    action,
    entity,
    entity_id,
    detail,
  });
  return [
    row(
      1,
      "customer",
      "2026-12-02T10:15:00+08:00",
      "u-staff-1",
      "branch_staff",
      "licence.verify",
      "licence",
      "lic-1",
      { result: "VERIFIED" },
    ),
    row(
      2,
      "fleet",
      "2026-12-02T14:30:00+08:00",
      "u-fleet-1",
      "fleet_admin",
      "vehicle.update",
      "vehicle",
      "11",
      { status: { before: "AVAILABLE", after: "MAINTENANCE" } },
    ),
    row(
      3,
      "billing",
      "2026-12-03T09:05:00+08:00",
      "u-owner-1",
      "owner_admin",
      "invoice.waiver",
      "invoice",
      null,
      { amount: 50000, reason: "[removed]" },
    ),
    row(
      4,
      "notification",
      "2026-12-03T16:40:00+08:00",
      "u-it-1",
      "it_admin",
      "dlq.replay",
      "dlq_message",
      "notification.send:mock-0000",
      { queue: "notification.dlq" },
    ),
  ];
}

let clock: (() => number) | null = null;
let state: MockState = build();

function build(): MockState {
  const now = () => (clock ? clock() : Date.now());
  const s: MockState = {
    users: makeUsers(),
    vehicles: makeVehicles(),
    reservations: new Map(),
    invoices: new Map(),
    rentals: new Map(),
    maintenance: [
      {
        id: 1,
        vehicle_id: 11,
        kind: "PMS",
        odometer_km: 12000,
        notes: "Oil and filter change.",
        recorded_by: "u-fleet-1",
        performed_at: "2026-05-02T10:00:00+08:00",
      },
    ],
    dlq: seedDlq(),
    audit: seedAudit(),
    nextAuditId: 100,
    idempotency: new Map(),
    refreshUserId: null,
    csrf: null,
    accessGen: 1,
    tokenVersions: {},
    rateSchedule: [],
    limits: {},
    resetEmail: null,
    nextLineId: 100,
    confirmDelayMs: 0,
    pendingConfirm: new Map(),
    now,
  };
  seed(s);
  return s;
}

// ---- persistence across full page loads (browser mock builds only) ----
// The real backend keeps its state between page loads; the mock keeps it in
// sessionStorage (this tab only) once enableMockPersistence() is called, so a refresh,
// a redirect to the mock gateway page and back, or a new page load keeps the bookings
// and the (simulated) refresh cookie. Unit tests never enable it.

const STORE = "yb.mock.state.v1";
let persist = false;

type Stored = Omit<
  MockState,
  | "now"
  | "reservations"
  | "invoices"
  | "rentals"
  | "idempotency"
  | "pendingConfirm"
> & {
  reservations: [string, ReservationRec][];
  invoices: [string, Invoice][];
  rentals: [string, RentalRec][];
  idempotency: [string, StoredResponse][];
  pendingConfirm: [string, number | null][];
};

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** Writes the state to sessionStorage when persistence is on. Safe to call anywhere. */
export function saveMockState(): void {
  if (!persist) return;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { now: _now, ...rest } = state;
  const out: Stored = {
    ...rest,
    reservations: [...state.reservations],
    invoices: [...state.invoices],
    rentals: [...state.rentals],
    idempotency: [...state.idempotency],
    pendingConfirm: [...state.pendingConfirm],
  };
  try {
    storage()?.setItem(STORE, JSON.stringify(out));
  } catch {
    // full or blocked: the in-memory state still works for this page
  }
}

function loadStored(): MockState | null {
  try {
    const raw = storage()?.getItem(STORE);
    if (!raw) return null;
    const v = JSON.parse(raw) as Stored;
    return {
      ...v,
      dlq: v.dlq ?? seedDlq(), // older stored tabs have none
      audit: v.audit ?? seedAudit(),
      nextAuditId: v.nextAuditId ?? 100,
      tokenVersions: v.tokenVersions ?? {},
      rateSchedule: v.rateSchedule ?? [],
      limits: v.limits ?? {},
      reservations: new Map(v.reservations),
      invoices: new Map(v.invoices),
      rentals: new Map(v.rentals),
      idempotency: new Map(v.idempotency),
      pendingConfirm: new Map(v.pendingConfirm),
      now: () => (clock ? clock() : Date.now()),
    };
  } catch {
    return null;
  }
}

/** Browser mock builds: keep the mock state across page loads in this tab. */
export function enableMockPersistence(): void {
  if (persist) return;
  persist = true;
  const stored = loadStored();
  if (stored) state = stored;
  else saveMockState();
}

export function newLineId(s: MockState): number {
  return s.nextLineId++;
}

/** A fresh invoice (spec shape) with the given lines. The total is the sum of charged lines. */
export function makeInvoice(
  s: MockState,
  init: {
    invoice_id: string;
    reservation_id: string;
    lines: InvoiceLine[];
    status?: Invoice["status"];
    kind?: "RESERVATION" | "RETURN";
  },
): Invoice {
  const inv: Invoice = {
    invoice_id: init.invoice_id,
    reservation_id: init.reservation_id,
    amount: init.lines.reduce((sum, l) => sum + (l.amount ?? 0), 0),
    status: init.status ?? "PENDING",
    paid_at: null,
    payments: [],
    currency: "PHP",
    voided_at: null,
    void_reason: null,
    lines: init.lines,
    refunds: [],
    kind: init.kind ?? "RESERVATION",
  };
  s.invoices.set(inv.invoice_id, inv);
  return inv;
}

export function recordPayment(s: MockState, inv: Invoice, atMs: number) {
  const at = toIso(atMs);
  inv.payments.push({
    gateway_ref: `MOCK-${inv.invoice_id.slice(-4)}-${inv.payments.length}`,
    amount: inv.amount,
    provider: "GCASH",
    received_at: at,
  });
  inv.status = "PAID";
  inv.paid_at = at;
}

export function makeRental(
  s: MockState,
  rental_id: string,
  reservation_id: string,
): RentalRec {
  const r: RentalRec = {
    rental_id,
    reservation_id,
    status: "READY",
    released_at: null,
    release_odometer_km: null,
    release_fuel: null,
    returned_at: null,
    actual_return_branch: null,
    return_odometer_km: null,
    return_fuel: null,
    hours_late: null,
    dropoff_pending: false,
    return_invoice_id: null,
    photos: [],
    damage_report: null,
  };
  s.rentals.set(rental_id, r);
  return r;
}

function addSeed(
  s: MockState,
  id: string,
  invoiceId: string,
  rentalId: string,
  customer: string,
  vehicleId: number,
  startMs: number,
  endMs: number,
  status: ReservationStatus,
  paid: boolean,
) {
  const v = s.vehicles.find((x) => x.id === vehicleId)!;
  const rate = DAILY_RATE[v.vehicle_class];
  const days = Math.max(1, Math.ceil((endMs - startMs) / (24 * HOUR)));
  const amount = rate * days;
  s.reservations.set(id, {
    id,
    customer_id: customer,
    vehicle_id: vehicleId,
    start: toIso(startMs),
    end: toIso(endMs),
    status,
    amount,
    created_at: toIso(s.now() - 72 * HOUR),
    pickup_branch: v.branch,
    return_branch: v.branch,
    dropoff_fee_pending: false,
    cancel_reason: null,
    cancelled_at: null,
    hold_expires_at: null,
    invoice_id: invoiceId,
  });
  const inv = makeInvoice(s, {
    invoice_id: invoiceId,
    reservation_id: id,
    lines: [
      {
        id: newLineId(s),
        code: "RENTAL",
        quantity: days,
        unit_amount: rate,
        amount,
      },
    ],
  });
  if (paid) recordPayment(s, inv, startMs - 24 * HOUR);
  const rental = makeRental(s, rentalId, id);
  if (status === "ACTIVE") {
    rental.status = "RELEASED";
    rental.released_at = toIso(startMs);
    rental.release_odometer_km = v.odometer_km;
    rental.release_fuel = "FULL";
    rental.photos = PICKUP_ANGLES.map((angle) => ({
      phase: "PICKUP" as const,
      angle,
      key: `rentals/${rentalId}/${angle.toLowerCase()}.jpg`,
    }));
  }
}

function seed(s: MockState) {
  const now = s.now();
  const today = startOfManilaDay(now);
  const inv = (n: number) => `00000000-0000-4000-8000-0000000001b${n}`;
  // MKT vehicles: 2 sedan, 5 sedan, 8 SUV, 11 van.
  addSeed(
    s,
    SEED.pickupReady,
    inv(1),
    SEED.rentalPickupReady,
    "u-cust-1",
    2,
    today + 10 * HOUR,
    today + 58 * HOUR,
    "CONFIRMED",
    true,
  );
  addSeed(
    s,
    SEED.pickupBlocked,
    inv(2),
    SEED.rentalPickupBlocked,
    "u-cust-2",
    5,
    today + 11 * HOUR,
    today + 59 * HOUR,
    "CONFIRMED",
    false,
  );
  addSeed(
    s,
    SEED.activeToday,
    inv(3),
    SEED.rentalActiveToday,
    "u-cust-1",
    11,
    today - 48 * HOUR,
    today + 23 * HOUR,
    "ACTIVE",
    true,
  );
  addSeed(
    s,
    SEED.overdue,
    inv(4),
    SEED.rentalOverdue,
    "u-cust-2",
    8,
    now - 51 * HOUR,
    now - 3 * HOUR,
    "ACTIVE",
    true,
  );
  s.vehicles.find((v) => v.id === 11)!.status = "RENTED";
  s.vehicles.find((v) => v.id === 8)!.status = "OVERDUE";
}

export const getState = (): MockState => state;

/** Back to the seed data. Pass `now` to freeze the mock clock (used by tests). */
export function resetMockState(opts: { now?: number } = {}): void {
  clock = opts.now === undefined ? null : () => opts.now as number;
  state = build();
  setCsrfCookie(state, null);
  try {
    storage()?.removeItem(STORE);
  } catch {
    // nothing stored
  }
  saveMockState();
}

/** Simulates the server setting (or deleting) the `yb_csrf` cookie, Path=/. */
export function setCsrfCookie(s: MockState, value: string | null): void {
  s.csrf = value;
  if (typeof document === "undefined") return;
  document.cookie =
    value === null
      ? "yb_csrf=; path=/; max-age=0"
      : `yb_csrf=${value}; path=/; samesite=strict`;
}

/** Test hook: every access token issued so far now answers 401 (the refresh cookie still works). */
export function mockExpireAccessTokens(): void {
  state.accessGen++;
  saveMockState();
}

/** D-64: ends every access token this user holds (role change, disable, password or two-step reset). */
export function endUserTokens(s: MockState, userId: string): void {
  s.tokenVersions[userId] = (s.tokenVersions[userId] ?? 0) + 1;
}

/** Test hook: the refresh cookie is gone or revoked, so the next refresh answers 401. */
export function mockEndRefreshSession(): void {
  state.refreshUserId = null;
  saveMockState();
}

/**
 * Test hook: as if this user had signed in earlier in this tab. Sets the (simulated)
 * refresh cookie and yb_csrf, so the next page load's session bootstrap signs them in.
 */
export function mockSignInAs(userId: string): void {
  if (!state.users.some((u) => u.user_id === userId))
    throw new Error(`No mock user ${userId}`);
  state.refreshUserId = userId;
  setCsrfCookie(state, crypto.randomUUID());
  saveMockState();
}

/** Test hook: the hold of this PENDING_PAYMENT reservation runs out now. */
export function mockExpireHold(reservationId: string): void {
  const r = state.reservations.get(reservationId);
  if (!r) throw new Error(`No mock reservation ${reservationId}`);
  if (r.status === "PENDING_PAYMENT")
    r.hold_expires_at = toIso(state.now() - 1000);
  expireHolds(state);
  saveMockState();
}

/**
 * Test hook: how long a payment takes to confirm the reservation. 0 = at once,
 * null = never (the "still confirming" case). Affects later payments only.
 */
export function mockSetConfirmDelay(ms: number | null): void {
  state.confirmDelayMs = ms;
  saveMockState();
}

/** Test hook: every payment still waiting to confirm its reservation confirms now. */
export function mockConfirmNow(): void {
  for (const id of state.pendingConfirm.keys())
    state.pendingConfirm.set(id, state.now());
  applyConfirmations(state);
  saveMockState();
}

/** Test hook: the gateway confirms every PENDING refund (billing's refund webhook). */
export function mockCompleteRefunds(): void {
  const at = toIso(state.now());
  for (const inv of state.invoices.values()) {
    let changed = false;
    for (const r of inv.refunds) {
      if (r.status !== "PENDING") continue;
      r.status = "REFUNDED";
      r.completed_at = at;
      changed = true;
    }
    // REFUNDED only when every payment came back (one refund per payment, as billing does).
    const back = inv.refunds.filter((r) => r.status === "REFUNDED").length;
    if (
      changed &&
      inv.payments.length > 0 &&
      back >= inv.payments.length &&
      (inv.status === "PAID" || inv.status === "VOID")
    )
      inv.status = "REFUNDED";
  }
  saveMockState();
}

function confirm(s: MockState, r: ReservationRec) {
  if (r.status !== "PENDING_PAYMENT") return;
  r.status = "CONFIRMED";
  r.hold_expires_at = null;
  if (![...s.rentals.values()].some((x) => x.reservation_id === r.id)) {
    makeRental(s, crypto.randomUUID(), r.id);
  }
}

/** Payments whose confirmation delay has passed confirm their reservation. Runs before every mock request. */
export function applyConfirmations(s: MockState): void {
  const now = s.now();
  for (const [id, at] of s.pendingConfirm) {
    if (at === null || at > now) continue;
    s.pendingConfirm.delete(id);
    const r = s.reservations.get(id);
    if (r) confirm(s, r);
  }
}

function addRefund(
  inv: Invoice,
  amount: number,
  reason: Invoice["refunds"][number]["reason"],
  at: string,
) {
  inv.refunds.push({
    id: crypto.randomUUID(),
    amount,
    reason,
    status: "PENDING",
    requested_at: at,
    completed_at: null,
  });
}

/**
 * Holds that ran out: the reservation is CANCELLED (cancel_reason HOLD_EXPIRED) and its
 * unpaid invoice is VOID. Runs before every mock request.
 */
export function expireHolds(s: MockState): void {
  const now = s.now();
  for (const r of s.reservations.values()) {
    if (
      r.status !== "PENDING_PAYMENT" ||
      !r.hold_expires_at ||
      Date.parse(r.hold_expires_at) > now
    )
      continue;
    r.status = "CANCELLED";
    r.cancel_reason = "HOLD_EXPIRED";
    r.cancelled_at = r.hold_expires_at;
    r.hold_expires_at = null;
    s.pendingConfirm.delete(r.id);
    const inv = s.invoices.get(r.invoice_id);
    if (inv && inv.status === "PENDING") {
      inv.status = "VOID";
      inv.voided_at = r.cancelled_at;
      inv.void_reason = "HOLD_EXPIRED";
    } else if (inv && inv.status === "PAID") {
      // Paid, but the hold ran out before booking saw the payment (billing close_invoice):
      // the reservation stays CANCELLED and every payment is refunded.
      for (const p of inv.payments)
        addRefund(inv, p.amount, "HOLD_EXPIRED", r.cancelled_at!);
    }
  }
}

/** What a client sees: a rental still out after the reservation's end is OVERDUE. */
export function rentalStatus(
  rental: RentalRec,
  res: ReservationRec,
  now: number,
): RentalStatus {
  return rental.status === "RELEASED" && Date.parse(res.end) < now
    ? "OVERDUE"
    : rental.status;
}

/**
 * Mock stand-in for the payment webhook, following billing (B3):
 * - PENDING invoice: PAID; the booking invoice's reservation turns CONFIRMED (and gets
 *   its READY rental) after `confirmDelayMs` (0 = at once, null = never).
 * - VOID or REFUNDED invoice (paid after the hold ended or a cancel): the payment is
 *   kept and refunded, reason INVOICE_VOID (PENDING until mockCompleteRefunds()).
 * - PAID invoice: nothing (the real gateway reuses one gatewayRef per invoice, so a
 *   second pay is a duplicate webhook).
 * Dev and test helper only. The browser has no such call in production.
 */
export function mockPayInvoice(invoiceId: string): void {
  const s = state;
  expireHolds(s);
  const inv = s.invoices.get(invoiceId);
  if (!inv) throw new Error(`No mock invoice ${invoiceId}`);
  const now = s.now();
  if (inv.status === "VOID" || inv.status === "REFUNDED") {
    inv.payments.push({
      gateway_ref: `MOCK-${inv.invoice_id.slice(-4)}-${inv.payments.length}`,
      amount: inv.amount,
      provider: "GCASH",
      received_at: toIso(now),
    });
    addRefund(inv, inv.amount, "INVOICE_VOID", toIso(now));
  } else if (inv.status === "PENDING") {
    recordPayment(s, inv, now);
    const r = s.reservations.get(inv.reservation_id);
    if (r && r.status === "PENDING_PAYMENT") {
      const delay = s.confirmDelayMs;
      if (delay === 0) confirm(s, r);
      else s.pendingConfirm.set(r.id, delay === null ? null : now + delay);
    }
  }
  saveMockState();
}
