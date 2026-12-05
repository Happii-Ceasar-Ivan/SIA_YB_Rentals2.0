import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import TermsPage from "./page";

describe("Terms page", () => {
  it("links to the late return rule", () => {
    render(<TermsPage />);
    expect(
      screen.getByRole("link", { name: "late return ladder" }),
    ).toHaveAttribute("href", "/rates#late-returns");
    expect(screen.getAllByText(/not a real contract/).length).toBeGreaterThan(
      0,
    );
  });

  it("has an at-a-glance panel and a last updated plate", () => {
    render(<TermsPage />);
    const glance = screen
      .getByRole("heading", { name: "At a glance" })
      .closest("section")!;
    expect(
      within(glance).getAllByRole("listitem").length,
    ).toBeGreaterThanOrEqual(4);
    expect(screen.getByText("5 December 2026")).toBeInTheDocument();
  });

  it("links every section from the table of contents", () => {
    const { container } = render(<TermsPage />);
    const nav = screen.getByRole("navigation", { name: "On this page" });
    const sections = container.querySelectorAll(".sign-panel");
    expect(sections.length).toBe(8);
    for (const s of sections) {
      expect(nav.querySelector(`a[href="#${s.id}"]`)).not.toBeNull();
    }
  });
});
