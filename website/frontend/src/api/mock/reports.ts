import type { BranchCode, Dashboard, FleetStatus, Vehicle } from "../types";
import type { MockState } from "./state";

// Report figures for the mock (B5). They are built from the mock state the way the real
// service builds them from events, so a screen shows numbers that move when a booking or
// a payment happens. Real values differ; only the shape is the contract.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const dayStart = (d: string) => Date.parse(`${d}T00:00:00+08:00`);
const round1 = (n: number) => Math.round(n * 10) / 10;

export const daysBetween = (from: string, to: string) =>
  (dayStart(to) - dayStart(from)) / DAY + 1;

const inPeriod = (ms: number, from: string, to: string) =>
  ms >= dayStart(from) && ms < dayStart(to) + DAY;

export function band(
  pct: number | null,
): Dashboard["utilisation"][number]["band"] {
  if (pct === null) return "NO_DATA";
  return pct < 55 ? "BELOW_TARGET" : pct <= 80 ? "ON_TARGET" : "ABOVE_TARGET";
}

export function fleetStatus(vehicles: Vehicle[]): FleetStatus["items"] {
  const counts = new Map<string, FleetStatus["items"][number]>();
  for (const v of vehicles) {
    const key = `${v.branch}|${v.vehicle_class}|${v.status}`;
    const row = counts.get(key) ?? {
      branch: v.branch as BranchCode,
      vehicle_class: v.vehicle_class,
      status: v.status,
      count: 0,
    };
    row.count++;
    counts.set(key, row);
  }
  return [...counts.values()];
}

export function dashboard(
  s: MockState,
  from: string,
  to: string,
  branch: BranchCode | null,
): Dashboard {
  const now = s.now();
  const vehicles = s.vehicles.filter((v) => !branch || v.branch === branch);
  const ids = new Set(vehicles.map((v) => v.id));
  const rows = [...s.reservations.values()].filter(
    (r) => !branch || r.pickup_branch === branch,
  );

  const created = rows.filter((r) =>
    inPeriod(Date.parse(r.created_at), from, to),
  );
  const bookings = {
    created: created.length,
    confirmed: created.filter((r) =>
      ["CONFIRMED", "ACTIVE", "COMPLETED"].includes(r.status),
    ).length,
    cancelled: created.filter(
      (r) => r.status === "CANCELLED" && r.cancel_reason === "CUSTOMER",
    ).length,
    expired: created.filter((r) => r.cancel_reason === "HOLD_EXPIRED").length,
  };

  // Revenue = payments in the period minus refunds (in the period) of those payments.
  let reservation = 0;
  let ret = 0;
  let refunded = 0;
  for (const inv of s.invoices.values()) {
    const res = s.reservations.get(inv.reservation_id);
    if (!res || (branch && res.pickup_branch !== branch)) continue;
    for (const p of inv.payments) {
      if (!inPeriod(Date.parse(p.received_at), from, to)) continue;
      if (inv.kind === "RETURN") ret += p.amount;
      else reservation += p.amount;
    }
    for (const r of inv.refunds) {
      if (r.completed_at && inPeriod(Date.parse(r.completed_at), from, to))
        refunded += r.amount;
    }
  }
  const paid = reservation + ret;

  // Utilisation: rented hours / (vehicles x elapsed hours), per branch and class.
  const periodStart = dayStart(from);
  const periodEnd = Math.min(dayStart(to) + DAY, now);
  const elapsed = Math.max(0, periodEnd - periodStart) / HOUR;
  const groups = new Map<string, Dashboard["utilisation"][number]>();
  for (const v of vehicles) {
    const key = `${v.branch}|${v.vehicle_class}`;
    const g = groups.get(key) ?? {
      branch: v.branch as BranchCode,
      vehicle_class: v.vehicle_class,
      vehicles: 0,
      rented_hours: 0,
      available_hours: 0,
      utilisation_pct: null,
      band: "NO_DATA" as const,
    };
    g.vehicles++;
    g.available_hours += elapsed;
    groups.set(key, g);
  }
  for (const r of s.reservations.values()) {
    if (!["ACTIVE", "COMPLETED"].includes(r.status) || !ids.has(r.vehicle_id))
      continue;
    const v = vehicles.find((x) => x.id === r.vehicle_id)!;
    const g = groups.get(`${v.branch}|${v.vehicle_class}`)!;
    const a = Math.max(Date.parse(r.start), periodStart);
    const b = Math.min(Date.parse(r.end), periodEnd);
    if (b > a) g.rented_hours += (b - a) / HOUR;
  }
  const utilisation = [...groups.values()].map((g) => {
    const pct =
      g.available_hours > 0 ? (g.rented_hours / g.available_hours) * 100 : null;
    return {
      ...g,
      rented_hours: round1(g.rented_hours),
      available_hours: round1(g.available_hours),
      utilisation_pct: pct === null ? null : round1(pct),
      band: band(pct),
    };
  });

  // Right now, not by period: overdue cars and unpaid RETURN invoices.
  const overdue = vehicles.filter((v) => v.status === "OVERDUE").length;
  const owed = [...s.invoices.values()].filter((inv) => {
    const res = s.reservations.get(inv.reservation_id);
    return (
      inv.kind === "RETURN" &&
      inv.status === "PENDING" &&
      res &&
      (!branch || res.pickup_branch === branch)
    );
  });

  return {
    period: { from, to, timezone: "Asia/Manila" },
    branch,
    bookings,
    revenue: {
      paid,
      refunded,
      net: paid - refunded,
      reservation,
      return: ret,
      currency: "PHP",
    },
    utilisation,
    overdue: { count: overdue },
    fleet_status: fleetStatus(vehicles).map(({ branch: b, status, count }) => ({
      branch: b,
      status,
      count,
    })),
    outstanding_return_charges: {
      count: owed.length,
      amount: owed.reduce((sum, inv) => sum + inv.amount, 0),
    },
    target_band_pct: [55, 80],
  };
}

