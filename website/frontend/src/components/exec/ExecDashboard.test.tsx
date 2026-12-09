import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiProblem, createApiClient } from "@/api";
import { createMockTransport, resetMockState } from "@/api/mock";
import { ExecDashboard } from "./ExecDashboard";
import { formatCount, formatHours, formatPct, formatPhp } from "./exec-format";

vi.mock("@/config", () => ({ useMocks: true }));
vi.mock("@/api/session/useSession", () => ({
  useSession: () => ({
    status: "authenticated",
    user: { role: "owner_admin", branch: null, name: "Owner" },
  }),
}));

// A client that talks to the in-process mock as the seeded owner. The screen's own `api`
// is pointed at it, so the numbers on screen can be compared with the same responses.
const NOW = Date.parse("2026-12-04T09:00:00+08:00");
const FROM = "2026-12-01";
const TO = "2026-12-31";
const owner = createApiClient({
  transport: createMockTransport(),
  getAccessToken: () => "mock.u-owner-1",
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  resetMockState({ now: NOW });
  vi.spyOn(api, "reportDashboard").mockImplementation(owner.reportDashboard);
  vi.spyOn(api, "reportFleetStatus").mockImplementation(
    owner.reportFleetStatus,
  );
  vi.spyOn(api, "reportExportCsv").mockImplementation(owner.reportExportCsv);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const text = (el: HTMLElement) => el.textContent?.replace(/\s+/g, " ").trim();

describe("ExecDashboard", () => {
  it("shows the server's numbers for the default period", async () => {
    render(<ExecDashboard />);
    const d = await owner.reportDashboard({ from: FROM, to: TO });
    const fleet = await owner.reportFleetStatus();
    expect(api.reportDashboard).toHaveBeenCalledWith({ from: FROM, to: TO });
    await screen.findByRole("heading", { name: "Headline numbers" });

    const tile = (label: string) => {
      const dt = screen.getByText(label, { selector: "dt" });
      return text(dt.nextElementSibling as HTMLElement);
    };
    expect(tile("Net revenue")).toBe(formatPhp(d.revenue.net));
    expect(tile("Paid")).toBe(formatPhp(d.revenue.paid));
    expect(tile("Refunded")).toBe(formatPhp(d.revenue.refunded));
    expect(tile("Reservation payments")).toBe(formatPhp(d.revenue.reservation));
    expect(tile("Return payments")).toBe(formatPhp(d.revenue.return));
    expect(tile("Bookings created")).toBe(formatCount(d.bookings.created));
    expect(tile("Confirmed")).toBe(formatCount(d.bookings.confirmed));
    expect(tile("Cancelled")).toBe(formatCount(d.bookings.cancelled));
    expect(tile("Expired")).toBe(formatCount(d.bookings.expired));
    expect(tile("Overdue vehicles")).toBe(formatCount(d.overdue.count));
    expect(tile("Unpaid return charges")).toBe(
      `${formatPhp(d.outstanding_return_charges.amount)}${formatCount(d.outstanding_return_charges.count)} invoices`,
    );

    // The data table holds every plotted value.
    const util = screen.getByRole("table", { name: /^Utilisation by branch/ });
    const utilRows = within(util).getAllByRole("row").slice(1);
    expect(utilRows).toHaveLength(d.utilisation.length);
    d.utilisation.forEach((r, i) => {
      const cells = within(utilRows[i]).getAllByRole("cell");
      expect(cells.map(text)).toEqual([
        r.vehicle_class === "ECONOMY_SEDAN"
          ? "Economy Sedan"
          : r.vehicle_class === "FAMILY_SUV"
            ? "Family SUV"
            : "Premium Van",
        formatCount(r.vehicles),
        formatHours(r.rented_hours),
        formatHours(r.available_hours),
        r.utilisation_pct === null ? "No data" : formatPct(r.utilisation_pct),
        expect.any(String),
      ]);
    });
    expect(text(within(util).getByText(/^Utilisation by branch/))).toContain(
      `${formatPct(d.target_band_pct[0])} to ${formatPct(d.target_band_pct[1])}`,
    );
    const fleetTable = screen.getByRole("table", {
      name: /^Vehicles by branch/,
    });
    const fleetRows = within(fleetTable).getAllByRole("row").slice(1);
    expect(fleetRows).toHaveLength(fleet.items.length);
    fleet.items.forEach((item, i) => {
      const cells = within(fleetRows[i]).getAllByRole("cell");
      expect(text(cells[cells.length - 1])).toBe(formatCount(item.count));
    });

    // The tables are open by default and there are two charts.
    document
      .querySelectorAll("details")
      .forEach((el) => expect(el).toHaveAttribute("open"));
    expect(screen.getAllByRole("img")).toHaveLength(2);
    expect(document.querySelector('input[type="date"]')).toBeNull();
  });

  it("shows a 422 from the server in plain words", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<ExecDashboard />);
    await screen.findByRole("heading", { name: "Headline numbers" });
    await user.click(screen.getByRole("button", { name: /^To / }));
    await user.click(screen.getByRole("button", { name: "Previous month" }));
    await user.click(
      screen.getByRole("button", { name: "Monday 30 November 2026" }),
    );
    await user.click(screen.getByRole("button", { name: "Show report" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("We couldn't use that period.");
    expect(alert).toHaveTextContent("to is before from");
    expect(api.reportDashboard).toHaveBeenLastCalledWith({
      from: FROM,
      to: "2026-11-30",
    });
  });

  it("says a role without access cannot see the report", async () => {
    vi.mocked(api.reportDashboard).mockRejectedValueOnce(
      new ApiProblem({
        type: "about:blank",
        title: "Forbidden",
        status: 403,
      }),
    );
    render(<ExecDashboard />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your role cannot see this report.",
    );
  });

  it("exports the CSV for the chosen period and names the file", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const create = vi.fn(() => "blob:test");
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    render(<ExecDashboard />);
    await screen.findByRole("heading", { name: "Headline numbers" });
    await user.click(
      screen.getByRole("button", { name: "Export bookings CSV" }),
    );
    expect(api.reportExportCsv).toHaveBeenCalledWith({
      type: "bookings",
      from: FROM,
      to: TO,
    });
    expect(
      await screen.findByText(
        "Downloaded yb-rental-bookings_2026-12-01_to_2026-12-31.csv",
      ),
    ).toBeInTheDocument();
    expect(create).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();

    await user.click(
      screen.getByRole("button", { name: "Export payments CSV" }),
    );
    expect(
      await screen.findByText(
        "Downloaded yb-rental-payments_2026-12-01_to_2026-12-31.csv",
      ),
    ).toBeInTheDocument();
  });
});
