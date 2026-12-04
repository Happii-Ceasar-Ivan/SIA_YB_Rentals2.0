import type {
  Invoice,
  MaintenanceRecord,
  ReservationStatus,
  Vehicle,
} from "../types";
import { makeUsers, makeVehicles, type MockUser } from "./fixtures";

export interface ReservationRec {
  id: string;
  customer_id: string;
  vehicle_id: number;
  start: string;
  end: string;
  /** Stored status. Use effectiveStatus() for what clients see. */
  status: ReservationStatus;
  amount: number;
  created_at: string;
  return_branch: string;
  hold_expires_at: string | null;
  invoice_id: string;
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
  maintenance: MaintenanceRecord[];
  idempotency: Map<string, StoredResponse>;
  /** User the (mock) refresh cookie belongs to. */
  refreshUserId: string | null;
  /** Email of the last password-reset request. */
  resetEmail: string | null;
  now: () => number;
}

// Fixed ids so tests and screens can point at seeded rows.
export const SEED = {
  pickupReady: "00000000-0000-4000-8000-0000000000a1", // CONFIRMED, paid, licence ok, Makati, due today
  pickupBlocked: "00000000-0000-4000-8000-0000000000a2", // CONFIRMED, unpaid, no licence, Makati, due today
  activeToday: "00000000-0000-4000-8000-0000000000a3", // ACTIVE, Makati, due back today
  overdue: "00000000-0000-4000-8000-0000000000a4", // ACTIVE, Family SUV, ended exactly 3 h ago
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

let clock: (() => number) | null = null;
let state: MockState = build();

function build(): MockState {
  const now = () => (clock ? clock() : Date.now());
  const s: MockState = {
    users: makeUsers(),
    vehicles: makeVehicles(),
    reservations: new Map(),
    invoices: new Map(),
    maintenance: [
      {
        id: "mt-1",
        vehicle_id: 11,
        kind: "PMS",
        performed_on: "2026-05-02",
        odometer_km: 27000,
        notes: "Oil and filter change.",
      },
    ],
    idempotency: new Map(),
    refreshUserId: null,
    resetEmail: null,
    now,
  };
  seed(s);
  return s;
}

function addSeed(
  s: MockState,
  id: string,
  invoiceId: string,
  customer: string,
  vehicleId: number,
  startMs: number,
  endMs: number,
  status: ReservationStatus,
  paid: boolean,
) {
  const v = s.vehicles.find((x) => x.id === vehicleId)!;
  const days = Math.max(1, Math.ceil((endMs - startMs) / (24 * HOUR)));
  const amount = v.daily_rate * days;
  s.reservations.set(id, {
    id,
    customer_id: customer,
    vehicle_id: vehicleId,
    start: toIso(startMs),
    end: toIso(endMs),
    status,
    amount,
    created_at: toIso(s.now() - 72 * HOUR),
    return_branch: v.branch,
    hold_expires_at: null,
    invoice_id: invoiceId,
  });
  s.invoices.set(invoiceId, {
    invoice_id: invoiceId,
    reservation_id: id,
    amount,
    status: paid ? "PAID" : "PENDING",
    paid_at: paid ? toIso(startMs - 24 * HOUR) : null,
    payments: paid
      ? [
          {
            gateway_ref: `MOCK-${invoiceId.slice(-4)}`,
            amount,
            provider: "GCASH",
            received_at: toIso(startMs - 24 * HOUR),
          },
        ]
      : [],
    lines: [
      {
        label: `${v.plate}, ${days} ${days === 1 ? "day" : "days"} at ${v.daily_rate.toLocaleString("en-US")} a day`,
        amount,
      },
    ],
  });
}

function seed(s: MockState) {
  const now = s.now();
  const today = startOfManilaDay(now);
  const inv = (n: number) => `00000000-0000-4000-8000-0000000001b${n}`;
  // Makati vehicles: 2 sedan, 5 sedan, 8 SUV, 11 van.
  addSeed(
    s,
    SEED.pickupReady,
    inv(1),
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
}

/** What a client sees: holds that ran out are EXPIRED, late rentals are OVERDUE. */
export function effectiveStatus(
  r: ReservationRec,
  now: number,
): ReservationStatus {
  if (
    r.status === "PENDING_PAYMENT" &&
    r.hold_expires_at &&
    Date.parse(r.hold_expires_at) <= now
  ) {
    return "EXPIRED";
  }
  if (r.status === "ACTIVE" && Date.parse(r.end) < now) return "OVERDUE";
  return r.status;
}

/**
 * Mock stand-in for the payment webhook: marks the invoice PAID and confirms the
 * reservation. Dev and test helper only. The browser has no such call in production.
 */
export function mockPayInvoice(invoiceId: string): void {
  const s = state;
  const inv = s.invoices.get(invoiceId);
  if (!inv) throw new Error(`No mock invoice ${invoiceId}`);
  const paid = inv.payments.reduce((sum, p) => sum + p.amount, 0);
  const at = toIso(s.now());
  inv.payments.push({
    gateway_ref: `MOCK-${s.now()}`,
    amount: inv.amount - paid,
    provider: "GCASH",
    received_at: at,
  });
  inv.status = "PAID";
  inv.paid_at = at;
  const r = s.reservations.get(inv.reservation_id);
  if (r && r.status === "PENDING_PAYMENT") r.status = "CONFIRMED";
}
