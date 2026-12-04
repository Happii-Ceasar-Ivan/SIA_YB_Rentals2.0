import { expect, test } from "@playwright/test";

const SIZES = [
  { name: "390", width: 390, height: 844 },
  { name: "1440", width: 1440, height: 900 },
];

for (const size of SIZES) {
  test.describe(`at ${size.name}px`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("/fleet loads with mock rates, no horizontal scroll", async ({
      page,
    }) => {
      await page.goto("/fleet");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByRole("img", { name: "1,500" })).toBeVisible();
      await expect(page.getByRole("img", { name: "3,500" })).toBeVisible();
      await expect(page.getByRole("img", { name: "Family SUV" })).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });

    test("/branches loads with mock branches, no horizontal scroll", async ({
      page,
    }) => {
      await page.goto("/branches");
      await expect(
        page.getByRole("heading", {
          level: 2,
          name: "Makati Business District",
        }),
      ).toBeVisible();
      await expect(page.locator("iframe")).toHaveCount(0);
      await page
        .getByRole("button", { name: "Show map of Makati Business District" })
        .click();
      await expect(
        page.getByTitle("Map of Makati Business District"),
      ).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  });
}

test("the gantry marks the current page", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/fleet");
  await expect(page.locator('a[aria-current="page"]')).toHaveText("Fleet");
  await page.goto("/branches");
  await expect(page.locator('a[aria-current="page"]')).toHaveText("Branches");
});
