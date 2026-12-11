import { beforeEach, describe, expect, it } from "vitest";
import { ApiProblem, SessionExpiredError, createApiClient } from "../client";
import { createSession } from "../session/session";
import type { TransportRequest } from "../transport";
import { getState } from "./state";
import {
  MOCK_PASSWORD,
  MOCK_RESET_TOKEN,
  MOCK_TOTP,
  SEED,
  createMockTransport,
  mockExpireAccessTokens,
  mockRequests,
  resetMockState,
} from "./index";

const NOW = Date.parse("2026-12-04T09:00:00+08:00");
const transport = createMockTransport();
let token: string | null = null;
const api = createApiClient({ transport, getAccessToken: () => token });
const as = (userId: string | null) => {
  token = userId ? `mock.${userId}` : null;
};
const send = (
  req: Partial<TransportRequest> & Pick<TransportRequest, "method" | "path">,
) =>
  transport({
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    ...req,
  });

async function problemOf(p: Promise<unknown>): Promise<ApiProblem["problem"]> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ApiProblem) return e.problem;
    throw e;
  }
  throw new Error("Expected the call to fail with a problem");
}
const statusOf = async (p: Promise<unknown>) => (await problemOf(p)).status;

const photos = (rentalId: string) =>
  (["FRONT", "REAR", "LEFT", "RIGHT"] as const).map((angle) => ({
    angle,
    key: `rentals/${rentalId}/${angle.toLowerCase()}.jpg`,
  }));

beforeEach(() => {
  resetMockState({ now: NOW });
  as(null);
});

describe("GET /branches/{id}/bookings (desk search)", () => {
  it("is for desk and fleet/owner roles only; branch_staff only at their own branch", async () => {
    for (const id of ["u-cust-1", "u-it-1"]) {
      as(id);
      expect(
        await statusOf(api.searchBranchBookings("MKT", { q: "ana" })),
      ).toBe(403);
    }
    as(null);
    expect(await statusOf(api.searchBranchBookings("MKT", { q: "ana" }))).toBe(
      401,
    );
    as("u-staff-1"); // MKT
    expect(await statusOf(api.searchBranchBookings("QC", { q: "ana" }))).toBe(
      403,
    );
    expect(
      (await api.searchBranchBookings("MKT", { q: "ana" })).items,
    ).toHaveLength(2);
    for (const id of ["u-fleet-1", "u-owner-1"]) {
      as(id);
      expect(
        (await api.searchBranchBookings("QC", { q: "ana" })).items,
      ).toHaveLength(0);
      expect((await api.searchBranchBookings("MKT", { q: "ana" })).total).toBe(
        2,
      );
    }
  });

  it("finds by plate (spaces and hyphens ignored), by name and by reference prefix", async () => {
    as("u-staff-1");
    const plate = await api.searchBranchBookings("MKT", { q: "yb 0002" });
    expect(plate.items.map((r) => r.id)).toEqual([SEED.pickupReady]);
    expect(plate.items[0]).toMatchObject({
      reference: "00000000",
      plate: "YB-0002",
      customer_name: "Ana Reyes",
    });
    const name = await api.searchBranchBookings("MKT", { q: "BEN" });
    expect(name.items.every((r) => r.customer_name === "Ben Cruz")).toBe(true);
    expect(name.total).toBe(2);
    const ref = await api.searchBranchBookings("MKT", {
      q: SEED.pickupBlocked,
    });
    expect(ref.items.map((r) => r.id)).toEqual([SEED.pickupBlocked]);
    // the first 8 hex characters match every seeded id; a shorter prefix matches none
    expect(
      (await api.searchBranchBookings("MKT", { q: "00000000" })).total,
    ).toBe(4);
    expect(
      (await api.searchBranchBookings("MKT", { q: "0000000" })).total,
    ).toBe(0);
  });

  it("covers a booking by pickup or return branch, newest start first, and pages", async () => {
    as("u-staff-1");
    const all = await api.searchBranchBookings("MKT", { q: "example" });
    expect(all.total).toBe(0); // emails are never searched
    const page = await api.searchBranchBookings("MKT", {
      q: "ana",
      limit: 1,
      offset: 1,
    });
    expect(page).toMatchObject({ total: 2, limit: 1, offset: 1 });
    expect(page.items).toHaveLength(1);
    const full = await api.searchBranchBookings("MKT", { q: "cruz" });
    const starts = full.items.map((r) => r.start_at);
    expect([...starts].sort().reverse()).toEqual(starts);
  });

  it("rows carry exactly the desk fields: no email, mobile, licence or address", async () => {
    as("u-staff-1");
    const { items } = await api.searchBranchBookings("MKT", { q: "ana" });
    expect(Object.keys(items[0]).sort()).toEqual(
      [
        "amount",
        "customer_name",
        "end_at",
        "id",
        "plate",
        "pickup_branch",
        "reference",
        "return_branch",
        "start_at",
        "status",
        "vehicle_class",
      ].sort(),
    );
    const text = JSON.stringify(items);
    expect(text).not.toMatch(/example\.test|555 0100|D01-23/);
  });

  it("answers 422 for a short, long or odd q and a bad limit, without echoing the text", async () => {
    as("u-staff-1");
    for (const q of ["ab", "x".repeat(65), "a<script>b", ""]) {
      const p = await problemOf(api.searchBranchBookings("MKT", { q }));
      expect(p.status).toBe(422);
      expect(p.errors?.[0]?.field).toBe("q");
      if (q.length > 2) expect(JSON.stringify(p)).not.toContain(q);
    }
    expect(
      await statusOf(api.searchBranchBookings("MKT", { q: "ana", limit: 51 })),
    ).toBe(422);
    expect(
      await statusOf(
        api.searchBranchBookings("MKT", { q: "ana", offset: 1001 }),
      ),
    ).toBe(422);
  });

  it("shows no customer name once the account is gone", async () => {
    const s = getState();
    s.users = s.users.filter((u) => u.user_id !== "u-cust-2");
    as("u-staff-1");
    const r = await api.searchBranchBookings("MKT", { q: "yb-0005" });
    expect(r.items[0].customer_name).toBeNull();
  });

  it("keeps neither the search text nor a password in the mock's request log", async () => {
    as("u-staff-1");
    await api.searchBranchBookings("MKT", { q: "needle-text-1" });
    as("u-cust-1");
    await api
      .requestAccountDeletion({ password: "needle-pass-1", confirm: "DELETE" })
      .catch(() => undefined);
    const log = JSON.stringify(mockRequests());
    expect(log).not.toContain("needle-text-1");
    expect(log).not.toContain("needle-pass-1");
    expect(log).toContain("/branches/MKT/bookings");
  });
});

