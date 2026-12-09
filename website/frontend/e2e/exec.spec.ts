import { expect, test } from "@playwright/test";
import { createApiClient } from "../src/api/client";
import { createMockTransport, resetMockState } from "../src/api/mock";
import { formatCount, formatPhp } from "../src/components/exec/exec-format";
import { makeUsers, MOCK_PASSWORD, MOCK_TOTP } from "../src/api/mock/fixtures";

// Mock project 'dev'. The owner's login comes from the mock fixtures.
const owner = makeUsers().find((u) => u.roles.includes("owner_admin"))!;

async function signInOwner(page: import("@playwright/test").Page) {
  await page.goto("/login?next=/exec");
  await page.getByLabel("Email").fill(owner.email);
  await page.getByLabel("Password").fill(MOCK_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByLabel("6-digit code").fill(MOCK_TOTP);
  await page.getByRole("button", { name: "Sign in" }).click();
}

const tile = (page: import("@playwright/test").Page, label: string) =>
  page.locator(".exec-tile", { has: page.getByText(label, { exact: true }) });

test("owner sees the executive dashboard and exports a CSV", async ({
  page,
}) => {
  await signInOwner(page);
  await page.goto("/exec");
  await expect(
    page.getByRole("heading", { level: 1, name: "Executive dashboard" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Headline numbers" }),
  ).toBeVisible();

  // Expected figures come from the same deterministic mock seed, built here in Node for the
  // default period (the current month in Manila). Utilisation depends on the clock, so only
  // the booking, revenue, overdue and unpaid-return figures are compared.
  resetMockState();
  const server = createApiClient({
    transport: createMockTransport(),
    getAccessToken: () => "mock.u-owner-1",
  });
  const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
  const from = `${today.slice(0, 8)}01`;
  const last = new Date(
    Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0),
  )
    .toISOString()
    .slice(0, 10);
  const d = await server.reportDashboard({ from, to: last });
  const expected: Record<string, string> = {
    "Net revenue": formatPhp(d.revenue.net),
    Paid: formatPhp(d.revenue.paid),
    Refunded: formatPhp(d.revenue.refunded),
    "Bookings created": formatCount(d.bookings.created),
    Confirmed: formatCount(d.bookings.confirmed),
    Cancelled: formatCount(d.bookings.cancelled),
    Expired: formatCount(d.bookings.expired),
    "Overdue vehicles": formatCount(d.overdue.count),
  };
  for (const [label, value] of Object.entries(expected))
    await expect(tile(page, label).locator("dd")).toHaveText(value);
  await expect(tile(page, "Unpaid return charges").locator("dd")).toContainText(
    formatPhp(d.outstanding_return_charges.amount),
  );
  const bookings = await page
    .getByRole("table", { name: /^Utilisation by branch/ })
    .getByRole("row")
    .count();
  expect(bookings).toBeGreaterThan(1);
  expect(await page.getByRole("img").count()).toBeGreaterThanOrEqual(2);

  // The picker is ours, not the browser's.
  await expect(page.locator('input[type="date"]')).toHaveCount(0);
  await page.getByRole("button", { name: /^From / }).click();
  await expect(page.getByRole("grid")).toBeVisible();
  await page.keyboard.press("Escape");

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export bookings CSV" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(
    /^yb-rental-bookings_\d{4}-\d{2}-01_to_\d{4}-\d{2}-\d{2}\.csv$/,
  );
  await expect(page.getByText(/^Downloaded yb-rental-bookings_/)).toBeVisible();
});
