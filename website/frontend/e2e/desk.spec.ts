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
