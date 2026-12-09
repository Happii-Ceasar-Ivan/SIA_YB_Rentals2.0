import { expect, test, type Page } from "@playwright/test";
import { pickDate, pickDateTime } from "./pick-datetime";

// F2 end to end on the mock build (NFR-UX-001): the scripted first-time booking, refresh
// in the middle, session expiry and a lost connection on Reserve. The mock backend lives
// in each tab (sessionStorage), so these are single-tab flows. The two-tab race exists
// only as a simulation in review.spec.ts (it copies tab A's booking into tab B with
// createHold); a real race needs the real stack (one database, EXCLUDE constraint).

const WHEN = { start: "2027-01-15T09:00", end: "2027-01-18T09:00" };
const REVIEW =
  "/book/review?vehicle=1&start=2027-01-15T09%3A00&end=2027-01-18T09%3A00&branch=QC";
const PAY = /\/book\/pay\/[0-9a-f-]{36}$/;
const WALL_LIMIT_MS = 180_000;
const PASSWORD = "mock-only-Passw0rd!"; // from the mock fixtures

type Mock = Record<string, (...a: unknown[]) => unknown>;
const mock = (page: Page, name: string, ...args: unknown[]) =>
  page.evaluate(
    ([n, a]) =>
      (window as unknown as { __ybMock: Mock }).__ybMock[n as string](
        ...(a as unknown[]),
      ),
    [name, args] as const,
  );

interface Logged {
  method: string;
  path: string;
  idempotencyKey?: string;
}
const requests = (page: Page) => mock(page, "requests") as Promise<Logged[]>;
const count = async (page: Page, path: string) =>
  (await requests(page)).filter((r) => r.path === path).length;

async function loadMock(page: Page) {
  await page.goto(`/search?branch=QC&start=${WHEN.start}&end=${WHEN.end}`);
  await page.waitForFunction(() => "__ybMock" in window);
}

/** Counts what a person would do: a click or tap, a field filled or chosen, a date picked. */
class Steps {
  clicks = 0;
  fields = 0;
  dates = 0;
  get total() {
    return this.clicks + this.fields + this.dates;
  }
}

for (const variant of ["Later", "Upload now"] as const) {
  test(`first booking from the home page, licence '${variant}', under 3 minutes`, async ({
    page,
  }) => {
    const steps = new Steps();
    const started = Date.now();

    // Search (home page form)
    await page.goto("/");
    const branch = page.getByLabel("Pick-up branch");
    await expect(branch.locator("option")).toHaveCount(4);
    await branch.selectOption({ label: "PUPQC Campus Hub" });
    steps.fields++;
    await pickDateTime(page, "Pick-up date and time", WHEN.start);
    await pickDateTime(page, "Return date and time", WHEN.end);
    steps.dates += 2;
    await page.getByRole("button", { name: "Find a car" }).click();
    steps.clicks++;

    // Car: results board, then the vehicle with the server quote
    await page
      .getByRole("link", { name: /^Reserve YB-/ })
      .first()
      .click();
    steps.clicks++;
    await expect(page.getByText(/^Rental, \d+ days?$/)).toBeVisible();

    // You: sign up from the vehicle page (the review page is the next stop)
    await page.getByRole("link", { name: "create an account" }).click();
    steps.clicks++;
    const email = `first.${variant === "Later" ? "later" : "now"}.${Date.now()}@example.com`;
    await page.getByLabel("Full name").fill("Nina Dela Cruz");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Mobile number").fill("09171234567");
    await page.getByLabel("Password").fill("twelve-chars-ok");
    await page.getByRole("checkbox").check();
    steps.fields += 5;
    await page.getByRole("button", { name: "Create account" }).click();
    steps.clicks++;

    // Review shows the licence reminder (D-22: never blocks); take the licence step.
    await expect(page.getByText("Rental, 3 days")).toBeVisible();
    await page.getByRole("link", { name: "Upload licence" }).click();
    steps.clicks++;
    if (variant === "Later") {
      await page.getByRole("button", { name: "Later" }).click();
      steps.clicks++;
    } else {
      await page.getByRole("button", { name: "Upload now" }).click();
      steps.clicks++;
      await page.getByLabel(/Photo of the licence/).setInputFiles({
        name: "front.jpg",
        mimeType: "image/jpeg",
        buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]),
      });
      await page.getByLabel("Licence number").fill("D01-23-000777");
      await pickDate(page, "Expiry date", "2031-05-01");
      steps.fields += 3;
      await page.getByRole("button", { name: "Upload licence" }).click();
      steps.clicks++;
      await expect(page.getByText("Pending")).toBeVisible();
      await page.getByRole("button", { name: "Continue" }).click();
      steps.clicks++;
    }

    // Reserve
    await expect(page).toHaveURL(/\/book\/review\?/);
    await expect(page.getByText("Rental, 3 days")).toBeVisible();
    await page.getByRole("button", { name: "Reserve", exact: true }).click();
    steps.clicks++;

    // Pay: hand-off to the test gateway, pay, back to payment-return, then the booking
    await expect(page).toHaveURL(PAY);
    const reservationId = page.url().split("/").pop();
    await page.getByRole("button", { name: /^Pay PHP/ }).click();
    steps.clicks++;
    await page.getByRole("button", { name: "Pay (test)" }).click();
    steps.clicks++;
    await expect(page).toHaveURL(/\/booking\/payment-return\?/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Booked" }),
    ).toBeVisible();
    await page.getByRole("link", { name: "See your booking" }).click();
    steps.clicks++;
    await expect(page).toHaveURL(`/book/done/${reservationId}`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Booked" }),
    ).toBeVisible();

    const wall = Date.now() - started;
    const line = `NFR-UX-001 (licence '${variant}'): wall time ${(wall / 1000).toFixed(1)} s, ${steps.total} steps (${steps.clicks} clicks, ${steps.fields} fields, ${steps.dates} date picks)`;
    console.log(line);
    test.info().annotations.push({ type: "nfr-ux-001", description: line });
    expect(wall).toBeLessThan(WALL_LIMIT_MS);
  });
}

