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

test("the FAQ filters by keyboard and announces the count", async ({
  page,
}) => {
  await page.goto("/faq");
  const search = page.getByRole("searchbox", { name: "Search questions" });
  await expect(search).toBeVisible();
  await search.focus();
  await page.keyboard.type("licence");
  await expect(page.getByRole("status").first()).toHaveText(
    /Showing 2 of 12 questions/,
  );
  await expect(page.locator("details.faq-item:visible")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("status").first()).toHaveText(/12 questions/);
});

test("/faq#<id> opens that item", async ({ page }) => {
  await page.goto("/faq#how-do-i-pay");
  const item = page.locator("#how-do-i-pay");
  await expect(item).toHaveAttribute("open", "");
  await expect(item).toBeInViewport();
});

test("the ladder numbers show and end lit after scrolling", async ({
  page,
}) => {
  await page.goto("/rates#late-returns");
  const row = page.locator(".ladder-row", { hasText: "Family SUV" });
  await expect(
    row.getByRole("img", { name: "300", exact: true }).first(),
  ).toBeVisible();
  await expect(
    row.getByRole("img", { name: "1,800", exact: true }),
  ).toBeVisible();
  await page.locator(".ladder").scrollIntoViewIfNeeded();
  await expect(page.locator(".ladder .lit-numeral")).toHaveCount(18);
  await expect(page.locator(".ladder .lit-numeral.is-lit")).toHaveCount(18, {
    timeout: 6000,
  });
});

test("the sticky section nav marks the current section", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/rates");
  const nav = page.getByRole("navigation", { name: "Sections on this page" });
  await expect(nav.getByRole("link", { name: "Daily rates" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await page.locator("#payment").scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const el = document.getElementById("payment")!;
    window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 120);
  });
  await expect(nav.getByRole("link", { name: "Payment" })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(nav.locator('[aria-current="true"]')).toHaveCount(1);
  // sticky: still in view after scrolling
  await expect(nav).toBeInViewport();
});

test("privacy marks the current section in its table of contents", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/privacy");
  await page.evaluate(() => {
    const el = document.getElementById("retention")!;
    window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 120);
  });
  const toc = page.getByRole("navigation", { name: "On this page" });
  await expect(
    toc.getByRole("link", { name: /How long we keep it/ }),
  ).toHaveAttribute("aria-current", "true");
});
