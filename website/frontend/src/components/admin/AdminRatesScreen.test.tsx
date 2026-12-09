import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, type RateCard } from "@/api";
import { AdminRatesScreen } from "./AdminRatesScreen";

vi.mock("@/config", () => ({ useMocks: true }));

const card: RateCard = {
  effective_from: "2026-12-01",
  currency: "PHP",
  classes: [
    {
      vehicle_class: "ECONOMY_SEDAN",
      model: "Vios",
      seats: 5,
      transmissions: ["AUTOMATIC"],
      daily_rate: 1500,
      overdue_hourly_rate: 200,
      overdue_ladder: [],
    },
  ],
  dropoff_fees: [
    { from: "QC", to: "MKT", fee: null },
    { from: "QC", to: "NAIA", fee: null },
    { from: "MKT", to: "NAIA", fee: 500 },
  ],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AdminRatesScreen", () => {
  it("shows the rate card read-only with one drop-off row per server entry", async () => {
    vi.spyOn(api, "rates").mockResolvedValue(card);
    const { container } = render(<AdminRatesScreen />);
    expect(await screen.findByText("Economy Sedan")).toBeInTheDocument();
    const dropoff = screen.getByRole("table", {
      name: /Drop-off fee between two branches/,
    });
    expect(dropoff.querySelectorAll("tbody tr")).toHaveLength(
      card.dropoff_fees.length,
    );
    expect(screen.getAllByText("to be set")).toHaveLength(2);
    expect(container.querySelectorAll("input, select, textarea")).toHaveLength(
      0,
    );
  });

  it("shows the load error with a way to retry", async () => {
    const rates = vi
      .spyOn(api, "rates")
      .mockRejectedValueOnce(new Error("x"))
      .mockResolvedValue(card);
    const user = userEvent.setup();
    render(<AdminRatesScreen />);
    expect(
      await screen.findByText("Rates unavailable. Try again."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Economy Sedan")).toBeInTheDocument();
    expect(rates).toHaveBeenCalledTimes(2);
  });
});
