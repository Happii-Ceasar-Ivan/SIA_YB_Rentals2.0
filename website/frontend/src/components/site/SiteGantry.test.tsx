import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SiteGantry } from "./SiteGantry";

const pathname = vi.hoisted(() => ({ value: "/fleet" }));
vi.mock("next/navigation", () => ({ usePathname: () => pathname.value }));

describe("SiteGantry", () => {
  beforeEach(() => {
    pathname.value = "/fleet";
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
