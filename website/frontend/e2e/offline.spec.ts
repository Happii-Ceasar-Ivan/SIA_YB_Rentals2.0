import { expect, test } from "@playwright/test";

// FR-WEB-006. The service worker registers only in production builds, so this
// runs in the "prod" Playwright project (next build + next start).
test("offline navigation shows the offline page, /api is not cached", async ({
  page,
  context,
}, testInfo) => {
  test.skip(testInfo.project.name !== "prod", "service worker is prod-only");
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload(); // let the worker control the page
  await context.setOffline(true);
  await page.goto("/fleet").catch(() => {});
  await expect(
    page.getByRole("heading", { name: "You are offline" }),
  ).toBeVisible();
  const cached = await page.evaluate(async () => {
    const keys = await caches.keys();
    const urls: string[] = [];
    for (const k of keys)
      for (const r of await (await caches.open(k)).keys()) urls.push(r.url);
    return urls;
  });
  expect(cached.some((u) => new URL(u).pathname.startsWith("/api/"))).toBe(
    false,
  );
  // The worker caches the offline page and nothing else.
  expect(cached).toHaveLength(1);
  expect(new URL(cached[0]).pathname).toBe("/offline");
  await context.setOffline(false);
});
