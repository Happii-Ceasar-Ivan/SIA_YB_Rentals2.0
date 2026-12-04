import { render, screen } from "@testing-library/react";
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
});
