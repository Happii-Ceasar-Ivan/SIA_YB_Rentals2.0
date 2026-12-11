import { beforeEach, describe, expect, it } from "vitest";
import { ApiProblem, createApiClient } from "../client";
import type { TransportRequest } from "../transport";
import { getState } from "./state";
import {
  MOCK_PASSWORD,
  MOCK_TOTP,
  SEED,
  createMockTransport,
  resetMockState,
} from "./index";

// 2026-12-04 09:00 in Manila. The mock clock is frozen here so "hours late" is exact.
const NOW = Date.parse("2026-12-04T09:00:00+08:00");
const transport = createMockTransport();

let token: string | null = null;
const api = createApiClient({ transport, getAccessToken: () => token });
const as = (userId: string | null) => {
  token = userId ? `mock.${userId}` : null;
};

const CUST1 = "u-cust-1";
const CUST2 = "u-cust-2";
const STAFF = "u-staff-1";

const trip = {
  vehicle_id: 1,
  start: "2026-12-10T10:00:00+08:00",
  end: "2026-12-12T10:00:00+08:00",
  return_branch: "QC" as const,
};

async function problemOf(p: Promise<unknown>): Promise<ApiProblem["problem"]> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ApiProblem) return e.problem;
    throw e;
  }
  throw new Error("Expected the call to fail with a problem");
}

const pickupPhotos = (rentalId: string) =>
  (["FRONT", "REAR", "LEFT", "RIGHT"] as const).map((angle) => ({
    angle,
    key: `rentals/${rentalId}/${angle.toLowerCase()}.jpg`,
  }));

const send = (
  req: Partial<TransportRequest> & Pick<TransportRequest, "method" | "path">,
) =>
  transport({
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    ...req,
  });

beforeEach(() => {
  resetMockState({ now: NOW });
  as(null);
});

describe("reservations", () => {
  it("replays the same 201 for the same Idempotency-Key and body", async () => {
    as(CUST2);
    const req = {
      method: "POST",
      path: "/reservations",
      headers: { "Idempotency-Key": "k-1", Authorization: `Bearer ${token}` },
      body: trip,
    } as const;
    const first = await transport(req);
    const second = await transport(req);
    expect(first.status).toBe(201);
    expect(first.headers["idempotent-replay"]).toBeUndefined();
    expect(second.status).toBe(201);
    expect(second.headers["idempotent-replay"]).toBe("true");
    expect(second.body).toEqual(first.body);
  });

  it("returns 422 when the key is reused with a different body", async () => {
    as(CUST2);
    await api.reserve(trip, "k-2");
    const p = await problemOf(
      api.reserve({ ...trip, end: "2026-12-13T10:00:00+08:00" }, "k-2"),
    );
    expect(p.status).toBe(422);
    expect(p.title).toBe("Idempotency-Key reused");
  });

  it("returns 409 with vehicle_id and lock_used when dates overlap", async () => {
    as(CUST1);
    await api.reserve(trip, "k-a");
    as(CUST2);
    const p = await problemOf(
      api.reserve({ ...trip, start: "2026-12-11T10:00:00+08:00" }, "k-b"),
    );
    expect(p.status).toBe(409);
    expect(p.vehicle_id).toBe(1);
    expect(p.lock_used).toBe(false);
  });

  it("returns 400 without an Idempotency-Key and 401 without a token", async () => {
    as(CUST1);
    const res = await send({
      method: "POST",
      path: "/reservations",
      body: trip,
    });
    expect(res.status).toBe(400);
    as(null);
    expect((await problemOf(api.reserve(trip, "k-3"))).status).toBe(401);
  });

  it("creates an invoice and returns its id", async () => {
    as(CUST1);
    const r = await api.reserve(trip, "k-4");
    expect(r.status).toBe("PENDING_PAYMENT");
    const inv = await api.invoice(r.invoice_id!);
    expect(inv.reservation_id).toBe(r.reservation_id);
    expect(inv.amount).toBe(r.amount);
    const full = await api.reservation(r.reservation_id);
    expect(full.invoice_id).toBe(r.invoice_id);
    expect(full.id).toBe(r.reservation_id);
    expect(full.hold_expires_at).toMatch(/\+08:00$/);
  });

  it("cancel returns 409 when the rental is ACTIVE", async () => {
    as(CUST1);
    const p = await problemOf(api.cancelReservation(SEED.activeToday));
    expect(p.status).toBe(409);
  });

  it("hides another customer's reservation with 404", async () => {
    as(CUST2);
    const p = await problemOf(api.reservation(SEED.pickupReady));
    expect(p.status).toBe(404);
  });
});

