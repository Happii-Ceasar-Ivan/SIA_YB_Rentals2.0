import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SiteGantry } from "./SiteGantry";

const pathname = vi.hoisted(() => ({ value: "/fleet" }));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
const h = vi.hoisted(() => ({
  status: "anonymous" as "unknown" | "anonymous" | "authenticated",
  user: null as { role: "customer" | "branch_staff" } | null,
  signOut: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => pathname.value,
  useRouter: () => router,
}));
vi.mock("@/api/session/useSession", () => ({ useSession: () => h }));

describe("SiteGantry", () => {
  beforeEach(() => {
    pathname.value = "/fleet";
    h.status = "anonymous";
    h.user = null;
    h.signOut.mockReset();
    router.replace.mockReset();
  });

  it("links the brand to home and marks the current page", () => {
    render(<SiteGantry />);
    expect(screen.getByRole("link", { name: /YB Rental/ })).toHaveAttribute(
      "href",
      "/",
    );
    expect(screen.getByRole("link", { name: "Fleet" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "Rates" })).not.toHaveAttribute(
      "aria-current",
    );
  });

  it("marks a nested route as current", () => {
    pathname.value = "/fleet/vios";
    render(<SiteGantry />);
    expect(screen.getByRole("link", { name: "Fleet" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("shows customer account and sign-out actions when authenticated", async () => {
    h.status = "authenticated";
    h.user = { role: "customer" };
    h.signOut.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<SiteGantry />);
    expect(screen.getByRole("link", { name: "Account" })).toHaveAttribute(
      "href",
      "/account",
    );
    expect(
      screen.queryByRole("link", { name: "Log in" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/login"));
  });

  it("keeps a failed customer sign-out retryable", async () => {
    h.status = "authenticated";
    h.user = { role: "customer" };
    h.signOut
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(undefined);
    const user = userEvent.setup();
    render(<SiteGantry />);
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /couldn't confirm sign-out/i,
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/login"));
  });

  it("shows the staff workspace for authenticated staff", () => {
    h.status = "authenticated";
    h.user = { role: "branch_staff" };
    render(<SiteGantry />);
    expect(
      screen.getByRole("link", { name: "Staff workspace" }),
    ).toHaveAttribute("href", "/staff");
    expect(
      screen.queryByRole("link", { name: "Log in" }),
    ).not.toBeInTheDocument();
  });

  it("toggles the menu, closes on Escape and returns focus to the button", async () => {
    const user = userEvent.setup();
    render(<SiteGantry />);
    const button = screen.getByRole("button", { name: "Menu" });
    expect(button).toHaveAttribute("aria-controls", "gantry-links");
    expect(button).toHaveAttribute("aria-expanded", "false");
    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("link", { name: "FAQ" }));
    expect(button).toHaveAttribute("aria-expanded", "false");
    await user.click(button);
    await user.tab();
    await user.keyboard("{Escape}");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveFocus();
  });

  it("closes on a click outside the nav, not on a click inside it", async () => {
    const user = userEvent.setup();
    render(
      <>
        <SiteGantry />
        <p>Page text</p>
      </>,
    );
    const button = screen.getByRole("button", { name: "Menu" });
    await user.click(button);
    await user.click(screen.getByRole("list"));
    expect(button).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByText("Page text"));
    expect(button).toHaveAttribute("aria-expanded", "false");
  });
});
