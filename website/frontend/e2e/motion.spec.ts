import { expect, test, type Page } from "@playwright/test";

const SHOTS = ".cache/shots/motion";
const SIZES = [1440, 390];

async function scrollThrough(page: Page) {
  const h = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y <= h; y += 300) {
    await page.evaluate((top) => window.scrollTo(0, top), y);
    await page.waitForTimeout(60);
  }
}

test.describe("motion on", () => {
  test.use({ reducedMotion: "no-preference" });

  test("fleet blocks end visible, in place, with no layout shift", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      (window as unknown as { __cls: number }).__cls = 0;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          const ls = e as PerformanceEntry & {
            value: number;
            hadRecentInput: boolean;
          };
          if (!ls.hadRecentInput)
            (window as unknown as { __cls: number }).__cls += ls.value;
        }
      }).observe({ type: "layout-shift", buffered: true });
    });
    await page.goto("/fleet");
    const blocks = page.locator("article.fleet-class");
    await expect(blocks).toHaveCount(3);
    // Layout position (ignores transforms) must not change through the animation.
    const tops = () =>
      blocks.evaluateAll((els) =>
        els.map((e) => [
          (e as HTMLElement).offsetTop,
          (e as HTMLElement).offsetHeight,
        ]),
      );
    // The data-load swap (placeholder to real blocks) is not motion: count shifts after it.
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      (window as unknown as { __cls: number }).__cls = 0;
    });
    const before = await tops();
    await scrollThrough(page);
    await page.waitForTimeout(1500);
    for (let i = 0; i < 3; i++) {
      await blocks.nth(i).scrollIntoViewIfNeeded();
      await expect(blocks.nth(i)).toHaveCSS("opacity", "1");
    }
    expect(await tops()).toEqual(before);
    expect(
      await page.evaluate(() => (window as unknown as { __cls: number }).__cls),
    ).toBeLessThan(0.01);
  });

  test("branch plates end with no transform", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/branches");
    const plates = page.locator(".branch-plate");
    await expect(plates).toHaveCount(3);
    await scrollThrough(page);
    await page.waitForTimeout(1500);
    for (let i = 0; i < 3; i++) {
      await expect(plates.nth(i)).toHaveCSS("transform", "none");
      await expect(plates.nth(i)).toBeVisible();
    }
  });

  test("home plates and panels end at rest", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator("a.hm-plate")).toHaveCount(3);
    await page.waitForTimeout(2000);
    for (const sel of [".hm-plates li", ".hm-pylon .hm-enter"]) {
      for (const el of await page.locator(sel).all()) {
        await expect(el).toHaveCSS("transform", "none");
      }
    }
    await expect(page.getByRole("heading", { level: 1 })).toHaveCSS(
      "opacity",
      "1",
    );
  });

  for (const width of SIZES) {
    test(`screenshots at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto("/");
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${SHOTS}/home-hero-mid-${width}.png` });
      await page.waitForTimeout(1800);
      await page.screenshot({ path: `${SHOTS}/home-hero-end-${width}.png` });
      await page.locator(".hm-strip").scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollBy(0, 200));
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${SHOTS}/strip-mid-${width}.png` });
      await page.waitForTimeout(2200);
      await page.screenshot({ path: `${SHOTS}/strip-end-${width}.png` });
      await page.goto("/fleet");
      await page.locator("article.fleet-class").first().waitFor();
      await page.evaluate(() => window.scrollTo(0, 200));
      await page.waitForTimeout(350);
      await page.screenshot({ path: `${SHOTS}/fleet-mid-${width}.png` });
      await page.waitForTimeout(1500);
      await page.screenshot({ path: `${SHOTS}/fleet-end-${width}.png` });
      await page.goto("/branches");
      await page.locator("article.branch").first().waitFor();
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${SHOTS}/branches-mid-${width}.png` });
      await page.waitForTimeout(1500);
      await page.screenshot({ path: `${SHOTS}/branches-end-${width}.png` });
    });
  }
});

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("nothing is hidden or displaced on Home, Fleet and Branches", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/fleet");
    const blocks = page.locator("article.fleet-class");
    await expect(blocks).toHaveCount(3);
    for (let i = 0; i < 3; i++) {
      await expect(blocks.nth(i)).toHaveCSS("opacity", "1");
      await expect(blocks.nth(i)).toHaveCSS("transform", "none");
      await expect(blocks.nth(i).locator(".car")).toHaveCSS(
        "transform",
        "none",
      );
    }
    await page.goto("/branches");
    await expect(page.locator(".branch-plate")).toHaveCount(3);
    for (const el of await page.locator(".branch-plate").all()) {
      await expect(el).toHaveCSS("transform", "none");
    }
    await page.goto("/");
    await expect(page.locator("a.hm-plate")).toHaveCount(3);
    for (const sel of [
      ".hm-plates li",
      ".hm-pylon .hm-enter",
      ".hm-lane figure",
    ]) {
      for (const el of await page.locator(sel).all()) {
        await expect(el).toHaveCSS("transform", "none");
      }
    }
  });
});
