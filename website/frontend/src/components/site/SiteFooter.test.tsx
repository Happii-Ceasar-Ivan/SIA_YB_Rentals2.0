import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SiteFooter } from "./SiteFooter";

describe("SiteFooter", () => {
  it("links the pages, Privacy and Terms and labels the sample data", () => {
    render(<SiteFooter />);
    for (const [name, href] of [
      ["Fleet", "/fleet"],
      ["Branches", "/branches"],
      ["Rates", "/rates"],
      ["FAQ", "/faq"],
      ["Privacy", "/privacy"],
      ["Terms", "/terms"],
    ]) {
      expect(screen.getByRole("link", { name })).toHaveAttribute("href", href);
    }
    expect(
      screen.getByText(/sample data for a student project/),
    ).toBeInTheDocument();
  });

  it("hides Photo credits while the list is empty", () => {
    render(<SiteFooter />);
    expect(screen.queryByText("Photo credits")).not.toBeInTheDocument();
  });
});