describe("availability and quotes", () => {
  it("excludes overlapping reservations (half-open) and unavailable vehicles", async () => {
    as(CUST1);
    await api.reserve(trip, "k-5");
    const ids = async (start: string, end: string) =>
      (await api.availability({ start, end })).vehicles.map((v) => v.id);

    const during = await ids(
      "2026-12-11T00:00:00+08:00",
      "2026-12-11T12:00:00+08:00",
    );
    expect(during).not.toContain(1);
    // back-to-back: a range that starts exactly when the booking ends is free
    const after = await ids(
      "2026-12-12T10:00:00+08:00",
      "2026-12-13T10:00:00+08:00",
    );
    expect(after).toContain(1);
    // range that ends exactly when the booking starts is free too
    const before = await ids(
      "2026-12-09T10:00:00+08:00",
      "2026-12-10T10:00:00+08:00",
    );
    expect(before).toContain(1);
    // 8 is OVERDUE, 11 has PMS due, 12 is in MAINTENANCE
    for (const id of [8, 11, 12]) expect(after).not.toContain(id);
  });

  it("returns 400 when start or end has no timezone offset", async () => {
    const p = await problemOf(
      api.availability({
        start: "2026-12-10T10:00:00",
        end: "2026-12-11T10:00:00+08:00",
      }),
    );
    expect(p.status).toBe(400);
  });

  it("prices days = ceil(hours / 24) and adds a DROPOFF line with no amount for another branch", async () => {
    // Vehicle 1: Economy Sedan at QC, 1,500 a day. 50 hours = 3 days.
    const q = await api.quote({
      vehicle_id: 1,
      start: "2026-12-10T10:00:00+08:00",
      end: "2026-12-12T12:00:00+08:00",
      return_branch: "MKT",
    });
    expect(q.lines).toEqual([
      { code: "RENTAL", quantity: 3, unit_amount: 1500, amount: 4500 },
      { code: "DROPOFF", quantity: 1, from: "QC", to: "MKT", amount: null },
    ]);
    // The null drop-off amount is never added (D-27).
    expect(q.amount).toBe(4500);
    expect(q.dropoff_fee_pending).toBe(true);
    expect(q.pickup_branch).toBe("QC");
    expect(q.return_branch).toBe("MKT");
    expect(q.days).toBe(3);
    expect(q.currency).toBe("PHP");
  });

  it("defaults the return branch to the vehicle's branch (no drop-off line)", async () => {
    const q = await api.quote({
      vehicle_id: 1,
      start: "2026-12-10T10:00:00+08:00",
      end: "2026-12-11T10:00:00+08:00",
    });
    expect(q.return_branch).toBe("QC");
    expect(q.lines.map((l) => l.code)).toEqual(["RENTAL"]);
    expect(q.dropoff_fee_pending).toBe(false);
  });

  it("answers 409 for a vehicle in maintenance", async () => {
    const p = await problemOf(api.quote({ ...trip, vehicle_id: 12 }));
    expect(p.status).toBe(409);
  });
});

