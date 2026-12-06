import { expect, test } from "@playwright/test";

const WHEN = "start=2027-01-15T09:00&end=2027-01-18T09:00";

test.describe("vehicle detail and quote (mock)", () => {
  for (const size of [
    { name: "390", width: 390, height: 844 },
    { name: "1440", width: 1440, height: 900 },
  ]) {
    test(`from the results board to a server quote at ${size.name}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.goto(`/search?branch=QC&${WHEN}`);
      await page
        .getByRole("link", { name: /^Reserve YB-/ })
        .first()
        .click();
      // First visit to /cars/[id] compiles it in `next dev`; under parallel load that
      // can pass the default 5 s (the flaky 390px run), so these two wait longer.
      await expect(page).toHaveURL(/\/cars\/\d+\?branch=QC&start=/, {
        timeout: 30_000,
      });
      await expect(page.getByText(/^Rental, \d+ days?$/)).toBeVisible({
        timeout: 30_000,
      });
      await expect(
        page
          .getByRole("list", { name: "Booking steps" })
          .getByRole("listitem")
          .first(),
      ).toHaveAttribute("aria-current", "step");
      await expect(
        page.locator(".vd-quote .lit-numeral.is-lit").first(),
      ).toBeVisible();
      // anonymous: Reserve carries the review screen through sign-in
      const reserve = page.getByRole("link", { name: "Reserve" });
      await expect(reserve).toHaveAttribute(
        "href",
        /^\/login\?next=%2Fbook%2Freview/,
      );
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }

  test("a refresh keeps the state", async ({ page }) => {
    await page.goto(`/cars/1?branch=QC&${WHEN}`);
    await expect(page.getByText(/^Rental, \d+ days?$/)).toBeVisible();
    await page.reload();
    await expect(page.getByText(/^Rental, \d+ days?$/)).toBeVisible();
  });

  test("a cross-branch return shows the drop-off as 'To be set'", async ({
    page,
  }) => {
    await page.goto(`/cars/1?branch=QC&return_branch=MKT&${WHEN}`);
    await expect(page.getByText("To be set")).toBeVisible();
    await expect(page.getByText("Total so far")).toBeVisible();
  });

  test("missing dates give a plain message and a link to search", async ({
    page,
  }) => {
    await page.goto("/cars/1?branch=QC");
    await expect(
      page.getByText("We need your pick-up and return dates."),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Go to search" }),
    ).toHaveAttribute("href", "/search?branch=QC");
  });
});
