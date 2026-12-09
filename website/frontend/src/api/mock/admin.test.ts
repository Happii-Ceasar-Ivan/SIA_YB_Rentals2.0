import { beforeEach, describe, expect, it } from "vitest";
import { ApiProblem, createApiClient } from "../client";
import { createMockTransport, resetMockState } from "./index";

const NOW = Date.parse("2026-12-04T09:00:00+08:00");
const transport = createMockTransport();
let token: string | null = null;
const api = createApiClient({ transport, getAccessToken: () => token });
const as = (userId: string | null) => {
  token = userId ? `mock.${userId}` : null;
};

async function statusOf(p: Promise<unknown>): Promise<number> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ApiProblem) return e.status;
    throw e;
  }
  return 200;
}

const ID = "u-staff-1";
const calls = {
  listAudit: () => api.listAudit(),
  listStaffUsers: () => api.listStaffUsers(),
  createStaffUser: () =>
    api.createStaffUser({
      email: "x@example.test",
      name: "X",
      role: "it_admin",
    }),
  updateStaffUser: () => api.updateStaffUser(ID, { disabled: true }),
  resetStaffPassword: () => api.resetStaffPassword(ID),
  resetStaffTotp: () => api.resetStaffTotp(ID),
};

beforeEach(() => {
  resetMockState({ now: NOW });
  as(null);
});

describe("admin mock: roles", () => {
  it.each(["u-cust-1", "u-staff-1"])("%s gets 403 on all six", async (id) => {
    as(id);
    for (const [name, fn] of Object.entries(calls))
      expect([name, await statusOf(fn())]).toEqual([name, 403]);
  });

  it("owner_admin may read the audit log but not manage users", async () => {
    as("u-owner-1");
    expect((await api.listAudit()).items.length).toBeGreaterThan(1);
    for (const name of [
      "listStaffUsers",
      "createStaffUser",
      "updateStaffUser",
      "resetStaffPassword",
      "resetStaffTotp",
    ] as const)
      expect([name, await statusOf(calls[name]())]).toEqual([name, 403]);
  });
});

describe("admin mock: staff accounts", () => {
  it("seeds audit rows from at least two services", async () => {
    as("u-it-1");
    const page = await api.listAudit();
    expect(new Set(page.items.map((i) => i.service)).size).toBeGreaterThan(1);
    expect((await api.listAudit({ service: "fleet" })).items).toHaveLength(1);
  });

  it("create, patch and disable each add an audit entry", async () => {
    as("u-it-1");
    const c = await api.createStaffUser({
      email: "New.Desk@example.test",
      name: "New Desk",
      role: "branch_staff",
      branch: "QC",
    });
    expect(c).toMatchObject({ setup_link_sent: true, mfa_enabled: false });
    expect(JSON.stringify(c)).not.toMatch(/password/i);

    await api.updateStaffUser(c.id, { branch: "NAIA" });
    const off = await api.updateStaffUser(c.id, { disabled: true });
    expect(off).toMatchObject({ branch: "NAIA", disabled: true });

    const log = await api.listAudit({ entity: "user", entity_id: c.id });
    expect(log.total).toBe(3);
    expect(log.items.map((i) => i.action).sort()).toEqual([
      "user.create",
      "user.disable",
      "user.update",
    ]);
    expect(JSON.stringify(log)).not.toMatch(/password|token|setup_link/i);
    // an unchanged patch is 200 and not audited
    await api.updateStaffUser(c.id, { disabled: true });
    expect((await api.listAudit({ entity_id: c.id })).total).toBe(3);
  });

  it("refuses a duplicate email with 409, customers included", async () => {
    as("u-it-1");
    expect(
      await statusOf(
        api.createStaffUser({
          email: "carla.santos@example.test",
          name: "Dup",
          role: "fleet_admin",
        }),
      ),
    ).toBe(409);
    expect(
      await statusOf(
        api.createStaffUser({
          email: "ana.reyes@example.test",
          name: "Dup",
          role: "fleet_admin",
        }),
      ),
    ).toBe(409);
  });

  it("enforces the branch rule with 422", async () => {
    as("u-it-1");
    expect(
      await statusOf(
        api.createStaffUser({
          email: "a@example.test",
          name: "A",
          role: "branch_staff",
        }),
      ),
    ).toBe(422);
    expect(
      await statusOf(
        api.createStaffUser({
          email: "b@example.test",
          name: "B",
          role: "fleet_admin",
          branch: "QC",
        }),
      ),
    ).toBe(422);
  });

  it("the two resets queue a link, clear TOTP and are audited", async () => {
    as("u-it-1");
    expect(await api.resetStaffPassword("u-staff-1")).toEqual({
      setup_link_sent: true,
    });
    await api.resetStaffTotp("u-staff-1");
    const users = await api.listStaffUsers({ q: "carla" });
    expect(users.items[0].mfa_enabled).toBe(false);
    const actions = (await api.listAudit({ action: "user.reset" })).items.map(
      (i) => i.action,
    );
    expect(actions.sort()).toEqual(["user.reset_password", "user.reset_totp"]);
    // own account is refused
    expect(await statusOf(api.resetStaffPassword("u-it-1"))).toBe(409);
  });

  it("protects owner_admin, customers and the last IT admin", async () => {
    as("u-it-1");
    expect(
      await statusOf(api.updateStaffUser("u-owner-1", { disabled: true })),
    ).toBe(403);
    expect(
      await statusOf(api.updateStaffUser("u-cust-1", { disabled: true })),
    ).toBe(404);
    expect(
      await statusOf(api.updateStaffUser("u-it-1", { disabled: true })),
    ).toBe(409);
    expect(await statusOf(api.updateStaffUser("u-staff-1", {}))).toBe(422);
  });
});