describe("GET /damage-reports", () => {
  async function returnWithDamage() {
    as("u-staff-1");
    await api.returnRental(
      SEED.rentalOverdue,
      {
        odometer_km: 22500,
        fuel: "HALF",
        return_branch: "MKT",
        photos: photos(SEED.rentalOverdue),
        damage: {
          severity: "SEVERE",
          notes: "Cracked windscreen",
          photos: [
            { angle: "FRONT", key: `rentals/${SEED.rentalOverdue}/d1.jpg` },
          ],
        },
      },
      "dmg-key",
    );
  }

  it("is fleet_admin only", async () => {
    for (const id of ["u-cust-1", "u-staff-1", "u-owner-1", "u-it-1"]) {
      as(id);
      expect([id, await statusOf(api.listDamageReports())]).toEqual([id, 403]);
    }
    as(null);
    expect(await statusOf(api.listDamageReports())).toBe(401);
  });

  it("is empty at the start and lists a returned car's damage with notes and photo count", async () => {
    as("u-fleet-1");
    expect(await api.listDamageReports()).toEqual({
      items: [],
      total: 0,
      limit: 50,
      offset: 0,
    });
    await returnWithDamage();
    as("u-fleet-1");
    const page = await api.listDamageReports();
    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({
      rental_id: SEED.rentalOverdue,
      plate: "YB-0008",
      severity: "SEVERE",
      notes: "Cracked windscreen",
      return_branch: "MKT",
      photo_count: 1,
    });
    expect(Object.keys(page.items[0])).not.toContain("customer_id");
  });

  it("filters by severity and branch, and ignores unknown parameters", async () => {
    await returnWithDamage();
    as("u-fleet-1");
    expect((await api.listDamageReports({ severity: "MINOR" })).total).toBe(0);
    expect((await api.listDamageReports({ severity: "SEVERE" })).total).toBe(1);
    expect((await api.listDamageReports({ branch: "QC" })).total).toBe(0);
    expect((await api.listDamageReports({ branch: "MKT" })).total).toBe(1);
    const res = await send({
      method: "GET",
      path: "/damage-reports",
      query: { status: "OPEN" },
    });
    expect(res.status).toBe(200);
    expect(await statusOf(api.listDamageReports({ limit: 101 }))).toBe(422);
  });
});

