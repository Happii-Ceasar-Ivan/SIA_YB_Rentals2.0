import { expect, test } from "@playwright/test";
import { pickDateTime, pickerButton } from "./pick-datetime";

test("home loads with lit rates from the mock", async ({ page }) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { level: 1, name: /rent a car by the day/i }),
  ).toBeVisible();
  for (const rate of ["1,500", "2,500", "3,500"]) {
    await expect(page.getByRole("img", { name: rate })).toBeVisible();
  }
  await expect(page.locator(".lit-numeral.is-lit")).toHaveCount(6);
});

test("search form lands on /search with the chosen values", async ({
  page,
}) => {
  await page.goto("/");
  const pick = page.getByLabel("Pick-up branch");
  await expect(pick.locator("option")).toHaveCount(4); // placeholder + 3 branches
  await pick.selectOption({ label: "Makati Business District" });
  await pickDateTime(page, "Pick-up date and time", "2027-01-15T09:00");
  await pickDateTime(page, "Return date and time", "2027-01-18T09:00");
  await page.getByRole("button", { name: "Find a car" }).click();
  await expect(page).toHaveURL(
    /\/search\?branch=MKT&return_branch=&start=2027-01-15T09%3A00&end=2027-01-18T09%3A00/,
  );
  await expect(page.getByRole("heading", { name: "Search" })).toBeVisible();
  await expect(page.getByLabel("Pick-up branch")).toHaveValue("MKT");
});

test("no dates chosen shows an error and stays on /", async ({ page }) => {
  await page.goto("/");
  const pick = page.getByLabel("Pick-up branch");
  await expect(pick.locator("option")).toHaveCount(4);
  await pick.selectOption({ index: 1 });
  await page.getByRole("button", { name: "Find a car" }).click();
  await expect(page.locator(".hm-field-error")).toContainText(
    "Choose your pick-up and return dates",
  );
  await expect(page).toHaveURL(/localhost:3000\/$/);
});

test("moving pick-up past return moves return one day later", async ({
  page,
}) => {
  await page.goto("/");
  await pickDateTime(page, "Return date and time", "2027-01-15T09:00");
  await pickDateTime(page, "Pick-up date and time", "2027-01-18T09:00");
  await expect(pickerButton(page, "Return date and time")).toContainText(
    "Tue 19 Jan 2027, 9:00 AM",
  );
});

test("no horizontal scroll at 390px wide", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.getByRole("img", { name: "1,500" })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test("road-strip cars drive in from the left when the strip scrolls into view", async ({
  browser,
}) => {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "no-preference",
  });
  const page = await ctx.newPage();
  await page.goto("/");
  const car = page.locator(".hm-lane figure").first();
  const x = () =>
    car.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41);
  // Strip below the fold: the first car waits off to the left (GSAP start state).
  await expect.poll(x).toBeLessThan(-100);
  await car.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, 300));
  await expect.poll(x).toBe(0);
  // All three arrive and stay visible and in place.
  for (const fig of await page.locator(".hm-lane figure").all()) {
    await expect(fig).toBeVisible();
  }
  await ctx.close();
});

test("reduced motion: road-strip cars stand still", async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: "reduce" });
  const page = await ctx.newPage();
  await page.goto("/");
  const x = await page
    .locator(".hm-lane figure")
    .first()
    .evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m41);
  expect(x).toBe(0);
  await page.locator(".hm-strip").scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  const after = await page
    .locator(".hm-lane figure")
    .first()
    .evaluate((el) => getComputedStyle(el).transform);
  expect(after).toBe("none");
  await ctx.close();
});
