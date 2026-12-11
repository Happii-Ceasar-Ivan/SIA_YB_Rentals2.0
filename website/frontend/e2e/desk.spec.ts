import { expect, test } from "@playwright/test";

const PASSWORD = "mock-only-Passw0rd!";
const TOTP = "000000";
const RENTAL_BLOCKED = "00000000-0000-4000-8000-0000000000c2";

async function signInBranchStaff(page: import("@playwright/test").Page) {
  await page.goto("/login?next=/desk");
  await page.getByLabel("Email").fill("carla.santos@example.test");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByLabel("6-digit code").fill(TOTP);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/desk$/);
}

// Mock hook sign-in keeps the session across a full page load.
async function hookSignIn(
  page: import("@playwright/test").Page,
  userId: string,
) {
  await page.goto(
    "/search?branch=QC&start=2027-01-15T09:00&end=2027-01-18T09:00",
  );
  await page.waitForFunction(() => "__ybMock" in window);
  await page.evaluate((id) => {
    (
      window as unknown as { __ybMock: { signInAs(id: string): void } }
    ).__ybMock.signInAs(id);
  }, userId);
}
test("branch staff can open Today and the branch licence queue", async ({
  page,
}) => {
  await signInBranchStaff(page);
  await expect(
    page.getByRole("heading", { level: 1, name: "Today at MKT" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Licence queue" }).click();
  await expect(page).toHaveURL(/\/desk\/licences$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Licence queue" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "No pending licences" }),
  ).toBeVisible();
});

test("release submits completed photos and shows the server checklist", async ({
  page,
}) => {
  await signInBranchStaff(page);
  await page.goto(`/desk/release/${RENTAL_BLOCKED}`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Release vehicle" }),
  ).toBeVisible();

  const photo = {
    name: "vehicle.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]),
  };
  for (const label of [
    "Front photo",
    "Rear photo",
    "Left photo",
    "Right photo",
  ])
    await page.getByLabel(label).setInputFiles(photo);
  await page.getByRole("button", { name: "Release vehicle" }).click();

  await expect(page.getByText(/licence must be verified/i)).toBeVisible();
  await expect(page.getByText(/invoice must be paid/i)).toBeVisible();
});

const PICKUP_READY = "00000000-0000-4000-8000-0000000000a1";

test("branch staff finds a booking by reference and opens it", async ({
  page,
}) => {
  await signInBranchStaff(page);
  await page.getByRole("link", { name: "Find booking" }).click();
  await expect(page).toHaveURL(/\/desk\/find$/);
  await page.getByLabel("Reference, plate or name").fill(PICKUP_READY);
  await page.getByLabel("Reference, plate or name").press("Enter");
  await expect(page.getByRole("table")).toBeVisible();
  await page.getByRole("button", { name: /^Open booking / }).click();
  await expect(page).toHaveURL(/\/desk\/(release|return)\//);
});

test("search term never reaches the URL, storage or console", async ({
  page,
}) => {
  const consoleTexts: string[] = [];
  page.on("console", (message) => consoleTexts.push(message.text()));
  await hookSignIn(page, "u-staff-1");
  await page.goto("/desk/find");
  const input = page.getByLabel("Reference, plate or name");
  await expect(input).toBeVisible({ timeout: 30_000 });
  const snapshot = () =>
    page.evaluate(() => ({
      l: { ...localStorage } as Record<string, string>,
      s: { ...sessionStorage } as Record<string, string>,
    }));
  const before = await snapshot();

  await input.fill("Santos");
  await input.press("Enter");
  await expect(page.locator("p.sr-only[role=status]")).toContainText(/found/);
  await input.fill("Zzzq");
  await input.press("Enter");
  await expect(page.getByText(/No bookings match/)).toBeVisible();

  const after = await snapshot();
  for (const area of ["l", "s"] as const) {
    for (const [key, value] of Object.entries(after[area])) {
      if (before[area][key] === value) continue;
      expect(`${key} ${value}`).not.toMatch(/Santos|Zzzq/);
    }
  }
  expect(page.url()).not.toMatch(/Santos|Zzzq/);
  const state = await page.evaluate(() => JSON.stringify(history.state));
  expect(state).not.toMatch(/Santos|Zzzq/);
  expect(consoleTexts.join("\n")).not.toMatch(/Santos|Zzzq/);

  await page.goto("/desk");
  await page.goBack();
  await expect(page.getByLabel("Reference, plate or name")).toHaveValue("");
});

test("MKT staff cannot see a QC-only booking", async ({ page }) => {
  await page.goto(
    "/search?branch=QC&start=2027-01-15T09:00&end=2027-01-18T09:00",
  );
  await page.waitForFunction(() => "__ybMock" in window);
  await page.evaluate(async () => {
    const hooks = (
      window as unknown as {
        __ybMock: {
          signInAs(id: string): void;
          createHold(id: string, trip: object): Promise<unknown>;
        };
      }
    ).__ybMock;
    await hooks.createHold("u-cust-1", {
      vehicle_id: 1, // YB-0001 is at QC
      start: "2027-01-15T09:00:00+08:00",
      end: "2027-01-18T09:00:00+08:00",
    });
  });
  await page.evaluate(() =>
    (
      window as unknown as { __ybMock: { signInAs(id: string): void } }
    ).__ybMock.signInAs("u-staff-1"),
  );
  await page.goto("/desk/find");
  const input = page.getByLabel("Reference, plate or name");
  await expect(input).toBeVisible({ timeout: 30_000 });
  await input.fill("YB-0001");
  await input.press("Enter");
  await expect(page.locator("p.sr-only[role=status]")).toHaveText(
    "No bookings found",
  );
  await expect(page.getByText("YB-0001", { exact: true })).toHaveCount(0);
});

test("/desk/find as fleet admin redirects to /staff", async ({ page }) => {
  await hookSignIn(page, "u-fleet-1");
  await page.goto("/desk/find");
  await expect(page).toHaveURL(/\/staff$/, { timeout: 30_000 });
});
