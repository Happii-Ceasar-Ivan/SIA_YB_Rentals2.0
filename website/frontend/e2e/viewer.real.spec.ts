import { expect, request, test } from "@playwright/test";

// 3D viewer against the real stack. Needs F3_API_ORIGIN (like authorization.real.spec.ts) and
// the dev server started with mocks off: `playwright test -c playwright.real.config.ts`.
const API = process.env.F3_API_ORIGIN ?? "http://127.0.0.1:8080";

test.describe("3D viewer (real stack)", () => {
  test.skip(
    !process.env.F3_API_ORIGIN,
    "Needs the real stack: set F3_API_ORIGIN to run it.",
  );
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Fleet: a class dialog lists its 30 real sample cars, and a chip switches the model", async ({
    page,
  }) => {
    await page.goto("/fleet");
    await page
      .getByRole("button", { name: "Expand 3D view of Family SUV" })
      .click();
    const dialog = page.getByRole("dialog", { name: "Family SUV in 3D" });
    await expect(
      dialog.getByRole("button", { name: /^YB-\d{4} · / }),
    ).toHaveCount(30);
    await page.waitForFunction(
      () =>
        (document.querySelector("model-viewer") as { loaded?: boolean } | null)
          ?.loaded === true,
      undefined,
      { timeout: 30_000 },
    );
    const src = await page.locator("model-viewer").getAttribute("src");
    const other = dialog
      .getByRole("button", { name: /^YB-\d{4} · / })
      .filter({ has: page.locator("xpath=self::*[@aria-pressed='false']") });
    await other.last().click();
    await expect(page.locator("model-viewer")).toHaveAttribute("src", /\.glb$/);
    expect(src).toMatch(/^\/models\/cars\/suv-/);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("Car page: View in 3D for a free car with a look", async ({ page }) => {
    const start = new Date(Date.now() + 30 * 24 * 3600 * 1000);
    const day = (d: Date) => d.toISOString().slice(0, 10);
    const end = new Date(start.getTime() + 2 * 24 * 3600 * 1000);
    const api = await request.newContext({ baseURL: API });
    const res = await api.get(
      `/api/v1/vehicles/availability?start=${day(start)}T09:00:00%2B08:00&end=${day(end)}T09:00:00%2B08:00`,
    );
    expect(res.status()).toBe(200);
    const body = (await res.json()) as {
      vehicles: { id: number; plate: string; look_code: string | null }[];
    };
    const car = body.vehicles.find((v) => v.look_code);
    expect(car, "a free car with a look").toBeTruthy();
    await page.goto(
      `/cars/${car!.id}?branch=QC&start=${day(start)}T09:00&end=${day(end)}T09:00`,
    );
    await page.getByRole("button", { name: "View in 3D" }).click();
    await expect(page.locator("model-viewer")).toHaveAttribute(
      "src",
      `/models/cars/${car!.look_code}.glb`,
    );
    await expect(page.locator(".cv-plate")).toContainText(car!.plate);
  });
});
