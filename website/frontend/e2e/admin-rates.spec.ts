import { expect, test, type Page } from "@playwright/test";
import { pickDate } from "./pick-datetime";

// Each test gets a fresh browser context, so each one starts from the mock's seed data.
// Sign-in goes through the mock hook: no password appears in this file.
type MockHooks = {
  signInAs(id: string): void;
  requests(): { method: string; path: string }[];
};

const NOW = new Date("2026-12-11T02:00:00Z");
const DATE_LABEL = "First day the new rates apply";
const QC_DAILY = '[name="QC.ECONOMY_SEDAN.daily_rate"]';

async function signInAs(page: Page, id: string) {
  await page.clock.install({ time: NOW });
  await page.goto(
    "/search?branch=QC&start=2027-01-15T09:00&end=2027-01-18T09:00",
  );
  await page.waitForFunction(() => "__ybMock" in window);
  await page.evaluate((who) => {
    (window as unknown as { __ybMock: MockHooks }).__ybMock.signInAs(who);
  }, id);
}

async function openRates(page: Page) {
  await signInAs(page, "u-owner-1");
  await page.goto("/exec/rates");
  await expect(
    page.getByRole("heading", { name: "Schedule new rates" }),
  ).toBeVisible();
}

/** Set QC Economy's daily rate, pick the day and press Review. */
async function review(page: Page, daily: string, day = "2026-12-20") {
  await page.locator(QC_DAILY).fill(daily);
  await pickDate(page, DATE_LABEL, day);
  await page.getByRole("button", { name: "Review new rates" }).click();
}

async function confirm(page: Page) {
  await page
    .getByRole("dialog", { name: "Schedule these rates?" })
    .getByRole("button", { name: "Schedule rates" })
    .click();
}

test("owner schedules a new rate and repeats it", async ({ page }) => {
  await openRates(page);
  await review(page, "1600.00");
  const dialog = page.getByRole("dialog", { name: "Schedule these rates?" });
  await expect(dialog).toContainText("cannot be edited or cancelled");
  await expect(dialog.getByRole("listitem")).toHaveCount(1);
  await confirm(page);
  await expect(
    page.getByRole("heading", {
      name: "Rates scheduled from 20 December 2026",
    }),
  ).toBeVisible();
  await expect(page.locator(".admin-result[role=status]")).toContainText(
    "before: PHP",
  );
  await expect(page.locator(".admin-result[role=status]")).toContainText(
    "PHP 1,600.00 a day",
  );

  // The same rates again: the server reports them as already scheduled.
  await review(page, "1600.00");
  await confirm(page);
  const unchanged = page.getByRole("heading", {
    name: "Already scheduled with the same values (nothing new saved)",
  });
  await expect(unchanged).toBeVisible();
  await expect(page.locator(".admin-result[role=status]")).toContainText(
    "PUPQC Campus Hub, Economy Sedan: PHP 1,600.00 a day",
  );
});

test("a different rate for the same date is refused, nothing saved", async ({
  page,
}) => {
  await openRates(page);
  await review(page, "1600.00");
  await confirm(page);
  await expect(
    page.getByRole("heading", {
      name: "Rates scheduled from 20 December 2026",
    }),
  ).toBeVisible();

  await review(page, "1700.00");
  await confirm(page);
  const summary = page.locator(".admin-error-summary");
  await expect(summary).toContainText("A different rate is already scheduled.");
  await expect(summary).toContainText("Nothing was saved.");
  await expect(summary).toBeFocused();
  await expect(page.locator(QC_DAILY)).toHaveValue("1700.00");
});

test("a client bound stops 100000.01 without a request", async ({ page }) => {
  await openRates(page);
  await review(page, "100000.01");
  await expect(page.locator(".admin-error-summary")).toContainText(
    "A daily rate can be at most PHP 100,000.00.",
  );
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const puts = await page.evaluate(() =>
    (window as unknown as { __ybMock: MockHooks }).__ybMock
      .requests()
      .filter((r) => r.method === "PUT" && r.path.includes("/rates")),
  );
  expect(puts).toEqual([]);
});

for (const id of ["u-staff-1", "u-fleet-1", "u-it-1"]) {
  test(`${id} never sees the owner form on /exec/rates`, async ({ page }) => {
    await signInAs(page, id);
    await page.goto("/exec/rates");
    await expect(page).not.toHaveURL(/\/exec/, { timeout: 10_000 });
    await expect(
      page.getByRole("heading", { name: "Schedule new rates" }),
    ).toHaveCount(0);
  });
}

test("it_admin sees /admin/rates read only", async ({ page }) => {
  await signInAs(page, "u-it-1");
  await page.goto("/admin/rates");
  await expect(
    page.getByRole("heading", { level: 1, name: "Rate card" }),
  ).toBeVisible();
  await expect(
    page.getByText("Only the owner can schedule new rates."),
  ).toBeVisible();
  await expect(
    page.locator("main").locator("input, select, textarea"),
  ).toHaveCount(0);
});

for (const size of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "phone", width: 375, height: 812 },
]) {
  test(`keyboard only at ${size.name} size`, async ({ page }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    await openRates(page);
    const focusedName = () =>
      page.evaluate(() => document.activeElement?.getAttribute("name"));

    // Tab order: picker, first row (daily, then late), ..., Review.
    await page
      .getByRole("button", { name: new RegExp(`^${DATE_LABEL}`) })
      .focus();
    await page.keyboard.press("Tab");
    expect(await focusedName()).toBe("QC.ECONOMY_SEDAN.daily_rate");
    await page.keyboard.press("Tab");
    expect(await focusedName()).toBe("QC.ECONOMY_SEDAN.overdue_hourly_rate");
    await page.locator('[name="NAIA.PREMIUM_VAN.overdue_hourly_rate"]').focus();
    await page.keyboard.press("Tab");
    const reviewButton = page.getByRole("button", { name: "Review new rates" });
    await expect(reviewButton).toBeFocused();

    // A client error moves focus to the summary.
    await page.locator(QC_DAILY).fill("0");
    await reviewButton.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".admin-error-summary")).toBeFocused();

    // Fix it and open the dialog: Tab cycles its two buttons, Escape goes back.
    await page.locator(QC_DAILY).fill("1600.00");
    await pickDate(page, DATE_LABEL, "2026-12-20");
    await reviewButton.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Schedule these rates?" });
    const back = dialog.getByRole("button", { name: "Go back" });
    const send = dialog.getByRole("button", { name: "Schedule rates" });
    await expect(back).toBeFocused();
    await send.scrollIntoViewIfNeeded();
    await expect(send).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(send).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(back).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(reviewButton).toBeFocused();
  });
}

test("no native date input, and no value in the console, requests or URL", async ({
  page,
}) => {
  const seen: string[] = [];
  page.on("console", (m) => seen.push(m.text()));
  page.on("request", (r) => seen.push(r.url()));
  await openRates(page);
  await expect(page.locator('input[type="date"]')).toHaveCount(0);
  await review(page, "1600.00");
  await confirm(page);
  await expect(
    page.getByRole("heading", {
      name: "Rates scheduled from 20 December 2026",
    }),
  ).toBeVisible();
  expect(seen.filter((s) => s.includes("1600"))).toEqual([]);
  expect(page.url()).not.toContain("1600");
});
