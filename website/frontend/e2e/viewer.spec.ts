import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

// 3D viewer (mock stack). Mock cars: 1-5 sedans, 6-9 SUVs, 10-12 vans; car 7 has no look.
const WHEN = "start=2027-01-15T09:00&end=2027-01-18T09:00";
const SIZES = [
  { name: "390", width: 390, height: 844 },
  { name: "1440", width: 1440, height: 900 },
];

// axe-core comes with eslint-config-next (not a direct dependency of this app).
const axeSource = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");

async function axeViolations(page: Page) {
  await page.evaluate(axeSource);
  return page.evaluate(async () => {
    // @ts-expect-error axe is injected above
    const r = await window.axe.run(document, {
      runOnly: ["wcag2a", "wcag2aa", "wcag21aa"],
    });
    return r.violations.map(
      (v: { id: string; nodes: { target: string[] }[] }) =>
        `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`,
    );
  });
}

const modelLoaded = (page: Page) =>
  page.waitForFunction(
    () =>
      (document.querySelector("model-viewer") as { loaded?: boolean } | null)
        ?.loaded === true,
    undefined,
    { timeout: 30_000 },
  );

// <model-viewer> takes src as a property, not an attribute.
const modelSrc = (page: Page) =>
  page
    .locator("model-viewer")
    .evaluate((el) => (el as unknown as { src: string }).src);

// Headless Chrome draws 3D in software and can block the page for several seconds,
// so checks that wait on the viewer get a longer timeout.
const SLOW = { timeout: 30_000 };
const expectSrc = (page: Page, src: string) =>
  expect.poll(() => modelSrc(page), SLOW).toBe(src);

const noOverflow = async (page: Page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0);

for (const size of SIZES) {
  test.describe(`3D viewer at ${size.name}px`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("Fleet: Expand, load the model, switch chips, Esc returns focus", async ({
      page,
    }) => {
      await page.goto("/fleet");
      const expand = page.getByRole("button", {
        name: "Expand 3D view of Economy Sedan",
      });
      await expect(expand).toBeVisible();
      // the library is not fetched until Expand is clicked
      expect(
        await page.evaluate(() => customElements.get("model-viewer")),
      ).toBeUndefined();
      await expand.click();

      const dialog = page.getByRole("dialog", { name: "Economy Sedan in 3D" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
      await modelLoaded(page);
      await expectSrc(page, "/models/cars/sedan-white-like_new.glb");
      await expect(dialog.locator(".cv-plate")).toContainText("YB-0001");
      await expect(
        dialog.getByText("Sample cars. The car you get may differ."),
      ).toBeVisible();

      await dialog
        .getByRole("button", { name: "YB-0004 · Blue · Rough" })
        .click();
      await expectSrc(page, "/models/cars/sedan-blue-rough.glb");
      await expect(dialog.locator(".cv-plate")).toContainText("YB-0004");
      await modelLoaded(page);

      await noOverflow(page);
      expect(await axeViolations(page)).toEqual([]);

      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(expand).toBeFocused();
    });

    test("Fleet: the arrow keys turn the car and Reset view puts it back", async ({
      page,
    }) => {
      await page.goto("/fleet");
      await page
        .getByRole("button", { name: "Expand 3D view of Family SUV" })
        .click();
      await modelLoaded(page);
      const orbit = () =>
        page.evaluate(
          () =>
            (
              document.querySelector("model-viewer") as unknown as {
                getCameraOrbit(): { theta: number };
              }
            ).getCameraOrbit().theta,
        );
      const start = await orbit();
      // Tab from the Close button reaches the model: focus lives inside the component.
      await page.keyboard.press("Tab");
      for (let i = 0; i < 8; i++) await page.keyboard.press("ArrowLeft");
      await expect.poll(orbit).not.toBeCloseTo(start, 2);
      await page.getByRole("button", { name: "Reset view" }).click();
      await expect.poll(orbit).toBeCloseTo(start, 1);
    });

    test("Car page: View in 3D shows this car's look and plate; a car with no look has no button", async ({
      page,
    }) => {
      test.setTimeout(90_000);
      await page.goto(`/cars/2?branch=QC&${WHEN}`);
      const view = page.getByRole("button", { name: "View in 3D" });
      await expect(view).toBeVisible({ timeout: 30_000 });
      expect(await axeViolations(page)).toEqual([]);
      await view.click();
      const dialog = page.getByRole("dialog", {
        name: "Economy Sedan YB-0002 in 3D",
      });
      await expect(dialog).toBeVisible();
      await modelLoaded(page);
      await expectSrc(page, "/models/cars/sedan-silver-some_wear.glb");
      await expect(dialog.locator(".cv-plate")).toContainText("YB-0002");
      await expect(
        dialog.getByRole("group", { name: "Sample cars" }),
      ).toHaveCount(0);
      await noOverflow(page);
      expect(await axeViolations(page)).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(view).toBeFocused();

      await page.goto(`/cars/7?branch=QC&${WHEN}`);
      await expect(page.getByText(/^Rental, \d+ days?$/)).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.getByText("YB-0007")).toBeVisible();
      await expect(
        page.getByRole("button", { name: "View in 3D" }),
      ).toHaveCount(0);
    });
  });
}

