import { expect, test, type Page } from "@playwright/test";

const CUSTOMER = "u-cust-1";
const TRIP = {
  vehicle_id: 1,
  start: "2027-01-15T09:00:00+08:00",
  end: "2027-01-18T09:00:00+08:00",
};

type Hold = { reservation_id: string; invoice_id: string; amount: number };
type MockHooks = {
  signInAs(id: string): void;
  createHold(id: string, trip: typeof TRIP): Promise<Hold>;
  payInvoice(id: string): void;
  confirmNow(): void;
};

async function createPendingBooking(page: Page): Promise<Hold> {
  await page.goto(
    "/search?branch=QC&start=2027-01-15T09:00&end=2027-01-18T09:00",
  );
  await page.waitForFunction(() => "__ybMock" in window);
  return page.evaluate(
    async ([customer, trip]) => {
      const hooks = (window as unknown as { __ybMock: MockHooks }).__ybMock;
      hooks.signInAs(customer as string);
      const booking = await hooks.createHold(
        customer as string,
        trip as typeof TRIP,
      );
      return booking;
    },
    [CUSTOMER, TRIP] as const,
  );
}

test("My bookings shows a booking and refreshes its status live", async ({
  page,
}) => {
  const booking = await createPendingBooking(page);
  await page.goto("/account/bookings");
  await expect(
    page.getByRole("heading", { level: 1, name: "My bookings" }),
  ).toBeVisible();
  await page
    .locator(`a[href="/account/bookings/${booking.reservation_id}"]`)
    .click();
  await expect(page).toHaveURL(`/account/bookings/${booking.reservation_id}`);
  await expect(page.getByText("Status: Pending payment.")).toBeVisible();

  await page.evaluate((id) => {
    const hooks = (window as unknown as { __ybMock: MockHooks }).__ybMock;
    hooks.payInvoice(id);
    hooks.confirmNow();
  }, booking.invoice_id);

  await expect(
    page.getByText("Booking status updated: Confirmed."),
  ).toBeVisible({
    timeout: 10_000,
  });
});

test("a customer can cancel a pending booking and sees the server fee status", async ({
  page,
}) => {
  const booking = await createPendingBooking(page);
  await page.goto(`/account/bookings/${booking.reservation_id}`);
  await expect(page.getByText("Status: Pending payment.")).toBeVisible();
  await page.getByRole("button", { name: "Cancel booking" }).click();
  await page.getByRole("button", { name: "Confirm cancellation" }).click();
  await expect(
    page.getByText(/booking cancelled\. cancellation fee: php 0 \(open\)/i),
  ).toBeVisible();
  await expect(
    page.getByText("Booking status updated: Cancelled."),
  ).toBeVisible();
  await expect(page.getByText("Void", { exact: true })).toBeVisible();
});
