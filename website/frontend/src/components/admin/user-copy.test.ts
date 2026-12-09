import { describe, expect, it } from "vitest";
import {
  accessPatch,
  confirmCopy,
  personName,
  resultText,
  roleLabel,
} from "./user-copy";

const carla = { name: "Carla Santos", email: "carla@example.test" };

describe("accessPatch", () => {
  it("sends only the role when it changes to a role without a branch", () => {
    expect(
      accessPatch(
        { role: "branch_staff", branch: "MKT" },
        "fleet_admin",
        "MKT",
      ),
    ).toEqual({ patch: { role: "fleet_admin" } });
  });
  it("sends role and branch when it becomes branch staff", () => {
    expect(
      accessPatch({ role: "fleet_admin", branch: null }, "branch_staff", "QC"),
    ).toEqual({ patch: { role: "branch_staff", branch: "QC" } });
  });
  it("asks for a branch when it becomes branch staff without one", () => {
    expect(
      accessPatch({ role: "fleet_admin", branch: null }, "branch_staff", ""),
    ).toEqual({ error: "Choose a branch for branch staff." });
  });
  it("sends only the branch when the branch changes", () => {
    expect(
      accessPatch(
        { role: "branch_staff", branch: "MKT" },
        "branch_staff",
        "QC",
      ),
    ).toEqual({ patch: { branch: "QC" } });
  });
  it("returns null when nothing changed", () => {
    expect(
      accessPatch(
        { role: "branch_staff", branch: "MKT" },
        "branch_staff",
        "MKT",
      ),
    ).toBeNull();
    expect(
      accessPatch({ role: "it_admin", branch: null }, "it_admin", ""),
    ).toBeNull();
  });
});

describe("confirmCopy", () => {
  it("names the person and the sign-out for disable", () => {
    const c = confirmCopy("disable", carla);
    expect(c.title).toBe("Disable Carla Santos?");
    expect(c.body).toContain("signed out on every device");
    expect(c.confirmLabel).toBe("Disable account");
  });
  it("does not talk about signing out for enable", () => {
    expect(confirmCopy("enable", carla).body).not.toContain("signed out");
  });
  it("describes the new access", () => {
    const c = confirmCopy("access", carla, {
      role: "branch_staff",
      branch: "QC",
    });
    expect(c.body).toContain("Branch staff, branch QC");
  });
  it("describes a create", () => {
    const c = confirmCopy("create", carla, { role: "fleet_admin" });
    expect(c.title).toBe("Create an account for Carla Santos?");
    expect(c.body).toContain("carla@example.test");
    expect(c.body).toContain("Fleet admin");
    expect(c.body).toContain("works once, for 24 hours");
  });
  it("names the message and queue for replay", () => {
    const c = confirmCopy("replay", null, { messageId: "m1", queue: "x.dlq" });
    expect(c.title).toBe("Replay this message?");
    expect(c.body).toContain("m1");
    expect(c.body).toContain("x.dlq");
  });
});

describe("personName and roleLabel", () => {
  it("falls back to the email", () => {
    expect(personName({ name: null, email: "a@example.test" })).toBe(
      "a@example.test",
    );
    expect(personName(carla)).toBe("Carla Santos");
  });
  it("labels roles in plain words", () => {
    expect(roleLabel("it_admin")).toBe("IT admin");
    expect(roleLabel("branch_staff")).toBe("Branch staff");
  });
});

describe("resultText", () => {
  it("writes the replay result from the server's answer", () => {
    expect(
      resultText("replay", null, {
        replayed: true,
        message_id: "m1",
        queue: "rental.booking.q",
      }),
    ).toBe("Replayed. Message m1 went back to rental.booking.q.");
    expect(resultText("replay", null, {})).toBe(
      "The server did not confirm the replay.",
    );
  });
  it("writes the saved line from the response", () => {
    expect(
      resultText("disable", carla, {
        role: "branch_staff",
        branch: "MKT",
        disabled: true,
      }),
    ).toBe("Saved. Carla Santos: Branch staff, MKT, disabled.");
    expect(
      resultText("access", carla, {
        role: "fleet_admin",
        branch: null,
        disabled: false,
      }),
    ).toBe("Saved. Carla Santos: Fleet admin, no branch, active.");
  });
  it("writes the create and reset results", () => {
    expect(
      resultText("create", null, { name: "New Desk", setup_link_sent: true }),
    ).toBe(
      "Account created for New Desk. A setup link was sent to their email.",
    );
    expect(
      resultText("create", null, { name: "New Desk", setup_link_sent: false }),
    ).toContain("no setup link was sent");
    expect(resultText("reset_totp", carla, { setup_link_sent: true })).toBe(
      "Done. A setup link was sent to Carla Santos's email.",
    );
    expect(
      resultText("reset_password", carla, { setup_link_sent: false }),
    ).toBe("The server accepted the reset but says no setup link was sent.");
  });
});
