import {
  expect,
  test,
  type BrowserContext,
  type Page,
  type Response,
} from "@playwright/test";
import {
  alerts,
  createStaff,
  MAILPIT,
  PNG,
  randomPassword,
  staffLogin,
  type Staff,
} from "./real-helpers";
import { pickDate } from "./pick-datetime";

// Use cases against the REAL stack (gateway, MinIO, mock payment gateway, mailpit) and a
// PRODUCTION build. No mocks, no SQL. Passwords, tokens and TOTP secrets stay in memory.
// Two describes: the chain UC-01..UC-04 (each step needs the one before, so serial) and
// the independent checks (UC-05, roles smoke) so a failure in one does not hide the other.

test.skip(
  !process.env.F3_API_ORIGIN,
  "Needs the real stack: set F3_API_ORIGIN to run it.",
);

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const startDay = new Date(Date.now() + 30 * 86_400_000);
const endDay = new Date(startDay.getTime() + 2 * 86_400_000);
const START = `${iso(startDay)}T09:00`;
const END = `${iso(endDay)}T09:00`;
const PAY = /\/book\/pay\/[0-9a-f-]{36}$/;
const CSP_RE = /Content Security Policy|Refused to (connect|load|execute)/i;
const stamp = Date.now();

interface Chain {
  staff?: Staff;
  custCtx?: BrowserContext;
  staffCtx?: BrowserContext;
  cust?: Page;
  desk?: Page;
  email: string;
  name: string;
  password: string;
  quotes: { amount: number }[];
  reservation: { id?: string; status?: string };
  console: { type: string; text: string }[];
  licenceId?: string;
  rentalId?: string;
  odometer?: number;
}
const S: Chain = {
  email: `f6e2e.cust.${stamp}@example.com`,
  name: `F6e2e Cust${stamp}`,
  password: randomPassword(),
  quotes: [],
  reservation: {},
  console: [],
};

const fourPhotos = async (page: Page) => {
  for (const label of [
    "Front photo",
    "Rear photo",
    "Left photo",
    "Right photo",
  ])
    await page.getByLabel(label).setInputFiles(PNG);
};