describe("PUT /rates", () => {
  const body = (
    daily = 1600,
    effective_from = "2026-12-20",
    branch: "QC" | "MKT" = "QC",
  ) => ({
    effective_from,
    rates: [
      {
        branch,
        vehicle_class: "ECONOMY_SEDAN" as const,
        daily_rate: daily,
        overdue_hourly_rate: 150,
      },
    ],
  });

  it("is owner_admin only", async () => {
    for (const id of ["u-cust-1", "u-staff-1", "u-fleet-1", "u-it-1"]) {
      as(id);
      expect([id, await statusOf(api.putRates(body()))]).toEqual([id, 403]);
    }
    expect(getState().rateSchedule).toEqual([]);
  });

  it("schedules a row with the rate it replaces as `previous`", async () => {
    as("u-owner-1");
    const r = await api.putRates(body());
    expect(r).toEqual({
      effective_from: "2026-12-20",
      currency: "PHP",
      scheduled: [
        {
          branch: "QC",
          vehicle_class: "ECONOMY_SEDAN",
          daily_rate: 1600,
          overdue_hourly_rate: 150,
          previous: {
            effective_from: "2026-12-01",
            daily_rate: 1500,
            overdue_hourly_rate: 150,
          },
        },
      ],
      unchanged: [],
    });
    // a later row names the earlier scheduled one as previous
    const later = await api.putRates(body(1700, "2027-01-01"));
    expect(later.scheduled?.[0].previous).toEqual({
      effective_from: "2026-12-20",
      daily_rate: 1600,
      overdue_hourly_rate: 150,
    });
  });

  it("answers the same values again with `unchanged` and saves nothing new", async () => {
    as("u-owner-1");
    await api.putRates(body());
    const again = await api.putRates(body());
    expect(again.scheduled).toEqual([]);
    expect(again.unchanged).toHaveLength(1);
    expect(getState().rateSchedule).toHaveLength(1);
  });

  it("answers 409 for a different value on the same branch, class and date, and saves none of the request", async () => {
    as("u-owner-1");
    await api.putRates(body());
    const p = await problemOf(
      api.putRates({
        effective_from: "2026-12-20",
        rates: [
          ...body(1700).rates, // conflicts
          { ...body().rates[0], branch: "MKT" }, // would be new
        ],
      }),
    );
    expect(p.status).toBe(409);
    expect(getState().rateSchedule).toHaveLength(1);
    expect(getState().rateSchedule[0].daily_rate).toBe(1600);
  });

  it("answers 422 when effective_from is today, in the past or not a date", async () => {
    as("u-owner-1");
    for (const d of ["2026-12-04", "2026-12-03", "2020-01-01", "not-a-date"])
      expect([d, await statusOf(api.putRates(body(1600, d)))]).toEqual([
        d,
        422,
      ]);
    // tomorrow (Manila) is the earliest allowed day
    await expect(api.putRates(body(1600, "2026-12-05"))).resolves.toBeDefined();
  });

  it("answers 422 for a repeated pair, bad money, an empty list or an unknown field", async () => {
    as("u-owner-1");
    const one = body().rates[0];
    expect(
      await statusOf(
        api.putRates({ effective_from: "2026-12-20", rates: [one, one] }),
      ),
    ).toBe(422);
    expect(await statusOf(api.putRates(body(0)))).toBe(422);
    expect(await statusOf(api.putRates(body(100000.5)))).toBe(422);
    expect(await statusOf(api.putRates(body(1600.123)))).toBe(422);
    expect(
      await statusOf(api.putRates({ effective_from: "2026-12-20", rates: [] })),
    ).toBe(422);
    const res = await send({
      method: "PUT",
      path: "/rates",
      body: { ...body(), extra: 1 },
    });
    expect(res.status).toBe(422);
  });

  it("leaves the drop-off fee matrix alone (null stays null)", async () => {
    as("u-owner-1");
    await api.putRates(body());
    const card = await api.rates();
    expect(card.dropoff_fees.every((f) => f.fee === null)).toBe(true);
  });
});