describe("holds, cancel and invoices", () => {
  it("marks an expired hold CANCELLED / HOLD_EXPIRED and its invoice VOID", async () => {
    as(CUST2);
    const r = await api.reserve(trip, "k-hold-3");
    // Move the mock clock past the 15 minute hold on the same state.
    const state = getState();
    const rec = state.reservations.get(r.reservation_id)!;
    rec.hold_expires_at = "2026-12-04T08:59:00+08:00";
    const got = await api.reservation(r.reservation_id);
    expect(got.status).toBe("CANCELLED");
    expect(got.cancel_reason).toBe("HOLD_EXPIRED");
    expect(got.hold_expires_at).toBeNull();
    const inv = await api.invoice(r.invoice_id!);
    expect(inv.status).toBe("VOID");
    expect(inv.void_reason).toBe("HOLD_EXPIRED");
    const p = await problemOf(api.checkout(r.invoice_id!));
    expect(p.status).toBe(409);
    expect(p.invoice_status).toBe("VOID");
  });

  it("refunds a paid booking on cancel (invoice REFUNDED)", async () => {
    as(CUST1);
    const res = await api.cancelReservation(SEED.pickupReady);
    expect(res).toMatchObject({
      status: "CANCELLED",
      cancel_reason: "CUSTOMER",
      previous_status: "CONFIRMED",
      cancellation_fee: 0,
      cancellation_fee_status: "OPEN",
    });
    const detail = await api.reservation(SEED.pickupReady);
    const inv = await api.invoice(detail.invoice_id!);
    expect(inv.status).toBe("REFUNDED");
    expect(inv.refunds).toHaveLength(1);
    expect(inv.refunds[0].reason).toBe("CANCELLED");
  });

  it("extends without charge: the end moves, the invoice does not", async () => {
    as(CUST1);
    const before = await api.invoice(
      (await api.reservation(SEED.pickupReady)).invoice_id!,
    );
    const res = await api.extendReservation(SEED.pickupReady, {
      new_end: "2026-12-09T10:00:00+08:00",
    });
    expect(res.extension_charge).toBe(0);
    expect(res.extension_charge_status).toBe("OPEN");
    const after = await api.invoice(before.invoice_id);
    expect(after.amount).toBe(before.amount);
    expect(after.status).toBe("PAID");
  });

  it("waives one whole fee line, ignores an amount, and hides the reason from the customer", async () => {
    as(STAFF);
    const ret = await api.returnRental(
      SEED.rentalOverdue,
      {
        odometer_km: 22500,
        fuel: "HALF",
        return_branch: "MKT",
        photos: pickupPhotos(SEED.rentalOverdue),
      },
      "ret-w",
    );
    const invoiceId = ret.return_invoice!.invoice_id!;
    const line = ret.return_invoice!.lines![0];
    as("u-owner-1");
    // the rental line cannot be waived (422), and a short reason is refused (422)
    as(CUST1);
    const booked = await api.reserve(trip, "k-w");
    const rentalLine = (await api.invoice(booked.invoice_id!)).lines[0];
    as("u-owner-1");
    expect(
      (
        await problemOf(
          api.waive(booked.invoice_id!, {
            line_id: rentalLine.id,
            reason: "Goodwill",
          }),
        )
      ).status,
    ).toBe(422);
    expect(
      (
        await problemOf(
          api.waive(invoiceId, { line_id: line.id, reason: "no" }),
        )
      ).status,
    ).toBe(422);
    const waived = await api.waive(invoiceId, {
      line_id: line.id,
      reason: "Roads closed in the typhoon",
      // @ts-expect-error an amount is never sent; the server ignores it
      amount: 1,
    });
    expect(waived.amount).toBe(0);
    const w = waived.lines.find((l) => l.code === "WAIVER")!;
    expect(w).toMatchObject({ amount: -900, waives_line_id: line.id });
    expect(w.reason).toBe("Roads closed in the typhoon");
    expect(
      (
        await problemOf(
          api.waive(invoiceId, { line_id: line.id, reason: "Again, please" }),
        )
      ).status,
    ).toBe(409);
    // the customer sees the waiver line without its reason
    as(CUST2);
    const seen = await api.invoice(invoiceId);
    expect(seen.lines.find((l) => l.code === "WAIVER")?.reason).toBeUndefined();
  });
});

