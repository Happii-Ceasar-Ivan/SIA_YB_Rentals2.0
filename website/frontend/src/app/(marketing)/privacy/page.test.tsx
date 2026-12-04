import { render, screen } from "@testing-library/react";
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
});