const utc = (iso: string | null) =>
  iso ? new Date(Date.parse(iso)).toISOString() : "";

/** Same rule as the server: text that starts with = + - @ gets a leading apostrophe. */
const cell = (v: string | number) => {
  const t = String(v);
  return /^[=+\-@]/.test(t) && typeof v === "string" ? `'${t}` : t;
};
const csv = (rows: (string | number)[][]) =>
  rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";

export function exportCsv(
  s: MockState,
  type: "bookings" | "payments",
  from: string,
  to: string,
): string {
  if (type === "bookings") {
    const rows = [...s.reservations.values()]
      .filter((r) => inPeriod(Date.parse(r.created_at), from, to))
      .map((r) => {
        const v = s.vehicles.find((x) => x.id === r.vehicle_id);
        return [
          r.id,
          r.status,
          v?.vehicle_class ?? "",
          r.pickup_branch,
          r.return_branch,
          utc(r.start),
          utc(r.end),
          utc(r.created_at),
          "", // confirmed_at is not tracked by the mock
          utc(r.cancelled_at),
        ];
      });
    return csv([
      [
        "reservation_id",
        "status",
        "vehicle_class",
        "pickup_branch",
        "return_branch",
        "start_at",
        "end_at",
        "created_at",
        "confirmed_at",
        "cancelled_at",
      ],
      ...rows,
    ]);
  }
  const rows: (string | number)[][] = [];
  for (const inv of s.invoices.values()) {
    const kind = inv.kind ?? "RESERVATION";
    for (const p of inv.payments) {
      if (inPeriod(Date.parse(p.received_at), from, to))
        rows.push([
          "PAYMENT",
          p.gateway_ref,
          inv.invoice_id,
          inv.reservation_id,
          kind,
          p.amount,
          utc(p.received_at),
        ]);
    }
    for (const r of inv.refunds) {
      if (r.completed_at && inPeriod(Date.parse(r.completed_at), from, to))
        rows.push([
          "REFUND",
          r.id,
          inv.invoice_id,
          inv.reservation_id,
          "REFUND",
          -r.amount,
          utc(r.completed_at),
        ]);
    }
  }
  return csv([
    [
      "record_type",
      "reference",
      "invoice_id",
      "reservation_id",
      "kind",
      "amount",
      "occurred_at",
    ],
    ...rows,
  ]);
}