describe("POST /me/data-export", () => {
  it("is for customers only", async () => {
    for (const id of ["u-staff-1", "u-fleet-1", "u-owner-1", "u-it-1"]) {
      as(id);
      expect([id, await statusOf(api.exportMyData())]).toEqual([id, 403]);
    }
    as(null);
    expect(await statusOf(api.exportMyData())).toBe(401);
  });

  it("returns the customer's own data only, with no secrets, and no-store headers", async () => {
    as("u-cust-1");
    const res = await send({ method: "POST", path: "/me/data-export" });
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers["content-disposition"]).toBe(
      'attachment; filename="yb-data-export-20261204.json"',
    );
    const data = await api.exportMyData();
    expect(data.account).toMatchObject({
      id: "u-cust-1",
      email: "ana.reyes@example.test",
      role: "customer",
    });
    expect(data.profile.full_name).toBe("Ana Reyes");
    expect(data.licences[0].number_last4).toBe("0001"); // masked: never the full number
    expect(data.reservations.map((r) => r.id).sort()).toEqual(
      [SEED.pickupReady, SEED.activeToday].sort(),
    );
    expect(data.invoices.length).toBe(2);
    const text = JSON.stringify(data);
    expect(text).not.toContain(MOCK_PASSWORD);
    expect(text).not.toContain("D01-23-000001");
    expect(text).not.toContain("ben.cruz");
    expect(text).not.toContain(SEED.pickupBlocked);
  });

  it("allows 3 exports, then 429", async () => {
    as("u-cust-1");
    for (let i = 0; i < 3; i++) await api.exportMyData();
    expect(await statusOf(api.exportMyData())).toBe(429);
  });
});

describe("POST /me/deletion-request", () => {
  const del = (password: string, confirm: "DELETE" = "DELETE") =>
    api.requestAccountDeletion({ password, confirm });

  /** A customer with nothing open. */
  async function freshCustomer() {
    as(null);
    const { user_id } = await send({
      method: "POST",
      path: "/auth/signup",
      body: {
        email: "gone@example.test",
        password: "a-long-mock-password",
        name: "Gone Soon",
        mobile: "+63 917 555 0123",
        consent: true,
      },
    }).then((r) => r.body as { user_id: string });
    as(user_id);
    return user_id;
  }

  it("is for customers only", async () => {
    for (const id of ["u-staff-1", "u-fleet-1", "u-owner-1", "u-it-1"]) {
      as(id);
      expect([id, await statusOf(del(MOCK_PASSWORD))]).toEqual([id, 403]);
    }
    as(null);
    expect(await statusOf(del(MOCK_PASSWORD))).toBe(401);
  });

  it("answers 403 PASSWORD_CONFIRM_FAILED for a wrong password and changes nothing", async () => {
    await freshCustomer();
    const p = await problemOf(del("wrong-password"));
    expect(p).toMatchObject({ status: 403, code: "PASSWORD_CONFIRM_FAILED" });
    expect(await api.me()).toMatchObject({ email: "gone@example.test" });
  });

  it("checks the password before it reveals what is open", async () => {
    as("u-cust-2"); // has open reservations, an unpaid invoice and a rental out
    const wrong = await problemOf(del("wrong-password"));
    expect(wrong.status).toBe(403);
    expect(wrong).not.toHaveProperty("reasons");
  });

  it("answers 429 after 5 wrong passwords, even for the right one", async () => {
    await freshCustomer();
    for (let i = 0; i < 5; i++)
      expect(await statusOf(del("nope-nope"))).toBe(403);
    expect(await statusOf(del("a-long-mock-password"))).toBe(429);
    expect(await api.me()).toMatchObject({ email: "gone@example.test" });
  });

  it("answers 409 with reasons while a reservation, unpaid invoice or open rental exists, and deletes nothing", async () => {
    as("u-cust-2");
    const p = await problemOf(del(MOCK_PASSWORD));
    expect(p.status).toBe(409);
    expect((p as unknown as { reasons?: string[] }).reasons).toEqual([
      "UPCOMING_RESERVATION",
      "UNPAID_INVOICE_OR_REFUND",
      "OPEN_RENTAL",
    ]);
    expect(getState().users.some((u) => u.user_id === "u-cust-2")).toBe(true);
    expect(await api.me()).toMatchObject({ email: "ben.cruz@example.test" });
  });

  it("answers 422 without the exact confirm word, or with an extra field", async () => {
    await freshCustomer();
    const bad = (body: unknown) =>
      send({ method: "POST", path: "/me/deletion-request", body });
    expect((await bad({ password: "a-long-mock-password" })).status).toBe(422);
    expect(
      (await bad({ password: "a-long-mock-password", confirm: "delete" }))
        .status,
    ).toBe(422);
    expect(
      (
        await bad({
          password: "a-long-mock-password",
          confirm: "DELETE",
          extra: 1,
        })
      ).status,
    ).toBe(422);
  });

  it("deletes the account at once: 202, the old token and the sign-in stop working", async () => {
    const id = await freshCustomer();
    const r = await del("a-long-mock-password");
    expect(r.status).toBe("ACCEPTED");
    expect(r.kept.length).toBeGreaterThan(0);
    expect(getState().users.some((u) => u.user_id === id)).toBe(false);
    expect(await statusOf(api.me())).toBe(401);
    as(null);
    const login = await send({
      method: "POST",
      path: "/auth/login",
      body: { email: "gone@example.test", password: "a-long-mock-password" },
    });
    expect(login.status).toBe(401);
  });
});

