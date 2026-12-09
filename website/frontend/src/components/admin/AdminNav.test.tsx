import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AdminNav } from "./AdminNav";

vi.mock("next/navigation", () => ({ usePathname: () => "/admin/audit" }));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

describe("AdminNav", () => {
  it("has four links and marks the current one", () => {
    render(<AdminNav />);
    const nav = screen.getByRole("navigation", { name: "IT admin" });
    expect(nav.querySelectorAll("a")).toHaveLength(4);
    expect(screen.getByRole("link", { name: "Audit log" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(
      screen.getByRole("link", { name: "Staff accounts" }),
    ).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "Dead letters" })).toHaveAttribute(
      "href",
      "/admin/dlq",
    );
    expect(screen.getByRole("link", { name: "Rate card" })).toHaveAttribute(
      "href",
      "/admin/rates",
    );
  });
});
