import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import SearchPage from "./page";

async function show(params: Record<string, string | string[]>) {
  render(await SearchPage({ searchParams: Promise.resolve(params) }));
}

describe("Search placeholder", () => {
  it("echoes branch label, return branch and dates", async () => {
    await show({
      branch: "Makati",
      return_branch: "NAIA Terminal 3",
      start: "2027-01-15T09:00",
      end: "2027-01-18T09:00",
      other: "ignored",
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Search" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/opens in the next release/)).toBeInTheDocument();
    expect(screen.getByText("Makati Business District")).toBeInTheDocument();
    expect(screen.getByText("NAIA Terminal 3 Office")).toBeInTheDocument();
    expect(screen.getByText("15 Jan 2027, 9:00 am")).toBeInTheDocument();
    expect(screen.queryByText("ignored")).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Back to the home search" }),
    ).toHaveAttribute("href", "/#search");
  });

  it("says same branch and not chosen when params are missing", async () => {
    await show({});
    expect(screen.getByText("Same branch")).toBeInTheDocument();
    expect(screen.getAllByText("Not chosen")).toHaveLength(3);
  });
});
