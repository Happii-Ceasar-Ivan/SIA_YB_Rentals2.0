import { expect, test } from "@playwright/test";
import { dayName, pickDateTime, pickerButton } from "./pick-datetime";

const WHEN = "start=2027-01-15T09:00&end=2027-01-18T09:00";

for (const size of [
  { name: "390", width: 390, height: 844 },
  { name: "1440", width: 1440, height: 900 },
]) {
  test.describe(`at ${size.name}px`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("results board shows the server's rates and a Reserve link per row", async ({
      page,
    }) => {
      await page.goto(`/search?branch=QC&${WHEN}`);
      const reserve = page.getByRole("link", { name: /^Reserve YB-/ });
      await expect(reserve.first()).toBeVisible();
      const n = await reserve.count();
      expect(n).toBeGreaterThan(0);
      await expect(page.locator(".bk-board .lit-numeral.is-lit")).toHaveCount(
        n,
      );
      await expect(reserve.first()).toHaveAttribute(
        "href",
        /^\/cars\/\d+\?branch=QC&start=2027-01-15T09%3A00&end=2027-01-18T09%3A00$/,
      );
      // Steps column: Car is the current step.
      await expect(
        page
          .getByRole("list", { name: "Booking steps" })
          .getByRole("listitem")
          .first(),
      ).toHaveAttribute("aria-current", "step");
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });

    test("empty state offers other branches and keeps the search filled", async ({
      page,
    }) => {
      await page.goto(`/search?branch=MKT&class=PREMIUM_VAN&${WHEN}`);
      await expect(
        page.getByText(
          "No free cars for these dates at Makati Business District.",
        ),
      ).toBeVisible();
      await expect(pickerButton(page, "Pick-up date and time")).toContainText(
        "Fri 15 Jan 2027, 9:00 AM",
      );
      await expect(page.getByLabel("Vehicle class")).toHaveValue("PREMIUM_VAN");
      await page.getByRole("link", { name: "Try any class" }).click();
      await expect(page).toHaveURL(/\/search\?branch=MKT&start=/);
      await expect(
        page.getByRole("link", { name: /^Reserve YB-/ }).first(),
      ).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  });
}

test("changing the form updates the URL and the board; Back restores it", async ({
  page,
}) => {
  await page.goto(`/search?branch=QC&${WHEN}`);
  await expect(
    page.getByRole("link", { name: /^Reserve YB-/ }).first(),
  ).toBeVisible();
  await page.getByLabel("Pick-up branch").selectOption("NAIA");
  await page.getByRole("button", { name: "Find a car" }).click();
  await expect(page).toHaveURL(/branch=NAIA/);
  const cells = page.locator(".bk-board tbody td.bk-col-branch");
  await expect(cells.first()).toHaveText("NAIA Terminal 3 Office");
  await page.goBack();
  await expect(page.getByLabel("Pick-up branch")).toHaveValue("QC");
});

test("a hand-edited URL with return before pick-up is refused without searching", async ({
  page,
}) => {
  await page.goto(
    "/search?branch=QC&start=2027-01-18T09:00&end=2027-01-15T09:00",
  );
  await page.waitForLoadState("networkidle"); // wait for hydration
  await page.getByRole("button", { name: "Find a car" }).click();
  await expect(
    page.getByText("Return time must be after the pick-up time."),
  ).toBeVisible();
});

test("picking dates by clicking puts them in the URL", async ({ page }) => {
  await page.goto("/search?branch=QC");
  await page.waitForLoadState("networkidle");
  await expect(
    page.getByText(/Choose your pick-up and return dates/),
  ).toBeVisible();
  await pickDateTime(page, "Pick-up date and time", "2027-01-15T09:00");
  await pickDateTime(page, "Return date and time", "2027-01-18T13:30");
  await expect(pickerButton(page, "Return date and time")).toContainText(
    "Mon 18 Jan 2027, 1:30 PM",
  );
  await page.getByRole("button", { name: "Find a car" }).click();
  await expect(page).toHaveURL(
    /\/search\?branch=QC&start=2027-01-15T09%3A00&end=2027-01-18T13%3A30/,
  );
  await expect(
    page.getByRole("link", { name: /^Reserve YB-/ }).first(),
  ).toBeVisible();
});

test("return days before pick-up are disabled; moving pick-up later moves return", async ({
  page,
}) => {
  await page.goto(`/search?branch=QC&${WHEN}`);
  await page.waitForLoadState("networkidle");
  await pickerButton(page, "Return date and time").click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("button", { name: dayName("2027-01-14") }),
  ).toHaveAttribute("aria-disabled", "true");
  await expect(
    dialog.getByRole("button", { name: dayName("2027-01-19") }),
  ).not.toHaveAttribute("aria-disabled");
  await page.keyboard.press("Escape");
  await pickDateTime(page, "Pick-up date and time", "2027-01-20T09:00");
  await expect(pickerButton(page, "Return date and time")).toContainText(
    "Thu 21 Jan 2027, 9:00 AM",
  );
});

test("keyboard: arrows move days, Escape closes and returns focus", async ({
  page,
}) => {
  await page.goto(`/search?branch=QC&${WHEN}`);
  await page.waitForLoadState("networkidle");
  const trigger = pickerButton(page, "Pick-up date and time");
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("button", { name: dayName("2027-01-15") }),
  ).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(
    dialog.getByRole("button", { name: dayName("2027-01-16") }),
  ).toBeFocused();
  await page.keyboard.press("PageDown");
  await expect(
    dialog.getByRole("button", { name: dayName("2027-02-16") }),
  ).toBeFocused();
  const ring = await dialog
    .getByRole("button", { name: dayName("2027-02-16") })
    .evaluate((el) => getComputedStyle(el).outlineStyle);
  expect(ring).not.toBe("none");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("at 390px the popover fits the screen with 44px targets", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/search?branch=QC&${WHEN}`);
  await page.waitForLoadState("networkidle");
  await pickerButton(page, "Return date and time").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  const day = await dialog
    .getByRole("button", { name: dayName("2027-01-19") })
    .boundingBox();
  // 44px targets; layout rounding gave 43.99994 once, so allow a tenth of a pixel.
  expect(day!.height).toBeGreaterThanOrEqual(43.9);
  expect(day!.width).toBeGreaterThanOrEqual(43.9);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test("keyboard: Reserve link shows a focus ring", async ({ page }) => {
  await page.goto(`/search?branch=QC&${WHEN}`);
  const first = page.getByRole("link", { name: /^Reserve YB-/ }).first();
  await first.focus();
  await expect(first).toBeFocused();
  const outline = await first.evaluate(
    (el) => getComputedStyle(el).outlineStyle,
  );
  expect(outline).not.toBe("none");
});
