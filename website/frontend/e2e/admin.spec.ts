import { expect, test, type Page } from "@playwright/test";

// Each test gets a fresh browser context, so each one starts from the mock's seed data.
// Sign-in goes through the mock hook: no password appears in this file.
type MockHooks = {
  signInAs(id: string): void;
  requests(): { method: string; path: string }[];
};

async function signInAs(page: Page, id: string) {
  await page.goto(
    "/search?branch=QC&start=2027-01-15T09:00&end=2027-01-18T09:00",
  );
  await page.waitForFunction(() => "__ybMock" in window);
  await page.evaluate((who) => {
    (window as unknown as { __ybMock: MockHooks }).__ybMock.signInAs(who);
  }, id);
}

test("it_admin creates a user, changes the role, disables it and sees the audit entries", async ({
  page,
}) => {
  await signInAs(page, "u-it-1");
  await page.goto("/admin/users");
  await expect(
    page.getByRole("heading", { level: 1, name: "Staff accounts" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Add staff account" }).click();
  const form = page.getByRole("form", { name: "Add staff account" });
  await form.getByLabel("Email").fill("new.desk@example.test");
  await form.getByLabel("Name").fill("New Desk");
  await form.getByLabel("Role").selectOption({ label: "Branch staff" });
  await form.getByLabel("Branch").selectOption("QC");
  await form.getByRole("button", { name: "Create account" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Create an account for New Desk?",
  });
  await dialog.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Account created for New Desk.")).toBeVisible();

  await page.getByLabel("Name or email").fill("New Desk");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await page.getByRole("button", { name: "Manage New Desk" }).click();
  const panel = page.getByRole("region", { name: "New Desk" });
  await panel.getByLabel("Role").selectOption({ label: "Fleet admin" });
  await panel.getByRole("button", { name: "Save access" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Change access" })
    .click();
  await expect(
    page.getByText("Saved. New Desk: Fleet admin, no branch, active."),
  ).toBeVisible();

  await panel.getByRole("button", { name: "Disable account" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Disable account" })
    .click();
  await expect(
    page.getByText("Saved. New Desk: Fleet admin, no branch, disabled."),
  ).toBeVisible();

  await page.getByRole("link", { name: "Audit log" }).click();
  await page.getByLabel("Action starts with").fill("user.");
  await page.getByRole("button", { name: "Apply filters" }).click();
  for (const action of ["user.create", "user.update", "user.disable"])
    await expect(
      page.getByRole("cell", { name: action, exact: true }),
    ).toBeVisible();
  expect(page.url()).not.toContain("@");
});

test("it_admin is refused by the server, shown inline", async ({ page }) => {
  await signInAs(page, "u-it-1");
  await page.goto("/admin/users");
  await page.getByRole("button", { name: "Manage Felix Ong" }).click();
  await page
    .getByRole("region", { name: "Felix Ong" })
    .getByRole("button", { name: "Disable account" })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Disable account" })
    .click();
  await expect(
    page.getByRole("alert").filter({
      hasText: "The server refused this change.",
    }),
  ).toBeVisible();
});

test("DLQ replay needs a confirm and shows the server's answer", async ({
  page,
}) => {
  await signInAs(page, "u-it-1");
  await page.goto("/admin/dlq");
  const row = page.getByRole("row", { name: /rental\.booking\.q\.dlq/ });
  await expect(row).toContainText("2");
  await page
    .getByRole("button", { name: "View messages in rental.booking.q.dlq" })
    .click();
  await page
    .getByRole("button", { name: /^Replay message / })
    .first()
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Cancel" })
    .click();
  const sent = await page.evaluate(() =>
    (window as unknown as { __ybMock: MockHooks }).__ybMock
      .requests()
      .map((r) => `${r.method} ${r.path}`),
  );
  expect(sent.some((r) => r.includes("/replay"))).toBe(false);

  await page
    .getByRole("button", { name: /^Replay message / })
    .first()
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Replay message" })
    .click();
  await expect(
    page.getByText(/went back to rental\.booking\.q\./),
  ).toBeVisible();
  await expect(
    page.getByRole("row", { name: /rental\.booking\.q\.dlq/ }),
  ).toContainText("1");
});

test("audit filters use our picker", async ({ page }) => {
  await signInAs(page, "u-it-1");
  await page.goto("/admin/audit");
  await expect(
    page.getByRole("heading", { level: 1, name: "Audit log" }),
  ).toBeVisible();
  await expect(page.locator('input[type="date"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^From/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^To/ })).toBeVisible();
});

test("rates are read only", async ({ page }) => {
  await signInAs(page, "u-it-1");
  await page.goto("/admin/rates");
  await expect(
    page.getByRole("heading", { level: 1, name: "Rate card" }),
  ).toBeVisible();
  await expect(page.getByText("to be set").first()).toBeVisible();
  await expect(
    page.locator("main").locator("input, select, textarea"),
  ).toHaveCount(0);
});

for (const id of ["u-cust-1", "u-staff-1", "u-fleet-1", "u-owner-1"]) {
  test(`${id} is kept out of /admin`, async ({ page }) => {
    await signInAs(page, id);
    for (const [path, heading] of [
      ["/admin/users", "Staff accounts"],
      ["/admin/audit", "Audit log"],
    ]) {
      await page.goto(path);
      await expect(page).not.toHaveURL(/\/admin/, { timeout: 10_000 });
      await expect(page.getByRole("heading", { name: heading })).toHaveCount(0);
    }
  });
}

test("a signed-out visitor is sent to sign in", async ({ page }) => {
  await page.goto("/admin/dlq");
  await expect(page).toHaveURL(/\/login\?next=%2Fadmin%2Fusers/, {
    timeout: 10_000,
  });
});
