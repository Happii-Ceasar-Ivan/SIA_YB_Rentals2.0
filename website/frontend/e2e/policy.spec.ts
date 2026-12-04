import { expect, test } from "@playwright/test";

const PAGES = ["/rates", "/faq", "/privacy", "/terms"];

for (const width of [390, 1440]) {
  for (const path of PAGES) {
    test(`${path} loads at ${width} without horizontal scroll`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
}

test("a FAQ item opens with the keyboard", async ({ page }) => {
  await page.goto("/faq");
  const summary = page.locator("details > summary").first();
  await summary.focus();
  await expect(page.locator("details").first()).not.toHaveAttribute("open", "");
  await page.keyboard.press("Enter");
  await expect(page.locator("details").first()).toHaveAttribute("open", "");
});

test("the ladder numbers show", async ({ page }) => {
  await page.goto("/rates#late-returns");
  const row = page.locator(".ladder-row", { hasText: "Family SUV" });
  await expect(
    row.getByRole("img", { name: "300", exact: true }).first(),
  ).toBeVisible();
  await expect(
    row.getByRole("img", { name: "1,800", exact: true }),
  ).toBeVisible();
});
