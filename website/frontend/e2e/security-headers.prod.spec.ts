import { expect, test, type Page } from "@playwright/test";

// Production build only (prod project): CSP nonce, static security headers, no-store on HTML.

const SEARCH = "/search?branch=QC&start=2027-01-15T09:00&end=2027-01-18T09:00";
const TRIP = {
  vehicle_id: 1,
  start: "2027-01-15T09:00:00+08:00",
  end: "2027-01-18T09:00:00+08:00",
};

type Hook = Record<string, (...a: unknown[]) => unknown>;

/** Records CSP violations (events and console messages) for this page. */
function watchViolations(page: Page): string[] {
  const seen: string[] = [];
  page.on("console", (m) => {
    if (m.text().includes("Content Security Policy")) seen.push(m.text());
  });
  void page.addInitScript(() => {
    (window as unknown as { __cspViolations: string[] }).__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) =>
      (window as unknown as { __cspViolations: string[] }).__cspViolations.push(
        `${e.violatedDirective} ${e.blockedURI}`,
      ),
    );
  });
  return seen;
}

async function violations(page: Page, consoleSeen: string[]) {
  const ev = await page.evaluate(
    () =>
      (window as unknown as { __cspViolations?: string[] }).__cspViolations ??
      [],
  );
  return [...ev, ...consoleSeen];
}

async function signIn(page: Page, id: string) {
  await page.goto(SEARCH);
  await page.waitForFunction(() => "__ybMock" in window);
  await page.evaluate(
    (u) => (window as unknown as { __ybMock: Hook }).__ybMock.signInAs(u),
    id,
  );
}

const PUBLIC_ROUTES = [
  "/",
  "/fleet",
  "/branches",
  "/privacy",
  "/login",
  SEARCH,
  "/offline",
];

for (const route of PUBLIC_ROUTES) {
  test(`CSP on ${route}: nonce, frame-ancestors, no violation`, async ({
    page,
  }) => {
    const seen = watchViolations(page);
    const res = await page.goto(route);
    const csp = res!.headers()["content-security-policy"];
    expect(csp).toContain("'nonce-");
    expect(csp).toContain("frame-ancestors 'none'");
    await page.waitForLoadState("networkidle");
    expect(await violations(page, seen)).toEqual([]);
  });
}

for (const [route, user] of [
  ["/account", "u-cust-1"],
  ["/desk", "u-staff-1"],
] as const) {
  test(`CSP and no-store on signed-in ${route}`, async ({ page }) => {
    const seen = watchViolations(page);
    await signIn(page, user);
    const res = await page.goto(route);
    const h = res!.headers();
    expect(h["content-security-policy"]).toContain("'nonce-");
    expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(h["cache-control"]).toContain("no-store");
    await page.waitForLoadState("networkidle");
    expect(await violations(page, seen)).toEqual([]);
  });
}

test("/account/bookings HTML is no-store", async ({ page }) => {
  const res = await page.goto("/account/bookings");
  expect(res!.headers()["cache-control"]).toContain("no-store");
});

test("/mock-gateway/<token> reached through the pay flow: CSP, no violation", async ({
  page,
}) => {
  const seen = watchViolations(page);
  await signIn(page, "u-cust-1");
  const hold = await page.evaluate(async (trip) => {
    const m = (window as unknown as { __ybMock: Hook }).__ybMock;
    m.setConfirmDelay(0);
    return (await m.createHold("u-cust-1", trip)) as {
      reservation_id: string;
      invoice_id: string;
    };
  }, TRIP);
  await page.goto(`/book/pay/${hold.reservation_id}`);
  await page.getByRole("button", { name: /^Pay PHP/ }).click();
  await expect(page).toHaveURL(new RegExp(`/mock-gateway/${hold.invoice_id}$`));
  await expect(page.getByRole("button", { name: "Pay (test)" })).toBeVisible();
  expect(await violations(page, seen)).toEqual([]);
  const res = await page.reload();
  expect(res!.headers()["content-security-policy"]).toContain("'nonce-");
});

test("two loads carry different nonces", async ({ page }) => {
  const nonce = async () => {
    const res = await page.goto("/");
    return /'nonce-([^']+)'/.exec(
      res!.headers()["content-security-policy"],
    )![1];
  };
  expect(await nonce()).not.toBe(await nonce());
});

test("/branches map iframe loads without a violation", async ({ page }) => {
  const seen = watchViolations(page);
  await page.goto("/branches");
  await page
    .getByRole("button", { name: "Show map of Makati Business District" })
    .click();
  await expect(
    page.getByTitle("Map of Makati Business District"),
  ).toBeVisible();
  await page.waitForTimeout(1000);
  expect(await violations(page, seen)).toEqual([]);
});

test("home hero (GSAP) is visible under CSP", async ({ page }) => {
  const seen = watchViolations(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await page.waitForTimeout(1500);
  expect(await violations(page, seen)).toEqual([]);
});

test("service worker registers under CSP", async ({ page }) => {
  await page.goto("/");
  const scope = await page.evaluate(
    async () => (await navigator.serviceWorker.ready).scope,
  );
  expect(scope).toContain("localhost:3100");
});

for (const route of ["/", "/account"]) {
  test(`static security headers on ${route}`, async ({ page }) => {
    const h = (await page.goto(route))!.headers();
    expect(h["strict-transport-security"]).toBe(
      "max-age=31536000; includeSubDomains",
    );
    expect(h["permissions-policy"]).toContain("camera=()");
    expect(h["cross-origin-opener-policy"]).toBe("same-origin");
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  });
}
