import { expect, test, type Page } from "@playwright/test";

// /booking/payment-return against the mock build. The in-app TEST gateway page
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

const returnUrl = (h: Hold, status: string) =>
  `/booking/payment-return?invoice=${h.invoice_id}&reservation=${h.reservation_id}&status=${status}`;

async function atGateway(page: Page, h: Hold) {
  await page.goto(`/mock-gateway/${h.invoice_id}`);
  await expect(page.getByText("Test mode: mock payment gateway")).toBeVisible();
  await expect(page.getByText("PHP 4,500")).toBeVisible();
}

test("success at the gateway -> the server confirms -> Booked, with a link to the booking", async ({
  page,
}) => {
  const h = await holdFor(page);
  await atGateway(page, h);
  await page.getByRole("button", { name: "Pay (test)" }).click();
  await expect(page).toHaveURL(returnUrl(h, "success"));
  await expect(
    page.getByRole("heading", { level: 1, name: "Booked" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "See your booking" }),
  ).toHaveAttribute("href", `/book/done/${h.reservation_id}`);
  // Booked: all four steps are complete.
  await expect(
    page.getByRole("list", { name: "Booking steps" }).getByText("completed"),
  ).toHaveCount(4);
});

for (const button of ["Fail (test)", "Cancel"] as const) {
  test(`${button} at the gateway -> not completed -> Pay again goes back to the gateway and confirms`, async ({
    page,
  }) => {
    const h = await holdFor(page);
    await atGateway(page, h);
    await page.getByRole("button", { name: button }).click();
    await expect(page).toHaveURL(
      returnUrl(h, button === "Cancel" ? "cancelled" : "failed"),
    );
    await expect(page.getByText("Payment not completed.")).toBeVisible();
    await expect(page.getByText(/Nothing was charged/)).toBeVisible();
    await page.getByRole("button", { name: "Pay PHP 4,500" }).click();
    // startPayment -> POST checkout -> full-page navigation to checkout_url.
    await expect(page).toHaveURL(new RegExp(`/mock-gateway/${h.invoice_id}$`));
    await page.getByRole("button", { name: "Pay (test)" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Booked" }),
    ).toBeVisible();
  });
}

test("hold expired before paying -> 'Your hold ended at …' + search again with the same dates", async ({
  page,
}) => {
  const h = await holdFor(page);
  await atGateway(page, h);
  await hook(page, "expireHold", h.reservation_id);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(
    page.getByText(
      /^Your hold ended at \d{1,2}:\d{2} [ap]m, \d{1,2} \w{3} \d{4}\. The car may still be free\.$/,
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^Pay/ })).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Search again" }),
  ).toHaveAttribute(
    "href",
    "/search?branch=QC&class=ECONOMY_SEDAN&start=2027-01-15T09%3A00&end=2027-01-18T09%3A00",
  );
});

test("payment arrives after the hold expired -> 'We are refunding PHP X' from the server", async ({
  page,
}) => {
  const h = await holdFor(page);
  await atGateway(page, h);
  await hook(page, "expireHold", h.reservation_id);
  await page.getByRole("button", { name: "Pay (test)" }).click();
  await expect(page).toHaveURL(returnUrl(h, "success"));
  await expect(
    page.getByText(
      "Your hold expired before the payment arrived. We are refunding PHP 4,500.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Booked" })).toHaveCount(0);
});

test("slow confirmation -> after 60 s 'still confirming', never an error; Check again picks up the confirmation", async ({
  page,
}) => {
  await page.clock.install();
  const h = await holdFor(page, null); // the payment never confirms on its own
  await atGateway(page, h);
  await page.getByRole("button", { name: "Pay (test)" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Checking your payment" }),
  ).toBeVisible();
  // Jump the page's clock 30 s at a time until the 60 s budget is used up (the first
  // jump may land while the session bootstrap is still running, before polling starts).
  const slow = page.getByText(/still confirming your payment/i);
  await expect(async () => {
    await page.clock.fastForward("00:30");
    await expect(slow).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await expect(
    page.getByRole("heading", { level: 1, name: "Still confirming" }),
  ).toBeVisible();
  // No problem notice (Next's own empty route announcer is also role=alert, outside main).
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Keep waiting" }),
  ).toBeVisible();
  await hook(page, "confirmNow");
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Booked" }),
  ).toBeVisible();
});

test("refresh mid-page keeps the state: checking survives a reload, then the confirmation shows", async ({
  page,
}) => {
  const h = await holdFor(page, null);
  await atGateway(page, h);
  await page.getByRole("button", { name: "Pay (test)" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Checking your payment" }),
  ).toBeVisible();

  await page.reload();
  await expect(page).toHaveURL(returnUrl(h, "success"));
  await expect(
    page.getByRole("heading", { level: 1, name: "Checking your payment" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveCount(0);

  await page.waitForFunction(() => "__ybMock" in window);
  await hook(page, "confirmNow");
  await expect(
    page.getByRole("heading", { level: 1, name: "Booked" }),
  ).toBeVisible();

  await page.reload();
  await expect(
    page.getByRole("heading", { level: 1, name: "Booked" }),
  ).toBeVisible();
});

test("signed out -> sign in, then back to this page", async ({ page }) => {
  const h = await holdFor(page);
  await page.context().clearCookies();
  await page.goto(returnUrl(h, "success"));
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute(
    "href",
    `/login?next=${encodeURIComponent(returnUrl(h, "success"))}`,
  );
});

test("missing or edited query -> plain not-found message", async ({ page }) => {
  await page.goto("/booking/payment-return?invoice=abc&status=success");
  await expect(
    page.getByRole("heading", { level: 1, name: "Payment not found" }),
  ).toBeVisible();
});