describe("token version (D-64): every role", () => {
  const ROLE_USERS = [
    "u-cust-1",
    "u-staff-1",
    "u-fleet-1",
    "u-owner-1",
    "u-it-1",
  ];

  it.each(ROLE_USERS)(
    "%s: an old access token answers 401 after expiry",
    async (id) => {
      const old = `mock.${id}.1`;
      const me = (t: string) =>
        send({
          method: "GET",
          path: "/me",
          headers: { Authorization: `Bearer ${t}` },
        });
      expect((await me(old)).status).toBe(200);
      mockExpireAccessTokens();
      expect((await me(old)).status).toBe(401);
      expect((await me(`mock.${id}.2`)).status).toBe(200);
      expect((await me(`mock.${id}`)).status).toBe(200); // hand-made token: no generation
    },
  );

  const meWith = (t: string) =>
    transport({
      method: "GET",
      path: "/me",
      headers: { Authorization: `Bearer ${t}` },
    });

  it("a role change, a disable and a staff reset end only that user's old tokens", async () => {
    getState().users.push({
      ...getState().users.find((u) => u.user_id === "u-staff-1")!,
      user_id: "u-staff-9",
      email: "nine@example.test",
    });
    as("u-it-1");
    expect((await meWith("mock.u-staff-1.1")).status).toBe(200);
    await api.updateStaffUser("u-staff-1", { role: "fleet_admin" });
    expect((await meWith("mock.u-staff-1.1")).status).toBe(401);
    expect((await meWith("mock.u-staff-9.1")).status).toBe(200); // other staff untouched
    expect((await meWith("mock.u-cust-1.1")).status).toBe(200);
    expect((await meWith("mock.u-staff-1.2")).status).toBe(200); // a token issued after the change

    await api.resetStaffPassword("u-staff-9");
    expect((await meWith("mock.u-staff-9.1")).status).toBe(401);
    await api.updateStaffUser("u-fleet-1", { disabled: true });
    expect((await meWith("mock.u-fleet-1.1")).status).toBe(401);
  });

  it("a customer password reset ends the old access token; the new sign-in works", async () => {
    expect((await meWith("mock.u-cust-1.1")).status).toBe(200);
    as(null);
    await api.requestPasswordReset({ email: "ana.reyes@example.test" });
    await api.confirmPasswordReset({
      token: MOCK_RESET_TOKEN,
      new_password: "another-mock-password",
    });
    expect((await meWith("mock.u-cust-1.1")).status).toBe(401);
    const login = await api.login({
      email: "ana.reyes@example.test",
      password: "another-mock-password",
    });
    expect("access_token" in login && login.access_token).toBe(
      "mock.u-cust-1.2",
    );
    expect((await meWith("mock.u-cust-1.2")).status).toBe(200);
  });
});

describe("session end after a token-version 401 (real session + client)", () => {
  function page() {
    const session = createSession(() => client);
    const client = createApiClient({
      transport: createMockTransport(),
      getAccessToken: session.getAccessToken,
      refreshAccessToken: session.refreshAccessToken,
      onSessionExpired: session.onSessionExpired,
    });
    return { client, session };
  }

  it("control: a plain expiry refreshes, the call goes through and the session stays", async () => {
    const { client, session } = page();
    await session.signIn({
      email: "carla.santos@example.test",
      password: MOCK_PASSWORD,
      totp: MOCK_TOTP,
    });
    mockExpireAccessTokens();
    const r = await client.searchBranchBookings("MKT", { q: "ana" });
    expect(r.total).toBe(2);
    expect(session.getSnapshot().status).toBe("authenticated");
  });

  it("a role change ends the old token and the refresh cookie: SessionExpiredError, anonymous", async () => {
    const { client, session } = page();
    await session.signIn({
      email: "carla.santos@example.test",
      password: MOCK_PASSWORD,
      totp: MOCK_TOTP,
    });
    expect(session.getSnapshot().status).toBe("authenticated");
    // IT admin (a separate hand-made token) changes Carla's role.
    const admin = await transport({
      method: "PATCH",
      path: "/admin/users/u-staff-1",
      headers: { Authorization: "Bearer mock.u-it-1" },
      body: { role: "fleet_admin" },
    });
    expect(admin.status).toBe(200);
    await expect(
      client.searchBranchBookings("MKT", { q: "ana" }),
    ).rejects.toBeInstanceOf(SessionExpiredError);
    expect(session.getAccessToken()).toBeNull();
    expect(session.getSnapshot()).toEqual({ status: "anonymous", user: null });
  });
});
