import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import PrivacyPage from "./page";

describe("Privacy page", () => {
  it("has rights and contact headings and names RA 10173", () => {
    render(<PrivacyPage />);
    expect(
      screen.getByRole("heading", { name: /Your rights under RA 10173/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Contact" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/RA 10173/).length).toBeGreaterThan(0);
    expect(screen.getByText("5 December 2026")).toBeInTheDocument();
  });

  it("has an at-a-glance panel", () => {
    render(<PrivacyPage />);
    const glance = screen
      .getByRole("heading", { name: "At a glance" })
      .closest("section")!;
    expect(
      within(glance).getAllByRole("listitem").length,
    ).toBeGreaterThanOrEqual(4);
  });

  it("links every section from the table of contents", () => {
    const { container } = render(<PrivacyPage />);
    const nav = screen.getByRole("navigation", { name: "On this page" });
    const sections = container.querySelectorAll(".sign-panel");
    expect(sections.length).toBe(10);
    for (const s of sections) {
      expect(nav.querySelector(`a[href="#${s.id}"]`)).not.toBeNull();
    }
  });
});
