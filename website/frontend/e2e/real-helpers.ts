import { expect, request, type Page } from "@playwright/test";
import { createHmac, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";

// Helpers for e2e/uc.real.spec.ts (real stack). Passwords, tokens and TOTP secrets live
// only in memory: never logged, never written to disk.

export const API = process.env.F3_API_ORIGIN ?? "http://127.0.0.1:8080";
export const MAILPIT = "http://127.0.0.1:8025";
const STACK_DIR = "D:\\SIA-YBRENTALS 2.0\\website";

// Valid 1x1 PNG.
export const PNG = {
  name: "photo.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
};

export const randomPassword = () =>
  `${randomBytes(12).toString("base64url")}-9Zq`;

function b32decode(s: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of s.replace(/=+$/, "").replace(/\s/g, "").toUpperCase())
    bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8)
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

const stepNow = () => Math.floor(Date.now() / 30_000);

/** RFC 6238, SHA-1, 30 s, 6 digits. */
export function totpAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", b32decode(secret)).update(counter).digest();
  const o = h[h.length - 1] & 15;
  const n = (h.readUInt32BE(o) & 0x7fffffff) % 1_000_000;
  return String(n).padStart(6, "0");
}

export interface Staff {
  email: string;
  password: string;
  secret: string;
  lastStep: number;
}

/** A code for a step not yet used by this account (the server rejects a replay). */
export async function freshCode(staff: Staff, page: Page): Promise<string> {
  for (let i = 0; i < 40 && stepNow() <= staff.lastStep; i++)
    await page.waitForTimeout(1000);
  const step = stepNow();
  staff.lastStep = step;
  return totpAt(staff.secret, step);
}

/** Creates a staff account with the customer service CLI, then enrols MFA over the API. */
export async function createStaff(
  role: "branch_staff" | "fleet_admin" | "owner_admin" | "it_admin",
  branch?: string,
): Promise<Staff> {
  const email = `f6e2e.${role}.${Date.now()}.${randomBytes(2).toString("hex")}@example.com`;
  const password = randomPassword();
  const args = [
    "compose",
    "exec",
    "-T",
    "customer",
    "python",
    "-m",
    "customer.admin",
    "create-staff",
    "--email",
    email,
    "--name",
    `F6 E2E ${role}`,
    "--mobile",
    "09171234567",
    "--role",
    role,
    ...(branch ? ["--branch", branch] : []),
  ];
  try {
    execFileSync("docker", args, {
      cwd: STACK_DIR,
      input: `${password}\n`,
      stdio: ["pipe", "ignore", "ignore"],
      timeout: 60_000,
    });
  } catch {
    throw new Error(`create-staff failed for role ${role}`);
  }

  const api = await request.newContext({ baseURL: API });
  try {
    const login = await api.post("/api/v1/auth/login", {
      data: { email, password },
    });
    expect(login.status(), `${role} first login`).toBe(200);
    const body = await login.json();
    expect(body.mfa_setup_required, `${role} needs MFA setup`).toBe(true);
    const auth = { Authorization: `Bearer ${body.setup_token as string}` };
    const enroll = await api.post("/api/v1/auth/mfa/enroll", { headers: auth });
    expect(enroll.status(), `${role} mfa enroll`).toBe(200);
    const secret = (await enroll.json()).secret as string;
    const step = stepNow();
    const confirm = await api.post("/api/v1/auth/mfa/confirm", {
      headers: auth,
      data: { totp: totpAt(secret, step) },
    });
    expect(confirm.status(), `${role} mfa confirm`).toBe(200);
    return { email, password, secret, lastStep: step };
  } finally {
    await api.dispose();
  }
}

/** Real /login UI for an MFA-enrolled staff account: password, then the code box. */
export async function staffLogin(page: Page, staff: Staff, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Email").fill(staff.email);
  await page.getByLabel("Password").fill(staff.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  const code = page.getByLabel("6-digit code");
  await expect(code).toBeVisible({ timeout: 15_000 });
  await code.fill(await freshCode(staff, page));
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(new RegExp(`${next.replace(/\//g, "\\/")}$`), {
    timeout: 30_000,
  });
}

/** Any visible alert except Next's empty route announcer. */
export const alerts = (page: Page) =>
  page.locator('[role="alert"]:not(#__next-route-announcer__)');
