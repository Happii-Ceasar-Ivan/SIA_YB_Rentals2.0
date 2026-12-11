import { expect, request, test } from "@playwright/test";
import { randomUUID } from "node:crypto";

const API = process.env.F3_API_ORIGIN ?? "http://127.0.0.1:8080";
const PASSWORD = "e2e-only-8-char-pass";
const startDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
const START = startDate.toISOString();
const END = new Date(
  startDate.getTime() + 2 * 24 * 60 * 60 * 1000,
).toISOString();

test("customer A cannot open customer B's booking URL", async ({ page }) => {
  test.skip(
    !process.env.F3_API_ORIGIN,
    "Needs the real stack: set F3_API_ORIGIN to run it.",
  );
  const api = await request.newContext({ baseURL: API });
  let bookingId: string | undefined;
  let customerBToken: string | undefined;

  try {
    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const emailA = `f3-a-${suffix}@example.com`;
    const emailB = `f3-b-${suffix}@example.com`;

    for (const email of [emailA, emailB]) {
      const signup = await api.post("/api/v1/auth/signup", {
        data: {
          email,
          password: PASSWORD,
          name: "F3 E2E Customer",
          mobile: "09171234567",
          consent: true,
        },
      });
      expect(signup.status()).toBe(201);
    }

    const loginB = await api.post("/api/v1/auth/login", {
      data: { email: emailB, password: PASSWORD },
    });
    expect(loginB.status()).toBe(200);
    customerBToken = (await loginB.json()).access_token as string;

    const available = await api.get("/api/v1/vehicles/availability", {
      params: { branch: "QC", start: START, end: END },
    });
    expect(available.status()).toBe(200);
    const vehicleId = (await available.json()).vehicles?.[0]?.id as
      number | undefined;
    expect(vehicleId).toBeDefined();

    const reservation = await api.post("/api/v1/reservations", {
      headers: {
        Authorization: `Bearer ${customerBToken}`,
        "Idempotency-Key": `f3-${randomUUID()}`,
      },
      data: { vehicle_id: vehicleId, start: START, end: END },
    });
    expect(reservation.status()).toBe(201);
    bookingId = (await reservation.json()).reservation_id as string;

    await page.goto(
      `/login?next=${encodeURIComponent(`/account/bookings/${bookingId}`)}`,
    );
    await page.getByLabel("Email").fill(emailA);
    await page.getByLabel("Password").fill(PASSWORD);
    const denied = page.waitForResponse(
      (response) =>
        response.url().includes(`/reservations/${bookingId}`) &&
        response.status() === 404,
    );
    const customerALogin = page.waitForResponse((response) =>
      response.url().includes("/api/v1/auth/login"),
    );
    await page.getByRole("button", { name: "Sign in" }).click();
    expect(
      (await customerALogin).status(),
      "customer A login through the UI",
    ).toBe(200);

    await expect(page).toHaveURL(new RegExp(`/account/bookings/${bookingId}$`));
    await expect(page.getByRole("link", { name: "Account" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Log in" })).toHaveCount(0);
    await denied;
    await expect(
      page.getByRole("heading", { level: 2, name: "Booking not found" }),
    ).toBeVisible();
  } finally {
    if (bookingId && customerBToken) {
      await api.post(`/api/v1/reservations/${bookingId}/cancel`, {
        headers: { Authorization: `Bearer ${customerBToken}` },
      });
    }
    await api.dispose();
  }
});

test("branch staff of one branch get 403 searching another branch", async () => {
  test.skip(
    !process.env.F3_API_ORIGIN,
    "Needs the real stack: set F3_API_ORIGIN to run it.",
  );
  test.skip(
    !process.env.F4_STAFF_MKT_EMAIL || !process.env.F4_STAFF_MKT_PASSWORD,
    "Needs a seeded MKT branch_staff account: set F4_STAFF_MKT_EMAIL and F4_STAFF_MKT_PASSWORD.",
  );
  const api = await request.newContext({ baseURL: API });
  try {
    const login = await api.post("/api/v1/auth/login", {
      data: {
        email: process.env.F4_STAFF_MKT_EMAIL,
        password: process.env.F4_STAFF_MKT_PASSWORD,
        ...(process.env.F4_STAFF_MKT_TOTP
          ? { totp: process.env.F4_STAFF_MKT_TOTP }
          : {}),
      },
    });
    expect(login.status()).toBe(200);
    const headers = {
      Authorization: `Bearer ${(await login.json()).access_token as string}`,
    };
    const other = await api.get("/api/v1/branches/QC/bookings", {
      headers,
      params: { q: "abc" },
    });
    expect(other.status()).toBe(403);
    const own = await api.get("/api/v1/branches/MKT/bookings", {
      headers,
      params: { q: "abc" },
    });
    expect(own.status()).toBe(200);
  } finally {
    await api.dispose();
  }
});
