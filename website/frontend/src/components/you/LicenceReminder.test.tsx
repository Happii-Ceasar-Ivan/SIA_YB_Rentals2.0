import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, type Me } from "@/api";
import { LicenceReminder } from "./LicenceReminder";

const h = vi.hoisted(() => ({ status: "authenticated" as string }));
vi.mock("@/api/session/useSession", () => ({
  useSession: () => ({ status: h.status }),
}));

const meWith = (licence: Me["licence"], role: Me["role"] = "customer"): Me => ({
  user_id: "u",
  email: "a@example.test",
  role,
  branch: null,
  name: null,
  mobile: null,
  address: null,
  mfa_enabled: false,
  licence,
});
const lic = (status: string, reason: string | null = null) => ({
  id: "l",
  status,
  expiry: "2030-01-01",
  reason,
});

beforeEach(() => {
  h.status = "authenticated";
});
afterEach(() => vi.restoreAllMocks());

describe("LicenceReminder", () => {
  it("reminds a customer with no licence, without blocking", async () => {
    vi.spyOn(api, "me").mockResolvedValue(meWith(null));
    render(<LicenceReminder returnTo="/book/review" />);
    const note = await screen.findByRole("status");
    expect(note).toHaveTextContent("Your licence is not uploaded yet.");
    expect(
      screen.getByRole("link", { name: "Upload licence" }),
    ).toHaveAttribute("href", "/book/licence?next=%2Fbook%2Freview");
  });

  it("ignores an unsafe returnTo", async () => {
    vi.spyOn(api, "me").mockResolvedValue(meWith(null));
    render(<LicenceReminder returnTo="//evil.example" />);
    expect(
      await screen.findByRole("link", { name: "Upload licence" }),
    ).toHaveAttribute("href", "/book/licence");
  });

  it("explains a rejected licence with the reason", async () => {
    vi.spyOn(api, "me").mockResolvedValue(
      meWith(lic("REJECTED", "Photo is blurry")),
    );
    render(<LicenceReminder />);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Photo is blurry",
    );
    expect(screen.getByRole("link", { name: "Upload again" })).toBeVisible();
  });

  it.each(["PENDING", "VERIFIED"])(
    "stays quiet for a %s licence",
    async (s) => {
      const me = vi.spyOn(api, "me").mockResolvedValue(meWith(lic(s)));
      const { container } = render(<LicenceReminder />);
      await vi.waitFor(() => expect(me).toHaveBeenCalled());
      await Promise.resolve();
      expect(container).toBeEmptyDOMElement();
    },
  );

  it("stays quiet for guests, staff and failed lookups", async () => {
    h.status = "anonymous";
    const me = vi.spyOn(api, "me").mockResolvedValue(meWith(null));
    const guest = render(<LicenceReminder />);
    expect(guest.container).toBeEmptyDOMElement();
    expect(me).not.toHaveBeenCalled();
    guest.unmount();

    h.status = "authenticated";
    me.mockResolvedValue(meWith(null, "branch_staff"));
    const staff = render(<LicenceReminder />);
    await vi.waitFor(() => expect(me).toHaveBeenCalled());
    await Promise.resolve();
    expect(staff.container).toBeEmptyDOMElement();
    staff.unmount();

    me.mockRejectedValue(new Error("boom"));
    const failed = render(<LicenceReminder />);
    await vi.waitFor(() => expect(me).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect(failed.container).toBeEmptyDOMElement();
  });
});
