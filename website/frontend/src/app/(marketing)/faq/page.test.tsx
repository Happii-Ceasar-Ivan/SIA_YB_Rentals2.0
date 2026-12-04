import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import FaqPage from "./page";

describe("FAQ page", () => {
  it("has 8 to 12 questions as details/summary", () => {
    const { container } = render(<FaqPage />);
    const n = container.querySelectorAll("details > summary").length;
    expect(n).toBeGreaterThanOrEqual(8);
    expect(n).toBeLessThanOrEqual(12);
  });

  it("links money answers to the rates page", () => {
    render(<FaqPage />);
    expect(
      screen.getByRole("link", { name: "late return ladder" }),
    ).toHaveAttribute("href", "/rates#late-returns");
  });
});
