import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, type RateCard } from "@/api";
import { AdminRatesScreen } from "./AdminRatesScreen";

vi.mock("@/config", () => ({ useMocks: true }));

const h = vi.hoisted(() => ({ role: "it_admin" as string | null }));
vi.mock("@/api/session/useSession", () => ({
  useSession: () => ({
    status: h.role ? "authenticated" : "anonymous",
    user: h.role ? { role: h.role, name: "Test", branch: null } : null,
  }),
}));

const rate = (branch: "QC" | "MKT" | "NAIA", daily: number) => ({
  branch,
  daily_rate: daily,
  overdue_hourly_rate: 150,
  effective_from: "2026-12-01",
});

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
      rates: [rate("QC", 1500), rate("MKT", 1650), rate("NAIA", 1800)],
    },
    {
      vehicle_class: "FAMILY_SUV",
      model: "Innova",
      seats: 7,
      transmissions: ["AUTOMATIC"],
      daily_rate: 2000,
      overdue_hourly_rate: 250,
      overdue_ladder: [],
    },
  ],
  dropoff_fees: [
    { from: "QC", to: "MKT", fee: null },
    { from: "QC", to: "NAIA", fee: null },
    { from: "MKT", to: "NAIA", fee: 500 },
  ],
};

beforeEach(() => {
  h.role = "it_admin";
});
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
    expect(
      screen.getByText(/Only the owner can schedule new rates\./),
    ).toBeInTheDocument();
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

  it.each(["it_admin", "fleet_admin", "branch_staff", "customer", null])(
    "%s never sees the schedule form",
    async (role) => {
      h.role = role;
      const put = vi.spyOn(api, "putRates");
      vi.spyOn(api, "rates").mockResolvedValue(card);
      const { container } = render(<AdminRatesScreen />);
      await screen.findByText("Economy Sedan");
      expect(
        screen.queryByRole("heading", { name: "Schedule new rates" }),
      ).toBeNull();
      expect(container.querySelectorAll("input")).toHaveLength(0);
      expect(put).not.toHaveBeenCalled();
    },
  );

  it("no longer says editing is outside this version", async () => {
    vi.spyOn(api, "rates").mockResolvedValue(card);
    render(<AdminRatesScreen />);
    await screen.findByText("Economy Sedan");
    expect(screen.queryByText(/not part of this version/)).toBeNull();
  });

  it("gives the owner the form, prefilled from the rates in force", async () => {
    h.role = "owner_admin";
    vi.spyOn(api, "rates").mockResolvedValue(card);
    const { container } = render(<AdminRatesScreen />);
    expect(
      await screen.findByRole("heading", { name: "Schedule new rates" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/You can schedule new rates from a future date below\./),
    ).toBeInTheDocument();
    const daily = (name: string) =>
      container.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
    expect(daily("QC.ECONOMY_SEDAN.daily_rate")).toHaveValue("1500.00");
    expect(daily("MKT.ECONOMY_SEDAN.daily_rate")).toHaveValue("1650.00");
    expect(daily("QC.FAMILY_SUV.daily_rate")).toHaveValue("");
    expect(daily("QC.FAMILY_SUV.overdue_hourly_rate")).toHaveValue("");
    expect(screen.getAllByText("No current rate").length).toBeGreaterThan(0);
    expect(container.querySelector('input[type="date"]')).toBeNull();
  });

  it("shows the drop-off note and keeps the fee table free of inputs", async () => {
    vi.spyOn(api, "rates").mockResolvedValue(card);
    render(<AdminRatesScreen />);
    await screen.findByText("Economy Sedan");
    expect(
      screen.getByText(
        /Drop-off fees are set by the team and can't be changed here\. A fee marked "to be set" is not added to any total yet\./,
      ),
    ).toBeInTheDocument();
    const dropoff = screen.getByRole("table", {
      name: /Drop-off fee between two branches/,
    });
    expect(dropoff.querySelectorAll("input, select, textarea")).toHaveLength(0);
  });
});
