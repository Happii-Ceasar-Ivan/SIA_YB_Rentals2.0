import { expect, test, type Page } from "@playwright/test";

// /book/review (step "Reserve") against the mock build. Sign-in goes through
// window.__ybMock (mock builds only). The mock backend keeps its state per tab
// (sessionStorage), so two tabs do not share bookings: in the race test the
// winner's booking is copied into the second tab with createHold, standing in
// for the shared server. A true two-tab race needs the real stack.

const TRIP = {
  vehicle_id: 1, // YB-0001, Economy Sedan, QC; YB-0004 is the other QC sedan
  start: "2027-01-15T09:00:00+08:00",
  end: "2027-01-18T09:00:00+08:00",
};
const REVIEW =
  "/book/review?vehicle=1&start=2027-01-15T09%3A00&end=2027-01-18T09%3A00&branch=QC";
const PAY = /\/book\/pay\/[0-9a-f-]{36}$/;

type Mock = Record<string, (...a: unknown[]) => unknown>;
const mock = (page: Page, name: string, ...args: unknown[]) =>
  page.evaluate(
    ([n, a]) =>
      (window as unknown as { __ybMock: Mock }).__ybMock[n as string](
        ...(a as unknown[]),
      ),
    [name, args] as const,
  );

async function reviewAs(page: Page, userId: string) {
  // Any page that calls the API loads the mock (and window.__ybMock).
  await page.goto(
    "/search?branch=QC&start=2027-01-15T09:00&end=2027-01-18T09:00",
  );
  await page.waitForFunction(() => "__ybMock" in window);
  await mock(page, "signInAs", userId);
  await page.goto(REVIEW);
  await expect(page.getByText("Rental, 3 days")).toBeVisible();
}

const reserve = (page: Page) =>
  page.getByRole("button", { name: "Reserve", exact: true });

const mockState = (page: Page) =>
  page.evaluate(() => {
    const s = JSON.parse(sessionStorage.getItem("yb.mock.state.v1") ?? "{}");
    return {
      reservations: (s.reservations ?? []) as [
        string,
        { vehicle_id: number; start: string },
      ][],
      idempotency: (s.idempotency ?? []) as [string, unknown][],
    };
  });

test("a guest is sent to sign in and back to this page", async ({ page }) => {
  await page.goto(REVIEW);
  await page.waitForURL(
    (u) => u.pathname === "/login" && u.searchParams.get("next") === REVIEW,
  );
});

test("server quote, step 3, refresh keeps it, Reserve goes to the pay step", async ({
  page,
}) => {
  await reviewAs(page, "u-cust-1");
  await expect(
    page
      .getByRole("list", { name: "Booking steps" })
      .getByRole("listitem")
      .nth(2),
  ).toHaveAttribute("aria-current", "step");
  await page.reload();
  await expect(page.getByText("Rental, 3 days")).toBeVisible();
  await reserve(page).click();
  await expect(page).toHaveURL(PAY);
});

test("missing dates give a plain message and a link to search", async ({
  page,
}) => {
  await page.goto("/book/review?vehicle=1&branch=QC");
  await expect(
    page.getByText("We need your pick-up and return dates."),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Go to search" }),
  ).toHaveAttribute("href", "/search?branch=QC");
});

test("race: two tabs reserve the same car, one wins, the other gets 409 with free cars", async ({
  browser,
}) => {
  const a = await (await browser.newContext()).newPage();
  const b = await (await browser.newContext()).newPage();
  await reviewAs(a, "u-cust-1");
  await reviewAs(b, "u-cust-2");

  await reserve(a).click();
  await expect(a).toHaveURL(PAY);

  // Tab B's mock server learns of tab A's booking (no shared server in the mock).
  await mock(b, "createHold", "u-cust-1", TRIP);
  await reserve(b).click();
  await expect(b.getByText("Someone just booked this car.")).toBeVisible();
  await expect(b.getByRole("link", { name: /YB-0004/ })).toHaveAttribute(
    "href",
    "/cars/4?branch=QC&class=ECONOMY_SEDAN&start=2027-01-15T09%3A00&end=2027-01-18T09%3A00",
  );
  await expect(reserve(b)).toBeDisabled();
  await expect(b).toHaveURL(new RegExp("/book/review\\?"));
  await a.context().close();
  await b.context().close();
});

test("lost answer: 'Try again' sends the same key and books once", async ({
  page,
}) => {
  await reviewAs(page, "u-cust-1");
  await mock(page, "loseNextReservation", "after");
  await reserve(page).click();
  await expect(page.locator(".problem")).toContainText("not sent twice");
  const key = await page.evaluate(
    () =>
      JSON.parse(sessionStorage.getItem("yb.reserve.idempotency") ?? "null")
        ?.key as string | undefined,
  );
  expect(key).toBeTruthy();
  // the first request reached the server under this key
  expect(
    (await mockState(page)).idempotency.filter(([k]) => k.endsWith(`|${key}`)),
  ).toHaveLength(1);

  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page).toHaveURL(PAY);
  const id = page.url().split("/").pop();
  const s = await mockState(page);
  const mine = s.reservations.filter(
    ([, r]) => r.vehicle_id === 1 && r.start === TRIP.start,
  );
  expect(mine).toHaveLength(1);
  expect(mine[0][0]).toBe(id);
  expect(s.idempotency.filter(([k]) => k.endsWith(`|${key}`))).toHaveLength(1);
});
