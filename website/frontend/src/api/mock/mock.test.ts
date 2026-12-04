import { beforeEach, describe, expect, it } from "vitest";
import { ApiProblem, createApiClient } from "../client";
import type { TransportRequest } from "../transport";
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
  return_branch: "Quezon City",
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

  it("prices days = ceil(hours / 24) and adds a drop-off line for another branch", async () => {
    // Vehicle 1: Economy Sedan at Quezon City, 1,500 a day. 50 hours = 3 days.
    const q = await api.quote({
      vehicle_id: 1,
      start: "2026-12-10T10:00:00+08:00",
      end: "2026-12-12T12:00:00+08:00",
      return_branch: "Makati",
    });
    expect(q.lines.map((l) => l.amount)).toEqual([4500, 500]);
    expect(q.amount).toBe(5000);
    expect(q.currency).toBe("PHP");
    expect(q.lines[0].label).toBe("Economy Sedan, 3 days at 1,500 a day");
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
    expect("access_token" in good && good.access_token).toBe(`mock.${STAFF}`);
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
  it("release returns 422 listing every missing check", async () => {
    as(STAFF);
    const p = await problemOf(
      api.releaseRental(SEED.pickupBlocked, {}, "rel-1"),
    );
    expect(p.status).toBe(422);
    expect(p.missing).toEqual(["licence", "payment", "photos"]);
  });

  it("release succeeds when licence, payment and photos are in order", async () => {
    as(STAFF);
    const r = await api.releaseRental(
      SEED.pickupReady,
      { photos: ["rental_photo/a"] },
      "rel-2",
    );
    expect(r.status).toBe("ACTIVE");
  });

  it("return charges ceil(hours late) x class rate: 3 h late on a Family SUV = 900", async () => {
    as(STAFF);
    const r = await api.returnRental(
      SEED.overdue,
      { odometer: 23000, fuel: "1/2", photos: ["rental_photo/b"] },
      "ret-1",
    );
    expect(r.penalty).toBe(900);
    expect(r.status).toBe("COMPLETED");
    const inv = await api.invoice(r.invoice_id!);
    expect(inv.status).toBe("PENDING");
    expect(inv.lines?.at(-1)?.amount).toBe(900);
  });

  it("return needs an Idempotency-Key", async () => {
    as(STAFF);
    const res = await send({
      method: "POST",
      path: `/rentals/${SEED.overdue}/return`,
      body: { odometer: 23000, fuel: "F", photos: [] },
    });
    expect(res.status).toBe(400);
  });

  it("lists today's pickups, returns and overdue for the staff member's branch", async () => {
    as(STAFF);
    const t = await api.branchToday("br-mkt");
    expect(t.pickups.map((i) => i.reservation_id)).toEqual(
      expect.arrayContaining([SEED.pickupReady, SEED.pickupBlocked]),
    );
    expect(t.returns.map((i) => i.reservation_id)).toEqual([SEED.activeToday]);
    expect(t.overdue.map((i) => i.reservation_id)).toEqual([SEED.overdue]);
    expect((await problemOf(api.branchToday("br-qc"))).status).toBe(403);
  });
});

describe("rate card (A-41)", () => {
  it("returns server ladder totals for hours 1-6 and no BR8 amount yet", async () => {
    const card = await api.rates();
    const suv = card.classes.find((c) => c.vehicle_class === "FAMILY_SUV")!;
    expect(suv.daily_rate).toBe(2500);
    expect(suv.overdue_hourly_rate).toBe(300);
    expect(suv.overdue_ladder.map((r) => r.total)).toEqual([
      300, 600, 900, 1200, 1500, 1800,
    ]);
    expect(card.dropoff_fee).toBeNull();
  });
});
