import { readFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { MOCK_PASSWORD } from "../src/api/mock/fixtures";

const CUSTOMER = "u-cust-1";
const WRONG = "E2e-Wrong-5521!";
const NEW_PASSWORD = "E2e-Delete-9917!";
const TRIP = {
  vehicle_id: 1,
  start: "2027-01-15T09:00:00+08:00",
  end: "2027-01-18T09:00:00+08:00",
};

type MockHooks = {
  signInAs(id: string): void;
  createHold(id: string, trip: typeof TRIP): Promise<unknown>;
};

/** Sign in through the mock hook, then open /account. */
async function openAccount(page: Page, hold = false) {
  await page.goto(
    "/search?branch=QC&start=2027-01-15T09:00&end=2027-01-18T09:00",
  );
  await page.waitForFunction(() => "__ybMock" in window);
  await page.evaluate(
    async ([customer, trip, withHold]) => {
      const hooks = (window as unknown as { __ybMock: MockHooks }).__ybMock;
      hooks.signInAs(customer as string);
      if (withHold)
        await hooks.createHold(customer as string, trip as typeof TRIP);
    },
    [CUSTOMER, TRIP, hold] as const,
  );
  await page.goto("/account");
  await expect(
    page.getByRole("heading", { name: "Delete your account" }),
  ).toBeVisible();
}

/** Collect console text and request URLs so a typed secret can be searched for. */
function watch(page: Page) {
  const seen: string[] = [];
  page.on("console", (m) => seen.push(m.text()));
  page.on("request", (r) => seen.push(r.url()));
  return seen;
}

async function storageText(page: Page, skipKey?: string): Promise<string> {
  return page.evaluate((skip) => {
    const out: string[] = [];
    for (const store of [window.localStorage, window.sessionStorage])
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i)!;
        if (k !== skip) out.push(k, store.getItem(k) ?? "");
      }
    return out.join("\n");
  }, skipKey);
}

async function fillDelete(page: Page, password: string) {
  await page.getByLabel("Type DELETE to confirm").fill("DELETE");
  await page.getByLabel("Your password").fill(password);
  await page.getByRole("button", { name: "Delete my account" }).click();
  await page.getByRole("button", { name: "Yes, delete my account" }).click();
}

async function tabTo(page: Page, target: Locator) {
  for (let i = 0; i < 60; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached the element");
}

test("customer downloads their data", async ({ page }) => {
  await openAccount(page);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download my data" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^yb-data-export-\d{8}\.json$/);
  const path = await file.path();
  const json = JSON.parse(readFileSync(path, "utf8")) as {
    format_version: number;
  };
  expect(json.format_version).toBe(1);
  await expect(page.getByText(/your file is downloaded/i)).toBeVisible();
});

test("wrong password keeps the account and clears the field", async ({
  page,
}) => {
  const seen = watch(page);
  await openAccount(page);
  await fillDelete(page, WRONG);
  await expect(
    page.getByText("That password is not correct. Nothing was deleted."),
  ).toBeVisible();
  await expect(page.getByLabel("Your password")).toHaveValue("");
  expect(seen.join("\n")).not.toContain(WRONG);
  expect(page.url()).not.toContain(WRONG);
  expect(await storageText(page)).not.toContain(WRONG);
});

test("open booking blocks deletion with plain reasons", async ({ page }) => {
  await openAccount(page, true);
  await fillDelete(page, MOCK_PASSWORD);
  const alert = page.locator(".problem");
  await expect(alert).toContainText("You can't delete your account yet.");
  await expect(alert).toContainText("An upcoming or active booking.");
  await expect(alert).toContainText("An unpaid invoice or a refund");
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByRole("heading", { name: "Profile" })).toBeVisible();
});

test("deletion with the right password signs out and shows the summary", async ({
  page,
}) => {
  // The seeded customers have open bookings, so a brand-new account does the deleting.
  const seen = watch(page);
  await page.goto("/signup?next=/account");
  await page.getByLabel("Full name").fill("Nina Dela Cruz");
  await page.getByLabel("Email").fill(`gone.${Date.now()}@example.test`);
  await page.getByLabel("Mobile number").fill("09171234567");
  await page.getByLabel("Password").fill(NEW_PASSWORD);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(
    page.getByRole("heading", { name: "Delete your account" }),
  ).toBeVisible();
  await fillDelete(page, NEW_PASSWORD);
  await expect(page).toHaveURL(/\/account\/deleted$/, { timeout: 20_000 });
  await expect(
    page.getByRole("heading", { level: 1, name: "Your account is deleted" }),
  ).toBeVisible();
  await page.goto("/account");
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
  expect(seen.join("\n")).not.toContain(NEW_PASSWORD);
  expect(page.url()).not.toContain(NEW_PASSWORD);
  expect(await storageText(page, "yb.mock.state.v1")).not.toContain(
    NEW_PASSWORD,
  );
});

test("privacy actions work by keyboard alone", async ({ page }) => {
  await openAccount(page);
  await tabTo(page, page.getByRole("button", { name: "Download my data" }));
  await tabTo(page, page.getByLabel("Type DELETE to confirm"));
  await page.keyboard.type("DELETE");
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Your password")).toBeFocused();
  await page.keyboard.type(WRONG);
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "Delete my account" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  const keep = page.getByRole("button", { name: "Keep my account" });
  const yes = page.getByRole("button", { name: "Yes, delete my account" });
  await expect(keep).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(yes).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(keep).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
