import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import SearchPage from "./page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

async function show(params: Record<string, string | string[]>) {
  render(await SearchPage({ searchParams: Promise.resolve(params) }));
}

describe("Search page", () => {
  it("keeps the home form's params filled in and loads the free cars", async () => {
    await show({
      branch: "MKT",
      class: "ECONOMY_SEDAN",
      start: "2027-01-15T09:00",
      end: "2027-01-18T09:00",
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Search" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Pick-up date and time")).toHaveTextContent(
      "Fri 15 Jan 2027, 9:00 AM",
    );
    expect(screen.getByLabelText("Return date and time")).toHaveTextContent(
      "Mon 18 Jan 2027, 9:00 AM",
    );
    expect(screen.getByLabelText("Vehicle class")).toHaveValue("ECONOMY_SEDAN");
    expect(await screen.findByRole("table")).toBeInTheDocument();
  });

  it("asks for dates when none are in the URL", async () => {
    await show({});
    expect(
      screen.getByText(/Choose your pick-up and return dates/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});
