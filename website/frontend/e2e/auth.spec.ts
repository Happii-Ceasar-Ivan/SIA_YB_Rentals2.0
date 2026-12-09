import { expect, test } from "@playwright/test";
import { pickDate } from "./pick-datetime";

// Runs on the in-page mock (NEXT_PUBLIC_USE_MOCKS default). Mock state lives in page
// memory: a full reload ends anonymous (docs/f2-session-api.md), so every flow here
// moves with in-app navigation only. These are mock-only credentials from the fixtures.
const PASSWORD = "mock-only-Passw0rd!";
const TOTP = "000000";

const steps = (page: import("@playwright/test").Page) =>
  page.getByRole("list", { name: "Booking steps" });

async function signIn(
  page: import("@playwright/test").Page,
  email: string,
  password = PASSWORD,
) {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test("sign in goes to next, default /search", async ({ page }) => {
  await page.goto("/login");
  await expect(steps(page)).toHaveCount(0);
  await signIn(page, "ana.reyes@example.test");
  await expect(page).toHaveURL(/\/search$/);
});

test("an open-redirect next is ignored", async ({ page }) => {
  await page.goto("/login?next=//evil.example");
  await signIn(page, "ana.reyes@example.test");
  await expect(page).toHaveURL(/localhost:3000\/search$/);
});

test("wrong password gives one plain message", async ({ page }) => {
  await page.goto("/login");
  await signIn(page, "ana.reyes@example.test", "not-the-password");
  await expect(page.locator(".problem")).toContainText(
    "Wrong email or password.",
  );
  await expect(page).toHaveURL(/\/login$/);
});

test("staff asked for a code: the field appears, then they sign in", async ({
  page,
}) => {
  await page.goto("/login?next=/desk");
  await signIn(page, "carla.santos@example.test");
  const code = page.getByLabel("6-digit code");
  await expect(code).toBeFocused();
  await code.fill(TOTP);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/desk$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Today at MKT" }),
  ).toBeVisible();
});

test("first-time staff sign-in enrolls MFA locally, then opens the staff shell", async ({
  page,
}) => {
  await page.goto("/login");
  await signIn(page, "gina.lopez@example.test");
  await expect(
    page.getByRole("heading", { name: "Set up staff sign-in" }),
  ).toBeVisible();
  await expect(
    page.getByRole("img", { name: "Authenticator setup QR code" }),
  ).toBeVisible();
  await expect(page.getByText("MOCKSECRETBASE32")).toBeVisible();
  await page.getByLabel("6-digit code").fill(TOTP);
  await page.getByRole("button", { name: "Confirm setup" }).click();
  await expect(page).toHaveURL(/\/desk$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Today at QC" }),
  ).toBeVisible();
});

test("sign-up inside the booking, then licence upload, then continue", async ({
  page,
}) => {
  await page.goto("/signup?next=/book/licence");
  await expect(steps(page).getByRole("listitem").nth(1)).toHaveAttribute(
    "aria-current",
    "step",
  );
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByLabel("Full name")).toBeFocused();
  await expect(
    page.getByText("Tick the box to accept the privacy notice."),
  ).toBeVisible();

  const email = `new.${Date.now()}@example.test`;
  await page.getByLabel("Full name").fill("Nina Dela Cruz");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Mobile number").fill("09171234567");
  await page.getByLabel("Password").fill("twelve-chars-ok");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page).toHaveURL(/\/book\/licence$/);
  await page.getByRole("button", { name: "Upload now" }).click();
  await page.getByLabel(/Photo of the licence/).setInputFiles({
    name: "front.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]),
  });
  await page.getByLabel("Licence number").fill("D01-23-000777");
  await pickDate(page, "Expiry date", "2031-05-01");
  await page.getByRole("button", { name: "Upload licence" }).click();
  await expect(page.getByText("Pending")).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/\/book\/review$/);
});

test("an email that already has an account is told in plain words", async ({
  page,
}) => {
  await page.goto("/signup");
  await page.getByLabel("Full name").fill("Ana Reyes");
  await page.getByLabel("Email").fill("ana.reyes@example.test");
  await page.getByLabel("Mobile number").fill("09171234567");
  await page.getByLabel("Password").fill("twelve-chars-ok");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.locator(".problem")).toContainText(
    "That email already has an account.",
  );
});

test("a guest on /book/licence is sent to sign in and back", async ({
  page,
}) => {
  await page.goto("/book/licence?next=/book/review");
  await expect(page).toHaveURL(/\/login\?next=/);
  await signIn(page, "ben.cruz@example.test");
  await expect(page).toHaveURL(/\/book\/licence\?next=%2Fbook%2Freview$/);
  await page.getByRole("button", { name: "Later" }).click();
  await expect(page).toHaveURL(/\/book\/review$/);
});

test("no horizontal scroll at 390px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/signup?next=/book/licence");
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
