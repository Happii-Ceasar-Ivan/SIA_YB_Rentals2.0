import { render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import RatesPage from "./page";

describe("Rates page", () => {
  it("has the six sections", () => {
    const { container } = render(<RatesPage />);
    for (const id of [
      "daily-rates",
      "licence",
      "payment",
      "cancellation",
      "late-returns",
      "drop-off",
    ]) {
      expect(container.querySelector(`#${id}`)).not.toBeNull();
    }
  });

  it("shows the server's ladder for Family SUV and the null drop-off wording", async () => {
    render(<RatesPage />);
    const row = (
      await screen.findByText("Family SUV", {
        selector: ".ladder-label span",
      })
    ).closest("li")!;
    await waitFor(() =>
      expect(within(row).getByRole("img", { name: "300" })).toBeInTheDocument(),
    );
    expect(within(row).getByRole("img", { name: "1,800" })).toBeInTheDocument();
    expect(
      screen.getByText("The fee is shown in your quote before you pay."),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/Rates from/).length).toBeGreaterThan(0);
  });

  it("shows the daily rates table once loaded", async () => {
    render(<RatesPage />);
    expect(await screen.findByText("PHP 2,500")).toBeInTheDocument();
  });
});
