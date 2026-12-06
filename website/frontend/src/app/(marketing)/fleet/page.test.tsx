import { render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import FleetPage, { metadata } from "./page";

describe("/fleet", () => {
  it("shows the three classes with rates from the mock", async () => {
    render(<FleetPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: /three classes/i }),
    ).toBeInTheDocument();

    await waitFor(() =>
      expect(screen.getByRole("img", { name: "1,500" })).toBeInTheDocument(),
    );
    for (const price of ["1,500", "2,500", "3,500"]) {
      expect(screen.getByRole("img", { name: price })).toBeInTheDocument();
    }
    for (const name of ["Economy Sedan", "Family SUV", "Premium Van"]) {
      expect(screen.getByRole("img", { name })).toBeInTheDocument();
      expect(screen.getByRole("heading", { name })).toBeInTheDocument();
    }
    expect(screen.getByText("Toyota Vios or similar")).toBeInTheDocument();
    for (const late of ["150", "300", "450"]) {
      expect(screen.getByRole("img", { name: late })).toBeInTheDocument();
    }
    expect(screen.getAllByText(/per started hour late/)).toHaveLength(3);
    expect(screen.getByText(/Rates from 1 Dec 2026/)).toBeInTheDocument();
  });

  it("announces 'Loading rates' while the rates load, then drops it", async () => {
    render(<FleetPage />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading rates");
    await screen.findByRole("img", { name: "1,500" });
    expect(screen.queryByText("Loading rates")).not.toBeInTheDocument();
  });

  it("links to rates and to the search", async () => {
    render(<FleetPage />);
    await screen.findByRole("img", { name: "1,500" });
    expect(
      screen.getByRole("link", { name: "Rates and policies" }),
    ).toHaveAttribute("href", "/rates");
    expect(screen.getByRole("link", { name: "Find a car" })).toHaveAttribute(
      "href",
      "/#search",
    );
  });

  it("says so and offers a retry when rates fail", async () => {
    const { api } = await import("@/api");
    const spy = vi.spyOn(api, "rates").mockRejectedValueOnce(new Error("down"));
    render(<FleetPage />);
    await screen.findByText("Rates unavailable. Try again.");
    const status = screen.getByRole("status");
    expect(
      within(status).getByText("Rates unavailable. Try again."),
    ).toBeInTheDocument();
    expect(
      within(status).getByRole("button", { name: "Try again" }),
    ).toBeInTheDocument();
    spy.mockRestore();
  });

  it("has a title and description", () => {
    expect(metadata.title).toBe("Fleet");
    expect(metadata.description).toBeTruthy();
  });
});
