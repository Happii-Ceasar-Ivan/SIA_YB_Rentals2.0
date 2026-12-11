import { expect, test, type Page } from "@playwright/test";
import { makeUsers, MOCK_PASSWORD, MOCK_TOTP } from "../src/api/mock/fixtures";

// Each test gets a fresh browser context, so each one starts from the mock's seed data.
const emailOf = (userId: string) =>
  makeUsers().find((u) => u.user_id === userId)!.email;

async function signIn(page: Page, userId: string, next: string) {
  await page.goto(`/login?next=${next}`);
  await page.getByLabel("Email").fill(emailOf(userId));
  await page.getByLabel("Password").fill(MOCK_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByLabel("6-digit code").fill(MOCK_TOTP);
  await page.getByRole("button", { name: "Sign in" }).click();
}

// Mock hook sign-in keeps the session across a full page load (no password in this file).
async function signInFleetAdmin(page: Page, next = "/fleet-ops/vehicles") {
  await page.goto(
    "/search?branch=QC&start=2027-01-15T09:00&end=2027-01-18T09:00",
  );
  await page.waitForFunction(() => "__ybMock" in window);
  await page.evaluate(() => {
    (
      window as unknown as { __ybMock: { signInAs(id: string): void } }
    ).__ybMock.signInAs("u-fleet-1");
  });
  await page.goto(next);
  await expect(page).toHaveURL(new RegExp(`${next}$`));
}

test("fleet admin signs in to the vehicle list with the fleet navigation", async ({
  page,
}) => {
  await signIn(page, "u-fleet-1", "/fleet-ops/vehicles");
  await expect(page).toHaveURL(/\/fleet-ops\/vehicles$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Vehicles" }),
  ).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Staff" });
  for (const name of ["Vehicles", "PMS", "Damage"])
    await expect(nav.getByRole("link", { name })).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(12);
});

test("PMS board puts 28,000 km in Warning and 30,000 km in Due, blocked", async ({
  page,
}) => {
  await signInFleetAdmin(page, "/fleet-ops/pms");
  const warning = page.getByRole("region", { name: "Warning" });
  await expect(warning.getByRole("link", { name: "YB-0009" })).toBeVisible();
  await expect(warning.getByText("28,000 km")).toBeVisible();
  const due = page.getByRole("region", { name: "Due" });
  await expect(due.getByRole("link", { name: "YB-0012" })).toBeVisible();
  await expect(due.getByText("30,000 km").first()).toBeVisible();
  await expect(due.getByText("Blocked until a PMS is recorded.")).toBeVisible();
});

test("recording a PMS frees YB-0012 and moves it to OK on the board", async ({
  page,
}) => {
  await signInFleetAdmin(page);
  await page.goto("/fleet-ops/vehicles/12/maintenance");
  await expect(page.getByText("In maintenance")).toBeVisible();
  await expect(page.getByText("Due", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Record PMS" }).click();
  await expect(page.getByText(/vehicle Available/)).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(1);

  await page.goto("/fleet-ops/pms");
  const ok = page.getByRole("region", { name: "OK" });
  await expect(ok.getByRole("link", { name: "YB-0012" })).toBeVisible();
});

test("adding a vehicle opens it; a repeated plate is refused", async ({
  page,
}) => {
  await signInFleetAdmin(page);
  await page.goto("/fleet-ops/vehicles/new");
  await page.getByLabel("Plate", { exact: true }).fill("YB-0013");
  await page.getByLabel("Class").selectOption({ label: "Family SUV" });
  await page
    .getByLabel("Branch")
    .selectOption({ label: "Makati Business District" });
  await page.getByRole("button", { name: "Add vehicle" }).click();
  await expect(page).toHaveURL(/\/fleet-ops\/vehicles\/13$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "YB-0013",
  );

  await page.goto("/fleet-ops/vehicles/new");
  await page.getByLabel("Plate", { exact: true }).fill("YB-0001");
  await page.getByLabel("Class").selectOption({ label: "Family SUV" });
  await page.getByLabel("Branch").selectOption({ label: "PUPQC Campus Hub" });
  await page.getByRole("button", { name: "Add vehicle" }).click();
  await expect(
    page.locator('[role="alert"]:not(#__next-route-announcer__)'),
  ).toContainText("This plate is already in the fleet.");
});

test("edit a vehicle: odometer refusal, move with confirm, retire with confirm", async ({
  page,
}) => {
  await signInFleetAdmin(page);
  await page.goto("/fleet-ops/vehicles/1");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(
    "YB-0001",
  );

  await page.getByLabel("New odometer reading").fill("100");
  await page.getByRole("button", { name: "Save odometer" }).click();
  await expect(
    page.locator('[role="alert"]:not(#__next-route-announcer__)'),
  ).toContainText("Check the highlighted fields.");
  await expect(page.getByText("lower than the current odometer")).toBeVisible();

  await page
    .getByLabel("New branch")
    .selectOption({ label: "Makati Business District" });
  await page.getByRole("button", { name: "Move vehicle" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Confirm move" })
    .click();
  await expect(
    page.getByText("Moved to Makati Business District."),
  ).toBeVisible();

  const retire = page.getByRole("button", { name: "Retire vehicle" });
  await retire.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(retire).toBeFocused();

  await retire.click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Retire vehicle" })
    .click();
  await expect(page.getByText("YB-0001 is now Retired.")).toBeVisible();
});

test("branch staff cannot open the fleet screens", async ({ page }) => {
  // Mock hook sign-in keeps the session across a full page load.
  await page.goto(
    "/search?branch=QC&start=2027-01-15T09:00&end=2027-01-18T09:00",
  );
  await page.waitForFunction(() => "__ybMock" in window);
  await page.evaluate(() => {
    (
      window as unknown as { __ybMock: { signInAs(id: string): void } }
    ).__ybMock.signInAs("u-staff-1");
  });
  await page.goto("/fleet-ops/vehicles");
  await expect(page).toHaveURL(/\/staff$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Vehicles" }),
  ).toHaveCount(0);
});

test("damage page lists reports with filters and an empty state", async ({
  page,
}) => {
  await signInFleetAdmin(page, "/fleet-ops/damage");
  await expect(
    page.getByRole("heading", { level: 1, name: "Damage reports" }),
  ).toBeVisible();
  await expect(page.getByLabel("Severity")).toBeVisible();
  await expect(page.getByLabel("Branch")).toBeVisible();
  await expect(page.getByText("No damage reports match.")).toBeVisible();
  await expect(page.getByText("reports shown")).toHaveCount(0);
  await page.getByLabel("Severity").selectOption("SEVERE");
  await expect(page.getByText("No damage reports match.")).toBeVisible();
});

test("filters and plate links take keyboard focus with a visible outline", async ({
  page,
}) => {
  await signInFleetAdmin(page);
  await expect(page.locator("tbody tr")).toHaveCount(12);
  const outline = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((el) => getComputedStyle(el).outlineStyle);

  await page.getByLabel("Branch").focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Plate contains")).toBeFocused();
  expect(await outline("#fo-plate")).not.toBe("none");

  await page.keyboard.press("Tab"); // the scrollable table region is a tab stop
  await page.keyboard.press("Tab");
  const firstPlate = page.locator("tbody tr a").first();
  await expect(firstPlate).toBeFocused();
  expect(await outline("tbody tr a")).not.toBe("none");
});
