import { expect, test, type Page } from "@playwright/test";

// /book/pay/[id] and /book/done/[id] against the mock build. The in-app TEST gateway page
// (/mock-gateway/[invoice]) redirects back exactly like services/mock_gateway does, with
// full page loads; the mock backend keeps its state in sessionStorage across them.
// Setup goes through window.__ybMock (mock builds only), so this spec does not depend
// on the login and pay pages.

const CUST = "u-cust-1";
const TRIP = {
  vehicle_id: 1, // YB-0001, Economy Sedan, QC
  start: "2027-01-15T09:00:00+08:00",
  end: "2027-01-18T09:00:00+08:00",
};

interface Hold {
  reservation_id: string;
  invoice_id: string;
  amount: number;
}

type YbMock = {
  signInAs(id: string): void;
  createHold(id: string, body: typeof TRIP): Promise<Hold>;
  expireHold(id: string): void;
  setConfirmDelay(ms: number | null): void;
  confirmNow(): void;
};
/** Calls a window.__ybMock hook inside the page. */
const hook = (page: Page, name: keyof YbMock, ...args: string[]) =>
  page.evaluate(
    ([n, a]) =>
      (
        window as unknown as {
          __ybMock: Record<string, (...x: unknown[]) => unknown>;
        }
      ).__ybMock[n as string](...(a as string[])),
    [name, args] as const,
  );

/** A signed-in customer with a fresh 15-minute hold. */
async function holdFor(
  page: Page,
  confirmDelay: number | null = 0,
): Promise<Hold> {
  // Any page that calls the API loads the mock (and window.__ybMock).
  await page.goto(
    "/search?branch=QC&start=2027-01-15T09:00&end=2027-01-18T09:00",
  );
  await page.waitForFunction(() => "__ybMock" in window);
  return page.evaluate(
    async ([cust, trip, delay]) => {
      const m = (window as unknown as { __ybMock: YbMock }).__ybMock;
      m.signInAs(cust as string);
      m.setConfirmDelay(delay as number | null);
      return m.createHold(cust as string, trip as typeof TRIP);
    },
    [CUST, TRIP, confirmDelay] as const,
  );
}

const payUrl = (h: Hold) => `/book/pay/${h.reservation_id}`;

test("pay page: car, lines, server total and a running hold clock", async ({
  page,
}) => {
  const h = await holdFor(page);
  await page.goto(payUrl(h));
  await expect(
    page.getByRole("heading", { level: 1, name: "Pay for your booking" }),
  ).toBeVisible();
  await expect(page.getByText("Economy Sedan")).toBeVisible();
  await expect(page.getByText(/^Rental, 3 days$/)).toBeVisible();
  await expect(page.getByRole("img", { name: "4,500" }).first()).toBeVisible();
  await expect(
    page
      .getByRole("list", { name: "Booking steps" })
      .getByRole("listitem")
      .nth(3),
  ).toHaveAttribute("aria-current", "step");
  const clock = page.locator(".py-clock");
  await expect(clock).toHaveText(/^1[45]:\d\d$|^[0-9]:\d\d$/);
  const a = await clock.textContent();
  await page.waitForTimeout(2200);
  expect(await clock.textContent()).not.toBe(a);
});

test("Pay -> mock gateway -> Pay (test) -> Booked -> /book/done shows the confirmation", async ({
  page,
}) => {
  const h = await holdFor(page);
  await page.goto(payUrl(h));
  await page.getByRole("button", { name: "Pay PHP 4,500" }).click();
  await expect(page).toHaveURL(new RegExp(`/mock-gateway/${h.invoice_id}$`));
  await page.getByRole("button", { name: "Pay (test)" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Booked" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "See your booking" }).click();
  await expect(page).toHaveURL(`/book/done/${h.reservation_id}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Booked" }),
  ).toBeVisible();
  await expect(page.getByText(h.reservation_id)).toBeVisible();
  await expect(page.getByRole("img", { name: "4,500" })).toBeVisible();
  await expect(page.getByRole("link", { name: "My bookings" })).toHaveAttribute(
    "href",
    "/account/bookings",
  );
  // the pay page now points at the booking instead of offering Pay
  await page.goto(payUrl(h));
  await expect(page.getByRole("button", { name: /^Pay PHP/ })).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "See your booking" }),
  ).toHaveAttribute("href", `/book/done/${h.reservation_id}`);
});

for (const button of ["Fail (test)", "Cancel"] as const) {
  test(`${button} at the gateway, back to the pay page: Pay is still offered`, async ({
    page,
  }) => {
    const h = await holdFor(page);
    await page.goto(payUrl(h));
    await page.getByRole("button", { name: "Pay PHP 4,500" }).click();
    await page.getByRole("button", { name: button }).click();
    await expect(page.getByText("Payment not completed.")).toBeVisible();
    await page.goto(payUrl(h));
    await expect(
      page.getByRole("button", { name: "Pay PHP 4,500" }),
    ).toBeVisible();
  });
}

test("hold expired: Pay is gone, 'Your hold ended at ...' and search again with the same dates", async ({
  page,
}) => {
  const h = await holdFor(page);
  await hook(page, "expireHold", h.reservation_id);
  await page.goto(payUrl(h));
  await expect(
    page.getByText(
      /Your hold ended at \d{1,2}:\d{2} [ap]m, \d{1,2} \w{3} \d{4}\. The car may still be free\./,
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^Pay/ })).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Search again with the same dates" }),
  ).toHaveAttribute(
    "href",
    "/search?branch=QC&class=ECONOMY_SEDAN&start=2027-01-15T09%3A00&end=2027-01-18T09%3A00",
  );
});

test("hold expires while the page is open: Pay goes away without a reload", async ({
  page,
}) => {
  const h = await holdFor(page);
  await page.goto(payUrl(h));
  await expect(
    page.getByRole("button", { name: "Pay PHP 4,500" }),
  ).toBeVisible();
  await hook(page, "expireHold", h.reservation_id);
  // Pay now answers 409 VOID; the page re-reads and shows what the server says.
  await page.getByRole("button", { name: "Pay PHP 4,500" }).click();
  await expect(page.getByText(/Your hold ended at/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Pay/ })).toHaveCount(0);
});

test("done page for an unpaid booking says not paid yet and links to the pay page", async ({
  page,
}) => {
  const h = await holdFor(page);
  await page.goto(`/book/done/${h.reservation_id}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Not paid yet" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Go to payment" }),
  ).toHaveAttribute("href", payUrl(h));
});

test("someone else's or unknown booking is 'not found'", async ({ page }) => {
  await holdFor(page);
  await page.goto("/book/pay/99999999-9999-4999-8999-999999999999");
  await expect(page.getByText(/couldn.t find this booking/)).toBeVisible();
});

test("signed out: sent to sign-in with the pay page as next", async ({
  page,
}) => {
  await page.goto("/book/pay/99999999-9999-4999-8999-999999999999");
  await expect(page).toHaveURL(
    `/login?next=${encodeURIComponent("/book/pay/99999999-9999-4999-8999-999999999999")}`,
  );
});