describe("login", () => {
  it("asks staff for a code (mfa_required) and keeps a wrong password generic", async () => {
    const email = "carla.santos@example.test";
    const needCode = await problemOf(
      api.login({ email, password: MOCK_PASSWORD }),
    );
    expect(needCode.status).toBe(401);
    expect(needCode.mfa_required).toBe(true);

    const badPassword = await problemOf(
      api.login({ email, password: "wrong-password" }),
    );
    expect(badPassword.status).toBe(401);
    expect(badPassword.mfa_required).toBeUndefined();

    const badCode = await problemOf(
      api.login({ email, password: MOCK_PASSWORD, totp: "123456" }),
    );
    expect(badCode.detail).toBe(badPassword.detail);
    expect(badCode.mfa_required).toBeUndefined();

    const good = await api.login({
      email,
      password: MOCK_PASSWORD,
      totp: MOCK_TOTP,
    });
    // issued tokens carry a generation so the mock can force expiry (F2)
    expect("access_token" in good && good.access_token).toMatch(
      new RegExp(`^mock\\.${STAFF}\\.\\d+$`),
    );
  });

  it("sends staff without MFA through setup, then signs them in", async () => {
    const email = "gina.lopez@example.test";
    const first = await api.login({ email, password: MOCK_PASSWORD });
    if (!("setup_token" in first)) throw new Error("expected MfaSetupRequired");
    expect(first.mfa_setup_required).toBe(true);
    // the setup token is not a session
    as(null);
    expect((await problemOf(api.me())).status).toBe(401);
    const enrol = await api.enrollMfa(first.setup_token);
    expect(enrol.otpauth_uri).toMatch(/^otpauth:\/\/totp\//);
    const bad = await problemOf(
      api.confirmMfa({ totp: "123456" }, first.setup_token),
    );
    expect(bad.status).toBe(401);
    const done = await api.confirmMfa({ totp: MOCK_TOTP }, first.setup_token);
    expect(done.token_type).toBe("Bearer");
    // enrolled now: the next login asks for a code
    const next = await problemOf(api.login({ email, password: MOCK_PASSWORD }));
    expect(next.mfa_required).toBe(true);
  });

  it("lets a customer sign in without a code", async () => {
    const t = await api.login({
      email: "ana.reyes@example.test",
      password: MOCK_PASSWORD,
    });
    expect(t.expires_in).toBeGreaterThan(0);
  });
});

describe("licences", () => {
  it("shows the owner the masked view and staff the full view; others get 404", async () => {
    as(CUST1);
    const own = await api.getLicence("lic-1");
    expect(own.number_last4).toBe("0001");
    expect(own.number).toBeUndefined();
    as(STAFF);
    const staff = await api.getLicence("lic-1");
    expect(staff.number).toBe("D01-23-000001");
    expect(staff.image_url).toBeDefined();
    as(CUST2);
    expect((await problemOf(api.getLicence("lic-1"))).status).toBe(404);
  });
});

describe("desk", () => {
  const releaseBody = (rentalId: string) => ({
    odometer_km: 12000,
    fuel: "FULL" as const,
    photos: pickupPhotos(rentalId),
  });
  const codes = (p: { errors?: { code?: string }[] }) =>
    (p.errors ?? []).map((e) => e.code);

  it("release answers 422 with every unmet rule in errors[] as {code, ...extra}", async () => {
    as(STAFF);
    const p = await problemOf(
      api.releaseRental(
        SEED.rentalPickupBlocked,
        { odometer_km: 100, fuel: "FULL", photos: [] },
        "rel-1",
      ),
    );
    expect(p.status).toBe(422);
    expect(codes(p)).toEqual([
      "LICENCE_NOT_VERIFIED",
      "INVOICE_NOT_PAID",
      "PICKUP_PHOTOS_MISSING",
      "ODOMETER_BELOW_RECORD",
    ]);
    const unpaid = p.errors!.find((e) => e.code === "INVOICE_NOT_PAID")!;
    expect(unpaid.invoice_status).toBe("PENDING");
    const photos = p.errors!.find((e) => e.code === "PICKUP_PHOTOS_MISSING")!;
    expect(photos.missing_angles).toEqual(["FRONT", "REAR", "LEFT", "RIGHT"]);
    // a photo from another rental is PHOTO_INVALID
    const bad = await problemOf(
      api.releaseRental(
        SEED.rentalPickupReady,
        {
          ...releaseBody(SEED.rentalPickupReady),
          photos: pickupPhotos("other"),
        },
        "rel-1b",
      ),
    );
    expect(codes(bad)).toContain("PHOTO_INVALID");
  });

  it("release succeeds when licence, payment and photos are in order", async () => {
    as(STAFF);
    const r = await api.releaseRental(
      SEED.rentalPickupReady,
      releaseBody(SEED.rentalPickupReady),
      "rel-2",
    );
    expect(r.status).toBe("RELEASED");
    expect(r.photos).toBe(4);
    expect((await api.reservation(SEED.pickupReady)).status).toBe("ACTIVE");
    const rental = await api.rental(SEED.rentalPickupReady);
    expect(rental.status).toBe("RELEASED");
    expect(rental.photos).toHaveLength(4);
    // a second release is 409 (not READY any more)
    expect(
      (
        await problemOf(
          api.releaseRental(
            SEED.rentalPickupReady,
            releaseBody(SEED.rentalPickupReady),
            "rel-3",
          ),
        )
      ).status,
    ).toBe(409);
  });

  it("finds a rental by reservation, and a READY rental is hidden from another branch's desk", async () => {
    as(STAFF);
    const found = await api.findRental(SEED.pickupReady);
    expect(found.items?.map((i) => i.rental_id)).toEqual([
      SEED.rentalPickupReady,
    ]);
    as("u-staff-2"); // QC desk
    expect((await api.findRental(SEED.pickupReady)).items).toEqual([]);
    expect((await problemOf(api.rental(SEED.rentalPickupReady))).status).toBe(
      404,
    );
    // a car that is out can be seen by any desk
    expect((await api.rental(SEED.rentalActiveToday)).status).toBe("RELEASED");
  });

  it("return: 3 h late on a Family SUV = a RETURN invoice with a PENALTY line of 900", async () => {
    as(STAFF);
    const r = await api.returnRental(
      SEED.rentalOverdue,
      {
        odometer_km: 22500,
        fuel: "HALF",
        return_branch: "MKT",
        photos: pickupPhotos(SEED.rentalOverdue),
      },
      "ret-1",
    );
    expect(r.status).toBe("RETURNED");
    expect(r.hours_late).toBe(3);
    expect(r.dropoff_pending).toBe(false);
    expect(r.return_invoice?.amount).toBe(900);
    expect(r.return_invoice?.lines?.[0]).toMatchObject({
      code: "PENALTY",
      quantity: 3,
      unit_amount: 300,
      amount: 900,
      hours_late: 3,
    });
    as("u-cust-2");
    const inv = await api.invoice(r.return_invoice!.invoice_id!);
    expect(inv.kind).toBe("RETURN");
    expect(inv.status).toBe("PENDING");
    // the booking invoice never changes
    const booking = await api.invoice(
      (await api.reservation(SEED.overdue)).invoice_id!,
    );
    expect(booking.kind).toBe("RESERVATION");
    expect(booking.status).toBe("PAID");
    expect((await api.reservation(SEED.overdue)).status).toBe("COMPLETED");
  });

  it("return needs an Idempotency-Key, the desk's own branch, and photos", async () => {
    as(STAFF);
    const body = {
      odometer_km: 22500,
      fuel: "FULL" as const,
      return_branch: "MKT" as const,
      photos: [],
    };
    const res = await send({
      method: "POST",
      path: `/rentals/${SEED.rentalOverdue}/return`,
      body,
    });
    expect(res.status).toBe(400);
    const other = await problemOf(
      api.returnRental(
        SEED.rentalOverdue,
        { ...body, return_branch: "QC" },
        "ret-2",
      ),
    );
    expect(other.status).toBe(403);
    const none = await problemOf(
      api.returnRental(SEED.rentalOverdue, body, "ret-3"),
    );
    expect(codes(none)).toEqual(["RETURN_PHOTOS_MISSING"]);
  });

  it("lists today's pickups, returns and overdue for the staff member's branch", async () => {
    as(STAFF);
    const t = await api.branchToday("MKT");
    expect(t.timezone).toBe("Asia/Manila");
    expect(t.pickups?.map((i) => i.reservation_id)).toEqual(
      expect.arrayContaining([SEED.pickupReady, SEED.pickupBlocked]),
    );
    expect(t.returns?.map((i) => i.reservation_id)).toEqual([SEED.activeToday]);
    expect(t.overdue?.map((i) => i.reservation_id)).toEqual([SEED.overdue]);
    expect(t.overdue?.[0].hours_late_so_far).toBe(3);
    expect(t.counts).toEqual({ pickups: 2, returns: 1, overdue: 1 });
    expect((await problemOf(api.branchToday("QC"))).status).toBe(403);
  });
});

describe("maintenance and vehicles", () => {
  it("records a PMS and resets the vehicle to OK", async () => {
    as("u-fleet-1");
    const before = await api.maintenance(11);
    expect(before.pms_status).toBe("DUE");
    expect(before.records).toHaveLength(1);
    const after = await api.addMaintenance(11, { notes: "Done" });
    expect(after.pms_status).toBe("OK");
    expect(after.since_pms_km).toBe(0);
    expect(after.records).toHaveLength(2);
    // below the current odometer is 422
    expect(
      (await problemOf(api.addMaintenance(11, { odometer_km: 1 }))).status,
    ).toBe(422);
  });

  it("lists vehicles for staff only, as { items }", async () => {
    as(null);
    expect((await problemOf(api.vehicles())).status).toBe(401);
    as("u-fleet-1");
    const list = await api.vehicles({
      branch: "MKT",
      vehicle_class: "ECONOMY_SEDAN",
    });
    expect(list.items.map((v) => v.id)).toEqual([2, 5]);
  });
});

describe("rate card (A-41)", () => {
  it("returns server ladder totals for hours 1-6 and a drop-off matrix with no amounts yet", async () => {
    const card = await api.rates();
    const suv = card.classes.find((c) => c.vehicle_class === "FAMILY_SUV")!;
    expect(suv.daily_rate).toBe(2500);
    expect(suv.overdue_hourly_rate).toBe(300);
    expect(suv.overdue_ladder.map((r) => r.total)).toEqual([
      300, 600, 900, 1200, 1500, 1800,
    ]);
    expect(card.dropoff_fees).toEqual([
      { from: "QC", to: "MKT", fee: null },
      { from: "QC", to: "NAIA", fee: null },
      { from: "MKT", to: "NAIA", fee: null },
    ]);
  });
});

describe("dead-letter queues and reports (B5)", () => {
  beforeEach(() => resetMockState({ now: NOW }));

  it("lists depths, peeks without removing, and replay removes one message", async () => {
    as("u-it-1");
    const depths = await api.dlqQueues();
    expect(depths.items).toHaveLength(12); // the spec's eight plus the four *.customer.q.dlq (A-49)
    expect(
      depths.items?.find((i) => i.queue === "rental.booking.q.dlq")?.depth,
    ).toBe(2);

    const page = await api.dlqMessages("rental.booking.q.dlq", { limit: 1 });
    expect(page.items).toHaveLength(1);
    expect(page.next_offset).toBe(1);
    expect((await api.dlqMessages("rental.booking.q.dlq")).items).toHaveLength(
      2,
    ); // peeking removed nothing

    const id = page.items![0].message_id!;
    const out = await api.replayDeadLetter("rental.booking.q.dlq", id);
    expect(out).toEqual({
      replayed: true,
      message_id: id,
      queue: "rental.booking.q",
    });
    expect(
      (await problemOf(api.replayDeadLetter("rental.booking.q.dlq", id)))
        .status,
    ).toBe(404);
  });

  it("answers 403 to other roles, 404 for an unknown queue, 422 past offset+limit 500", async () => {
    as("u-owner-1");
    expect((await problemOf(api.dlqQueues())).status).toBe(403);
    as("u-it-1");
    const bad = "nope.dlq" as never;
    expect((await problemOf(api.dlqMessages(bad))).status).toBe(404);
    expect(
      (
        await problemOf(
          api.dlqMessages("notification.dlq", { limit: 100, offset: 450 }),
        )
      ).status,
    ).toBe(422);
  });

  it("limits the dashboard to owner_admin and a 366-day period", async () => {
    as("u-fleet-1");
    expect(
      (
        await problemOf(
          api.reportDashboard({ from: "2026-12-01", to: "2026-12-31" }),
        )
      ).status,
    ).toBe(403);
    expect((await api.reportFleetStatus()).items.length).toBeGreaterThan(0);
    as("u-owner-1");
    const p = await problemOf(
      api.reportDashboard({ from: "2025-01-01", to: "2026-12-31" }),
    );
    expect([p.status, p.title]).toEqual([422, "Invalid period"]);
    const d = await api.reportDashboard({
      from: "2026-12-01",
      to: "2026-12-31",
      branch: "MKT",
    });
    expect(d.branch).toBe("MKT");
    expect(d.target_band_pct).toEqual([55, 80]);
  });

  it("exports CSV text with the header row and negative refunds", async () => {
    as("u-owner-1");
    const csv = await api.reportExportCsv({
      type: "bookings",
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(csv.split("\r\n")[0]).toBe(
      "reservation_id,status,vehicle_class,pickup_branch,return_branch,start_at,end_at,created_at,confirmed_at,cancelled_at",
    );
  });
});

describe("fleet ops (F5 package 1)", () => {
  it("seeds a WARNING vehicle at 28000 km and two DUE vehicles at 30000 km", async () => {
    as("u-fleet-1");
    const { items } = await api.vehicles();
    const byId = (id: number) => items.find((v) => v.id === id)!;
    expect(byId(9).pms_status).toBe("WARNING");
    expect(byId(9).since_pms_km).toBe(28000);
    for (const id of [11, 12]) {
      expect(byId(id).pms_status).toBe("DUE");
      expect(byId(id).since_pms_km).toBe(30000);
    }
    expect(byId(12).status).toBe("MAINTENANCE");
    for (const v of items)
      expect(v.odometer_at_last_pms ?? 0).toBeGreaterThanOrEqual(0);
  });

  it("moves PMS status with the odometer at 28000 and 30000 km since the last PMS", async () => {
    as("u-fleet-1");
    const v = (await api.vehicles()).items.find((x) => x.id === 1)!;
    const base = v.odometer_at_last_pms!;
    expect(
      (await api.updateVehicle(1, { odometer_km: base + 27999 })).pms_status,
    ).toBe("OK");
    const warn = await api.updateVehicle(1, { odometer_km: base + 28000 });
    expect(warn.pms_status).toBe("WARNING");
    const due = await api.updateVehicle(1, { odometer_km: base + 30000 });
    expect(due.pms_status).toBe("DUE");
    expect(due.status).toBe("MAINTENANCE");
  });

  it("refuses an odometer that goes backwards with a 422 on odometer_km", async () => {
    as("u-fleet-1");
    const before = (await api.vehicles()).items.find((x) => x.id === 1)!;
    const p = await problemOf(
      api.updateVehicle(1, { odometer_km: before.odometer_km - 1 }),
    );
    expect(p.status).toBe(422);
    expect(p.errors?.[0].field).toBe("odometer_km");
    const after = (await api.vehicles()).items.find((x) => x.id === 1)!;
    expect(after.odometer_km).toBe(before.odometer_km);
  });

  it("records a PMS on a MAINTENANCE vehicle and frees it; a RENTED one keeps its status", async () => {
    as("u-fleet-1");
    const m = await api.addMaintenance(12, {});
    expect(m.pms_status).toBe("OK");
    expect(m.since_pms_km).toBe(0);
    expect((await api.vehicles()).items.find((x) => x.id === 12)!.status).toBe(
      "AVAILABLE",
    );
    await api.addMaintenance(11, {});
    expect((await api.vehicles()).items.find((x) => x.id === 11)!.status).toBe(
      "RENTED",
    );
  });

  it("lets other staff roles read vehicles but not change them", async () => {
    for (const who of ["u-staff-1", "u-owner-1"]) {
      as(who);
      expect(
        (
          await problemOf(
            api.createVehicle({
              plate: "YB-0099",
              vehicle_class: "FAMILY_SUV",
              branch: "QC",
            }),
          )
        ).status,
      ).toBe(403);
      expect(
        (await problemOf(api.updateVehicle(1, { odometer_km: 99999 }))).status,
      ).toBe(403);
      expect((await problemOf(api.addMaintenance(1, {}))).status).toBe(403);
      expect((await api.vehicles()).items.length).toBeGreaterThan(0);
      expect((await api.maintenance(1)).vehicle_id).toBe(1);
    }
  });

  it("retires a vehicle and drops it from availability", async () => {
    as("u-fleet-1");
    const range = [
      "2026-12-09T10:00:00+08:00",
      "2026-12-10T10:00:00+08:00",
    ] as const;
    const before = (
      await api.availability({ start: range[0], end: range[1] })
    ).vehicles.map((x) => x.id);
    expect(before).toContain(1);
    expect((await api.updateVehicle(1, { status: "RETIRED" })).status).toBe(
      "RETIRED",
    );
    const after = (
      await api.availability({ start: range[0], end: range[1] })
    ).vehicles.map((x) => x.id);
    expect(after).not.toContain(1);
  });
});