test("refresh at review, pay and payment-return keeps the state; pay recovers from invoice_id", async ({
  page,
}) => {
  await loadMock(page);
  await mock(page, "signInAs", "u-cust-1");
  await page.goto(REVIEW);
  await expect(page.getByText("Rental, 3 days")).toBeVisible();

  await page.reload(); // review: the trip is in the URL, the quote is the server's
  await expect(page.getByText("Rental, 3 days")).toBeVisible();
  await page.getByRole("button", { name: "Reserve", exact: true }).click();
  await expect(page).toHaveURL(PAY);
  const payUrl = page.url();

  // pay: only the reservation id is in the URL; the invoice comes from GET /reservations/{id}
  await page.reload();
  await expect(page).toHaveURL(payUrl);
  await expect(
    page.getByRole("heading", { level: 1, name: "Pay for your booking" }),
  ).toBeVisible();
  const pay = page.getByRole("button", { name: /^Pay PHP/ });
  await expect(pay).toBeVisible();
  const id = payUrl.split("/").pop();
  const paths = (await requests(page)).map((r) => `${r.method} ${r.path}`);
  expect(paths).toContain(`GET /reservations/${id}`);
  expect(paths.some((p) => /^GET \/invoices\/[0-9a-f-]{36}$/.test(p))).toBe(
    true,
  );
  await pay.click();
  await page.getByRole("button", { name: "Pay (test)" }).click();
  await expect(page).toHaveURL(/\/booking\/payment-return\?/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Booked" }),
  ).toBeVisible();

  // payment-return: a reload re-reads the server and still says Booked
  const returnUrl = page.url();
  await page.reload();
  await expect(page).toHaveURL(returnUrl);
  await expect(
    page.getByRole("heading", { level: 1, name: "Booked" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "See your booking" }),
  ).toBeVisible();
});

test.describe("session expiry", () => {
  async function signedInAtReview(page: Page) {
    await page.goto("/login?next=" + encodeURIComponent(REVIEW));
    await page.getByLabel("Email").fill("ana.reyes@example.test");
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/book\/review\?/);
    await expect(page.getByText("Rental, 3 days")).toBeVisible();
    await page.waitForFunction(() => "__ybMock" in window);
  }

  test("an expired access token: the action continues after ONE refresh", async ({
    page,
  }) => {
    await signedInAtReview(page);
    const before = await count(page, "/auth/refresh");
    await mock(page, "expireAccessTokens");
    await page.getByRole("button", { name: "Reserve", exact: true }).click();
    await expect(page).toHaveURL(PAY);
    // Same page, no reload: the log counts this page's calls only.
    const log = await requests(page);
    expect(log.filter((r) => r.path === "/auth/refresh").length - before).toBe(
      1,
    );
    // the 401, the refresh and the retry: two POSTs to /reservations, one key
    const posts = log.filter(
      (r) => r.method === "POST" && r.path === "/reservations",
    );
    expect(posts).toHaveLength(2);
    expect(posts[1].idempotencyKey).toBe(posts[0].idempotencyKey);
  });

  test("the refresh session has ended: sent to sign-in with next", async ({
    page,
  }) => {
    await signedInAtReview(page);
    await mock(page, "expireAccessTokens");
    await mock(page, "endRefreshSession");
    await page.getByRole("button", { name: "Reserve", exact: true }).click();
    await page.waitForURL(
      (u) => u.pathname === "/login" && u.searchParams.get("next") === REVIEW,
    );
  });
});

test("network loss on Reserve: 'Try again' reuses the same Idempotency-Key", async ({
  page,
}) => {
  await loadMock(page);
  await mock(page, "signInAs", "u-cust-1");
  await page.goto(REVIEW);
  await expect(page.getByText("Rental, 3 days")).toBeVisible();
  await page.waitForFunction(() => "__ybMock" in window);

  await mock(page, "loseNextReservation", "after");
  await page.getByRole("button", { name: "Reserve", exact: true }).click();
  await expect(page.locator(".problem")).toContainText("not sent twice");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page).toHaveURL(PAY);

  const posts = (await requests(page)).filter(
    (r) => r.method === "POST" && r.path === "/reservations",
  );
  expect(posts).toHaveLength(2);
  expect(posts[0].idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
  expect(posts[1].idempotencyKey).toBe(posts[0].idempotencyKey);
});