test.describe("3D viewer fallbacks", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a model that fails to load gives a plain message and the page keeps working", async ({
    page,
  }) => {
    await page.route("**/models/cars/*.glb", (route) => route.abort());
    await page.goto("/fleet");
    await page
      .getByRole("button", { name: "Expand 3D view of Premium Van" })
      .click();
    const dialog = page.getByRole("dialog", { name: "Premium Van in 3D" });
    await expect(dialog.getByRole("status")).toContainText(
      "The 3D model did not load.",
    );
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("img", { name: "3,500" })).toBeVisible();
  });

  test("no WebGL: says why", async ({ page }) => {
    await page.addInitScript(() => {
      const real = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        type: string,
        ...rest: unknown[]
      ) {
        if (type.startsWith("webgl") || type === "experimental-webgl")
          return null;
        return (real as (...a: unknown[]) => unknown).call(this, type, ...rest);
      } as typeof real;
    });
    await page.goto("/fleet");
    await page
      .getByRole("button", { name: "Expand 3D view of Economy Sedan" })
      .click();
    await expect(page.getByRole("dialog").getByRole("status")).toContainText(
      "WebGL is off or missing",
    );
    await expect(page.locator("model-viewer")).toHaveCount(0);
  });

  test("reduced motion: no auto-rotate", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/fleet");
    await page
      .getByRole("button", { name: "Expand 3D view of Economy Sedan" })
      .click();
    await modelLoaded(page);
    await expect(page.locator("model-viewer")).not.toHaveAttribute(
      "auto-rotate",
      SLOW,
    );
    await expect(page.locator("model-viewer")).toHaveAttribute(
      "camera-controls",
    );
  });

  test("the model rotates on its own when motion is allowed", async ({
    page,
  }) => {
    await page.goto("/fleet");
    await page
      .getByRole("button", { name: "Expand 3D view of Economy Sedan" })
      .click();
    await expect(page.locator("model-viewer")).toHaveAttribute(
      "auto-rotate",
      "",
      SLOW,
    );
  });
});

test.describe("3D viewer backgrounds", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  for (const [name, file] of [
    ["Economy Sedan", "bg-sedan"],
    ["Family SUV", "bg-suv"],
    ["Premium Van", "bg-van"],
  ]) {
    test(`${name} uses ${file}, also after a chip switch`, async ({ page }) => {
      await page.goto("/fleet");
      await page
        .getByRole("button", { name: `Expand 3D view of ${name}` })
        .click();
      await modelLoaded(page);
      const model = page.locator("model-viewer");
      const url = `/models/backgrounds/${file}.webp`;
      await expect(model).toHaveAttribute("skybox-image", url);
      await expect(model).toHaveAttribute("environment-image", url);
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /^YB-\d{4} · / })
        .last()
        .click();
      await modelLoaded(page);
      await expect(model).toHaveAttribute("skybox-image", url);
    });
  }

  test("a background that fails to load leaves a plain viewer and no error", async ({
    page,
  }) => {
    await page.route("**/models/backgrounds/*.webp", (route) => route.abort());
    await page.goto("/fleet");
    await page
      .getByRole("button", { name: "Expand 3D view of Family SUV" })
      .click();
    await modelLoaded(page);
    const model = page.locator("model-viewer");
    await expect(model).toHaveAttribute("environment-image", "neutral");
    await expect(model).not.toHaveAttribute("skybox-image");
    await expect(page.getByText(/did not load/)).toHaveCount(0);
  });
});