test.describe("UC-01..UC-04 chain", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    S.staff = await createStaff("branch_staff", "QC");
    S.custCtx = await browser.newContext({ baseURL: "http://localhost:3200" });
    S.staffCtx = await browser.newContext({ baseURL: "http://localhost:3200" });
    // The mock gateway answers "Pay (test)" with a 303 to its SITE_ORIGIN
    // (http://localhost:3000 on this stack); the site under test is on 3200. Let the real
    // gateway answer, then send the browser on to the same return URL on 3200. A 303 to
    // 3200 would break the gateway's form-action CSP, so this is a tiny page that navigates.
    await S.custCtx.route(/:8003\/checkout\/[^/]+\/pay/, async (route) => {
      const real = await route.fetch({ maxRedirects: 0 });
      const where = real.headers()["location"];
      if (real.status() !== 303 || !where)
        return route.fulfill({ response: real });
      return route.fulfill({
        status: 200,
        contentType: "text/html",
        body: `<script>location.replace(${JSON.stringify(
          where.replace("http://localhost:3000", "http://localhost:3200"),
        )})</script>`,
      });
    });
    S.cust = await S.custCtx.newPage();
    S.desk = await S.staffCtx.newPage();
    S.cust.on("console", (m) =>
      S.console.push({ type: m.type(), text: m.text() }),
    );
    S.cust.on("requestfailed", (r) =>
      console.log(
        `requestfailed ${r.method()} ${r.url().split("?")[0]} ${r.failure()?.errorText}`,
      ),
    );
    S.cust.on("pageerror", (e) =>
      S.console.push({ type: "pageerror", text: e.message }),
    );
    S.cust.on("response", (r) => {
      const u = r.url();
      if (r.request().method() === "POST" && u.endsWith("/api/v1/quotes"))
        void r
          .json()
          .then((j) => S.quotes.push(j))
          .catch(() => undefined);
      if (
        r.request().method() === "GET" &&
        S.reservation.id &&
        u.endsWith(`/api/v1/reservations/${S.reservation.id}`)
      )
        void r
          .json()
          .then((j) => (S.reservation.status = j.status))
          .catch(() => undefined);
    });
  });

  test.afterAll(async () => {
    await S.custCtx?.close();
    await S.staffCtx?.close();
  });

  test("UC-01a search QC, pick a vehicle, the server quote shows", async () => {
    const page = S.cust!;
    await page.goto(`/search?branch=QC&start=${START}&end=${END}`);
    await page
      .getByRole("link", { name: /^Reserve YB-/ })
      .first()
      .click();
    await expect(page).toHaveURL(/\/cars\/\d+/);
    await expect(page.getByText(/^Rental, 2 days$/)).toBeVisible();
    await expect.poll(() => S.quotes.length).toBeGreaterThan(0);
  });

  test("UC-01b sign up through the UI; yb_csrf cookie works", async () => {
    const page = S.cust!;
    await page.getByRole("link", { name: "create an account" }).click();
    await page.getByLabel("Full name").fill(S.name);
    await page.getByLabel("Email").fill(S.email);
    await page.getByLabel("Mobile number").fill("09171234567");
    await page.getByLabel("Password").fill(S.password);
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/book\/review\?/, { timeout: 30_000 });
    await expect(page.getByText(/^Rental, 2 days$/)).toBeVisible();
    const names = (await S.custCtx!.cookies()).map((c) => c.name);
    expect(names, "cookie names").toContain("yb_csrf");
    // State-changing call that needs the CSRF header: POST /auth/refresh.
    const status = await page.evaluate(async () => {
      const csrf =
        document.cookie
          .split(";")
          .map((p) => p.trim())
          .find((p) => p.startsWith("yb_csrf="))
          ?.slice(8) ?? "";
      const res = await fetch("/api/v1/auth/refresh", {
        method: "POST",
        credentials: "include",
        headers: { "X-CSRF-Token": decodeURIComponent(csrf) },
      });
      return res.status;
    });
    expect(status, "POST /auth/refresh with the yb_csrf header").toBe(200);
  });

  test("UC-01c upload a licence PNG (presign, then POST to MinIO)", async () => {
    const page = S.cust!;
    await page.getByRole("link", { name: "Upload licence" }).click();
    await page.getByRole("button", { name: "Upload now" }).click();
    await page.getByLabel(/Photo of the licence/).setInputFiles(PNG);
    await page
      .getByLabel("Licence number")
      .fill(`D01-23-${String(stamp).slice(-6)}`);
    const expiry = new Date(Date.now() + 4 * 365 * 86_400_000);
    await pickDate(page, "Expiry date", iso(expiry));
    const minio = page.waitForResponse(
      (r) =>
        r.url().startsWith("http://localhost:9000/") &&
        r.request().method() === "POST",
    );
    const submit = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/v1/licences") && r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Upload licence" }).click();
    expect((await minio).status(), "POST to MinIO").toBeLessThan(300);
    const created = await submit;
    expect(created.status(), "POST /licences").toBe(201);
    S.licenceId = (await created.json()).id;
    await expect(page.getByText("Pending")).toBeVisible();
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(page).toHaveURL(/\/book\/review\?/);
  });

  test("UC-01d review shows the server price, Reserve holds the car", async () => {
    const page = S.cust!;
    await expect(page.getByText(/^Rental, 2 days$/)).toBeVisible();
    await expect.poll(() => S.quotes.length).toBeGreaterThan(0);
    const amount = S.quotes[S.quotes.length - 1].amount;
    const shown = amount.toLocaleString("en-PH", { maximumFractionDigits: 0 });
    await expect(
      page.getByRole("img", { name: shown, exact: true }).first(),
      `price shown equals the server quote (${shown})`,
    ).toBeVisible();
    const res = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/v1/reservations") &&
        r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Reserve", exact: true }).click();
    expect((await res).status(), "POST /reservations").toBe(201);
    await expect(page).toHaveURL(PAY);
    S.reservation.id = page.url().split("/").pop();
  });

  test("UC-01e pay at the mock gateway, back to the site, booking CONFIRMED", async () => {
    const page = S.cust!;
    await page.getByRole("button", { name: /^Pay PHP/ }).click();
    await expect(page).toHaveURL(
      /^http:\/\/(localhost|127\.0\.0\.1):8003\/checkout\//,
      {
        timeout: 30_000,
      },
    );
    await page.getByRole("button", { name: "Pay (test)" }).click();
    await expect(page).toHaveURL(/localhost:3200\/booking\/payment-return\?/, {
      timeout: 30_000,
    });
    await expect(
      page.getByRole("heading", { level: 1, name: "Booked" }),
    ).toBeVisible({ timeout: 90_000 });
    await page.getByRole("link", { name: "See your booking" }).click();
    await expect(page).toHaveURL(`/book/done/${S.reservation.id}`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Booked" }),
    ).toBeVisible();
    await expect
      .poll(() => S.reservation.status, { timeout: 15_000 })
      .toBe("CONFIRMED");
  });

  test("UC-01f mailpit holds a confirmation email for the customer", async () => {
    let subjects: string[] = [];
    await expect
      .poll(
        async () => {
          const r = await fetch(
            `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${S.email}"`)}`,
          );
          const j = (await r.json()) as {
            messages?: { Subject: string; To: { Address: string }[] }[];
          };
          const mine = (j.messages ?? []).filter((m) =>
            m.To.some((t) => t.Address.toLowerCase() === S.email.toLowerCase()),
          );
          subjects = mine.map((m) => m.Subject);
          return subjects.some((s) =>
            /confirm|booked|reservation|booking/i.test(s),
          );
        },
        { timeout: 60_000, intervals: [1000, 2000, 3000] },
      )
      .toBe(true);
    test.info().annotations.push({
      type: "mailpit-subjects",
      description: subjects.join(" | "),
    });
  });

  test("UC-01g no CSP violation during UC-01 (upload connect-src)", async () => {
    const csp = S.console.filter((m) => CSP_RE.test(m.text));
    const other = S.console.filter(
      (m) =>
        (m.type === "error" || m.type === "pageerror") && !CSP_RE.test(m.text),
    );
    test.info().annotations.push({
      type: "console-errors-other",
      description:
        other.map((m) => m.text.slice(0, 160)).join(" || ") || "none",
    });
    expect(csp.map((m) => m.text.slice(0, 200))).toEqual([]);
  });

  test("UC-02a branch staff (QC) signs in with TOTP and verifies the licence", async () => {
    const page = S.desk!;
    await staffLogin(page, S.staff!, "/desk");
    await expect(
      page.getByRole("heading", { level: 1, name: /^Today at QC$/ }),
    ).toBeVisible({ timeout: 30_000 });
    await page.getByRole("link", { name: "Licence queue" }).click();
    await expect(page).toHaveURL(/\/desk\/licences$/);
    const row = () => page.getByRole("row").filter({ hasText: S.name });
    await expect(
      page.getByRole("heading", { level: 1, name: "Licence queue" }),
    ).toBeVisible();
    for (let i = 0; i < 40; i++) {
      if ((await row().count()) > 0) break;
      const more = page.getByRole("button", { name: "Load more licences" });
      if (!(await more.isVisible().catch(() => false))) {
        await page.waitForTimeout(1500);
        if ((await row().count()) > 0) break;
        if (!(await more.isVisible().catch(() => false))) break;
      }
      await Promise.all([
        page.waitForResponse((r) => r.url().includes("/api/v1/licences")),
        more.click(),
      ]);
    }
    await expect(
      row(),
      "the customer's licence is in the QC queue",
    ).toHaveCount(1);
    await row().getByRole("button", { name: "Review licence" }).click();
    const verify = page.waitForResponse(
      (r) =>
        /\/licences\/[^/]+\/verify$/.test(r.url()) &&
        r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Verify licence" }).click();
    expect((await verify).status(), "POST /licences/{id}/verify").toBe(200);
  });

  test("UC-02b find the booking by reference prefix and release with 4 photos", async () => {
    const page = S.desk!;
    await page.goto("/desk/find");
    const input = page.getByLabel("Reference, plate or name");
    const prefix = S.reservation.id!.slice(0, 8);
    // The rental row appears a moment after payment; search and open until it does.
    await expect(async () => {
      await page.goto("/desk/find");
      await input.fill(prefix);
      await input.press("Enter");
      await expect(page.getByRole("table")).toBeVisible({ timeout: 8_000 });
      await page.getByRole("button", { name: /^Open booking / }).click();
      await expect(page).toHaveURL(/\/desk\/release\//, { timeout: 8_000 });
    }).toPass({ timeout: 90_000, intervals: [2000, 3000, 5000] });
    S.rentalId = page.url().split("/").pop();
    await expect(
      page.getByRole("heading", { level: 1, name: "Release vehicle" }),
    ).toBeVisible();
    const odo = page.getByLabel("Odometer (km)");
    await expect
      .poll(async () => (await odo.inputValue()) !== "", { timeout: 15_000 })
      .toBe(true)
      .catch(async () => odo.fill("1000"));
    S.odometer = Number(await odo.inputValue());
    await page.getByLabel("Fuel level").selectOption("FULL");
    await fourPhotos(page);
    const rel = page.waitForResponse(
      (r) =>
        /\/rentals\/[^/]+\/release$/.test(r.url()) &&
        r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Release vehicle" }).click();
    const res = await rel;
    expect(
      res.status(),
      `POST release: ${await res.text().catch(() => "")}`,
    ).toBe(200);
    await expect(
      page.getByRole("heading", { level: 1, name: "Vehicle released" }),
    ).toBeVisible();
    await expect(page.getByText("Photos saved")).toBeVisible();
  });

  test("UC-02c a repeat release shows the plain 409 message", async () => {
    const page = S.desk!;
    await page.goto(`/desk/release/${S.rentalId}`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Release vehicle" }),
    ).toBeVisible();
    await expect(page.getByLabel("Odometer (km)")).not.toHaveValue("", {
      timeout: 15_000,
    });
    await fourPhotos(page);
    const rel = page.waitForResponse(
      (r) =>
        /\/rentals\/[^/]+\/release$/.test(r.url()) &&
        r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Release vehicle" }).click();
    expect((await rel).status(), "repeat POST release").toBe(409);
    await expect(alerts(page)).toContainText(
      "This rental is not ready to release. Refresh the desk board.",
    );
  });

  test("UC-03 return with 4 photos and one MINOR damage report", async () => {
    const page = S.desk!;
    await page.goto(`/desk/return/${S.rentalId}`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Record a return" }),
    ).toBeVisible();
    await page
      .getByLabel("Odometer (km)")
      .fill(String((S.odometer ?? 1000) + 50));
    await page.getByLabel("Fuel level").selectOption("HALF");
    await fourPhotos(page);
    await page.getByRole("checkbox", { name: "Record damage" }).check();
    await page.getByLabel("Severity").selectOption("MINOR");
    await page
      .getByLabel("What happened?")
      .fill("Small scratch on the rear bumper (e2e)");
    const ret = page.waitForResponse(
      (r) =>
        /\/rentals\/[^/]+\/return$/.test(r.url()) &&
        r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Record return" }).click();
    const res = await ret;
    const text = await res.text();
    expect(res.status(), `POST return: ${text.slice(0, 300)}`).toBe(200);
    const body = JSON.parse(text);
    await expect(
      page.getByRole("heading", { level: 1, name: "Return recorded" }),
    ).toBeVisible();
    test.info().annotations.push({
      type: "return-result",
      description: `status=${body.status} hours_late=${body.hours_late} dropoff_pending=${body.dropoff_pending} return_invoice=${body.return_invoice ? "present" : "null"} damage_report=${body.damage_report_id ? "yes" : "no"}`,
    });
    if (body.return_invoice) {
      await expect(
        page.getByRole("heading", { name: "Return invoice" }),
      ).toBeVisible();
    } else {
      await expect(
        page.getByText("No return invoice was created."),
      ).toBeVisible();
    }
    expect(body.damage_report_id, "damage report id returned").toBeTruthy();
  });

  test("UC-04 overdue on the QC board", async () => {
    const page = S.desk!;
    await page.goto("/desk");
    await expect(
      page.getByRole("heading", { level: 1, name: /^Today at QC$/ }),
    ).toBeVisible();
    const count = page
      .locator(".desk-board-counts p")
      .filter({ hasText: "Overdue" })
      .locator("strong");
    await expect(count).toHaveText(/^\d+$/, { timeout: 15_000 });
    const overdue = Number(await count.textContent());
    test.skip(
      overdue === 0,
      "needs the hourly scheduler and elapsed time; not drivable from the frontend",
    );
    await expect(
      page.getByRole("region", { name: "Overdue list" }),
    ).toBeVisible();
    await expect(page.locator("#desk-overdue-title")).toBeVisible();
    await expect(
      page
        .getByRole("row")
        .filter({ hasText: /overdue/i })
        .first(),
    ).toBeVisible();
  });
});

test.describe("UC-05 and roles smoke", () => {
  const staff: Partial<Record<"fleet" | "owner" | "it", Staff>> = {};

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    staff.fleet = await createStaff("fleet_admin");
    staff.owner = await createStaff("owner_admin");
    staff.it = await createStaff("it_admin");
  });

  test("UC-05 PMS board shows each vehicle's server state; record a PMS if one is due", async ({
    page,
  }) => {
    const seen = new Map<string, string>();
    page.on("response", (r) => {
      if (
        !/\/api\/v1\/vehicles(\?|$)/.test(r.url()) ||
        r.request().method() !== "GET"
      )
        return;
      void r
        .json()
        .then(
          (j: {
            items?: { plate: string; pms_status?: string; status: string }[];
          }) => {
            for (const v of j.items ?? [])
              if (v.status !== "RETIRED" && v.pms_status)
                seen.set(v.plate, v.pms_status);
          },
        )
        .catch(() => undefined);
    });
    await staffLogin(page, staff.fleet!, "/staff");
    await page.goto("/fleet-ops/pms");
    await expect(
      page.getByRole("heading", { level: 1, name: "PMS board" }),
    ).toBeVisible();
    await expect(page.locator(".fo-pms-list a").first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(alerts(page)).toHaveCount(0);
    const label = { OK: "OK", WARNING: "Warning", DUE: "Due" } as const;
    expect(seen.size, "vehicles returned by the server").toBeGreaterThan(0);
    for (const [plate, state] of seen) {
      const region = page.getByRole("region", {
        name: label[state as keyof typeof label],
        exact: true,
      });
      await expect(
        region.getByRole("link", { name: plate, exact: true }),
      ).toBeVisible();
    }
    const tally = { OK: 0, WARNING: 0, DUE: 0 } as Record<string, number>;
    for (const s of seen.values()) tally[s] = (tally[s] ?? 0) + 1;
    test.info().annotations.push({
      type: "pms-states",
      description: `OK=${tally.OK} WARNING=${tally.WARNING} DUE=${tally.DUE}`,
    });

    const target =
      [...seen].find(([, s]) => s === "DUE") ??
      [...seen].find(([, s]) => s === "WARNING");
    test.skip(
      !target,
      "NOT RUN (record PMS): no vehicle is in WARNING or DUE on the fresh stack, and odometers may not be changed by SQL",
    );
    const [plate, before] = target!;
    await page.getByRole("link", { name: plate, exact: true }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "PMS history" }),
    ).toBeVisible();
    const rec = page.waitForResponse(
      (r) => /\/maintenance/.test(r.url()) && r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Record PMS" }).click();
    const res = await rec;
    expect(res.status(), `record PMS on ${plate} (was ${before})`).toBeLessThan(
      300,
    );
    await page.goto("/fleet-ops/pms");
    await expect(
      page
        .getByRole("region", { name: "OK", exact: true })
        .getByRole("link", { name: plate, exact: true }),
    ).toBeVisible({ timeout: 30_000 });
  });

  test("roles smoke: owner_admin /exec and /exec/rates", async ({ page }) => {
    await staffLogin(page, staff.owner!, "/exec");
    await expect(
      page.getByRole("heading", { level: 1, name: "Executive dashboard" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Headline numbers" }),
    ).toBeVisible({
      timeout: 30_000,
    });
    const tiles = page.locator(".exec-tile");
    await expect(tiles.first()).toBeVisible();
    expect(await tiles.count()).toBeGreaterThan(0);
    await expect(tiles.first()).toContainText(/\d/);
    await expect(alerts(page)).toHaveCount(0);
    await page.goto("/exec/rates");
    await expect(
      page.getByRole("heading", { level: 1, name: "Rate card" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Rates by class" }),
    ).toBeVisible({
      timeout: 30_000,
    });
    await expect(alerts(page)).toHaveCount(0);
  });

  test("roles smoke: it_admin /admin/users, /admin/audit, /admin/dlq", async ({
    page,
  }) => {
    await staffLogin(page, staff.it!, "/staff");
    for (const [path, h1] of [
      ["/admin/users", "Staff accounts"],
      ["/admin/audit", "Audit log"],
      ["/admin/dlq", "Dead letters"],
    ] as const) {
      await page.goto(path);
      await expect(
        page.getByRole("heading", { level: 1, name: h1 }),
      ).toBeVisible();
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0, {
        timeout: 30_000,
      });
      await expect(alerts(page), `${path} error banner`).toHaveCount(0);
    }
  });
});
