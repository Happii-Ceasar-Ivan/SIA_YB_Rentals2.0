import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  api,
  ApiProblem,
  type DamageReport,
  type Maintenance,
  type Vehicle,
} from "@/api";
import { DamageReportsScreen } from "./DamageReportsScreen";
import { MaintenanceScreen } from "./MaintenanceScreen";
import { PmsBoardScreen } from "./PmsBoardScreen";
import { VehicleCreateScreen } from "./VehicleCreateScreen";
import { VehicleEditScreen } from "./VehicleEditScreen";
import { VehiclesScreen } from "./VehiclesScreen";

const h = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push, replace: h.replace }),
}));
vi.mock("@/config", () => ({ useMocks: true }));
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

const car = (id: number, extra: Partial<Vehicle> = {}): Vehicle => ({
  id,
  plate: `YB-${String(id).padStart(4, "0")}`,
  vehicle_class: "ECONOMY_SEDAN",
  branch: "QC",
  status: "AVAILABLE",
  odometer_km: 15000,
  odometer_at_last_pms: 12000,
  since_pms_km: 3000,
  pms_status: "OK",
  ...extra,
});

const problem = (status: number, extra: Record<string, unknown> = {}) =>
  new ApiProblem({ type: "about:blank", title: "x", status, ...extra });

const maint = (extra: Partial<Maintenance> = {}): Maintenance => ({
  vehicle_id: 12,
  odometer_km: 42000,
  odometer_at_last_pms: 12000,
  since_pms_km: 30000,
  pms_status: "DUE",
  next_pms_due_at_km: 42000,
  records: [],
  ...extra,
});

const logs: unknown[][] = [];

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  logs.length = 0;
  for (const m of ["log", "error", "warn", "info"] as const)
    vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
      logs.push(args);
    });
});

afterEach(() => {
  // Plates are fleet data: no screen may print one to the console.
  const printed = logs.flat().map(String).join(" ");
  expect(printed).not.toContain("YB-");
});

describe("VehiclesScreen", () => {
  it("loads all vehicles, filters on the server for Branch, and searches plates locally", async () => {
    const list = vi.spyOn(api, "vehicles").mockResolvedValue({
      items: [car(1), car(9, { branch: "MKT" }), car(10)],
    });
    const user = userEvent.setup();
    render(<VehiclesScreen />);
    expect(list).toHaveBeenCalledWith({});
    expect(
      await screen.findByRole("link", { name: "YB-0009" }),
    ).toHaveAttribute("href", "/fleet-ops/vehicles/9");
    expect(screen.getByText("3 of 3 vehicles shown")).toBeVisible();

    await user.selectOptions(screen.getByLabelText("Branch"), "MKT");
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith({ branch: "MKT" }),
    );
    await screen.findByRole("link", { name: "YB-0009" });

    const calls = list.mock.calls.length;
    await user.type(screen.getByLabelText("Plate contains"), "0009");
    expect(screen.getByRole("link", { name: "YB-0009" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "YB-0001" })).toBeNull();
    expect(list).toHaveBeenCalledTimes(calls);
  });

  it("says so when no plate matches and lets the person clear the search", async () => {
    vi.spyOn(api, "vehicles").mockResolvedValue({ items: [car(1)] });
    const user = userEvent.setup();
    render(<VehiclesScreen />);
    await screen.findByRole("link", { name: "YB-0001" });
    await user.type(screen.getByLabelText("Plate contains"), "zzz");
    expect(screen.getByText("No plate contains “zzz”.")).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Clear plate search" }),
    );
    expect(screen.getByRole("link", { name: "YB-0001" })).toBeVisible();
  });

  it("shows a plain notice when the account cannot open the list", async () => {
    vi.spyOn(api, "vehicles").mockRejectedValue(problem(403));
    render(<VehiclesScreen />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your account cannot open the fleet list.",
    );
  });
});

describe("PmsBoardScreen", () => {
  it("groups by the server's pms_status and never by kilometres", async () => {
    vi.spyOn(api, "vehicles").mockResolvedValue({
      items: [
        car(1, { since_pms_km: 29999, pms_status: "OK" }),
        car(2, { pms_status: undefined }),
        car(3, { status: "RETIRED", pms_status: "DUE" }),
        car(9, { since_pms_km: 28000, pms_status: "WARNING" }),
        car(12, {
          since_pms_km: 30000,
          pms_status: "DUE",
          status: "MAINTENANCE",
        }),
      ],
    });
    render(<PmsBoardScreen />);
    const ok = await screen.findByRole("region", { name: "OK" });
    expect(within(ok).getByRole("link", { name: "YB-0001" })).toBeVisible();
    expect(within(ok).getByText(/29,999 km/)).toBeVisible();
    const notReported = screen.getByRole("region", { name: "Not reported" });
    expect(
      within(notReported).getByRole("link", { name: "YB-0002" }),
    ).toBeVisible();
    const warning = screen.getByRole("region", { name: "Warning" });
    expect(within(warning).getByText(/28,000 km/)).toBeVisible();
    const due = screen.getByRole("region", { name: "Due" });
    expect(within(due).getByRole("link", { name: "YB-0012" })).toHaveAttribute(
      "href",
      "/fleet-ops/vehicles/12/maintenance",
    );
    expect(
      within(due).getByText("Blocked until a PMS is recorded."),
    ).toBeVisible();
    expect(screen.queryByRole("link", { name: "YB-0003" })).toBeNull();
    expect(screen.getByText("Retired vehicles are not shown.")).toBeVisible();
  });
});

describe("VehicleCreateScreen", () => {
  async function fillValid(
    user: ReturnType<typeof userEvent.setup>,
    plate: string,
  ) {
    await user.type(screen.getByLabelText("Plate"), plate);
    await user.selectOptions(screen.getByLabelText("Class"), "FAMILY_SUV");
    await user.selectOptions(screen.getByLabelText("Branch"), "MKT");
  }

  it("rejects a bad plate before calling the server", async () => {
    const create = vi.spyOn(api, "createVehicle");
    const user = userEvent.setup();
    render(<VehicleCreateScreen />);
    await fillValid(user, "yb 1");
    await user.click(screen.getByRole("button", { name: "Add vehicle" }));
    expect(
      screen.getByText("Use 2 to 12 capitals, digits or hyphens."),
    ).toBeVisible();
    expect(create).not.toHaveBeenCalled();
  });

  it("sends the vehicle and opens its page", async () => {
    const create = vi
      .spyOn(api, "createVehicle")
      .mockResolvedValue(
        car(13, { branch: "MKT", vehicle_class: "FAMILY_SUV" }),
      );
    const user = userEvent.setup();
    render(<VehicleCreateScreen />);
    await fillValid(user, "yb-0013");
    await user.click(screen.getByRole("button", { name: "Add vehicle" }));
    expect(create).toHaveBeenCalledWith({
      plate: "YB-0013",
      vehicle_class: "FAMILY_SUV",
      branch: "MKT",
    });
    await waitFor(() =>
      expect(h.push).toHaveBeenCalledWith("/fleet-ops/vehicles/13"),
    );
  });

  it("explains a duplicate plate (409)", async () => {
    vi.spyOn(api, "createVehicle").mockRejectedValue(
      problem(409, {
        title: "Plate already exists",
        detail: "YB-0001 is already in the fleet.",
      }),
    );
    const user = userEvent.setup();
    render(<VehicleCreateScreen />);
    await fillValid(user, "YB-0001");
    await user.click(screen.getByRole("button", { name: "Add vehicle" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This plate is already in the fleet.",
    );
  });

  it("puts a server 422 message under the odometer field", async () => {
    vi.spyOn(api, "createVehicle").mockRejectedValue(
      problem(422, {
        errors: [{ field: "body.odometer_km", msg: "must be 0 or more" }],
      }),
    );
    const user = userEvent.setup();
    render(<VehicleCreateScreen />);
    await fillValid(user, "YB-0014");
    await user.type(screen.getByLabelText("Starting odometer"), "5");
    await user.click(screen.getByRole("button", { name: "Add vehicle" }));
    expect(await screen.findByText("must be 0 or more")).toBeVisible();
    expect(screen.getByLabelText("Starting odometer")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Check the highlighted fields.",
    );
  });
});

describe("VehicleEditScreen", () => {
  it("does not call the API for an id that is not a number", () => {
    const list = vi.spyOn(api, "vehicles");
    render(<VehicleEditScreen vehicleId="abc" />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This vehicle is not in the fleet.",
    );
    expect(list).not.toHaveBeenCalled();
  });

  it("says not found when the id is not in the list", async () => {
    vi.spyOn(api, "vehicles").mockResolvedValue({ items: [car(1)] });
    render(<VehicleEditScreen vehicleId="77" />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This vehicle is not in the fleet.",
    );
  });

  it("retires only after the dialog is confirmed and shows the server's status", async () => {
    vi.spyOn(api, "vehicles").mockResolvedValue({ items: [car(1)] });
    const update = vi
      .spyOn(api, "updateVehicle")
      .mockResolvedValue(car(1, { status: "RETIRED" }));
    const user = userEvent.setup();
    render(<VehicleEditScreen vehicleId="1" />);
    await user.click(
      await screen.findByRole("button", { name: "Retire vehicle" }),
    );
    expect(update).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Retire YB-0001?" });
    await user.click(
      within(dialog).getByRole("button", { name: "Retire vehicle" }),
    );
    expect(update).toHaveBeenCalledWith(1, { status: "RETIRED" });
    expect(await screen.findByText("YB-0001 is now Retired.")).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retire vehicle" })).toBeNull();
  });

  it("keeps the dialog open and shows the refusal inside it", async () => {
    vi.spyOn(api, "vehicles").mockResolvedValue({ items: [car(1)] });
    vi.spyOn(api, "updateVehicle").mockRejectedValue(problem(403));
    const user = userEvent.setup();
    render(<VehicleEditScreen vehicleId="1" />);
    await user.click(
      await screen.findByRole("button", { name: "Retire vehicle" }),
    );
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Retire vehicle" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Your account cannot change vehicles.",
    );
    expect(screen.getByRole("dialog")).toBeVisible();
  });

  it("shows the server's 409 words when retiring is refused", async () => {
    vi.spyOn(api, "vehicles").mockResolvedValue({
      items: [car(1, { status: "RENTED" })],
    });
    vi.spyOn(api, "updateVehicle").mockRejectedValue(
      problem(409, { title: "Vehicle is rented", detail: "Return it first." }),
    );
    const user = userEvent.setup();
    render(<VehicleEditScreen vehicleId="1" />);
    await user.click(
      await screen.findByRole("button", { name: "Retire vehicle" }),
    );
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Retire vehicle",
      }),
    );
    const alert = await within(screen.getByRole("dialog")).findByRole("alert");
    expect(alert).toHaveTextContent("Vehicle is rented.");
    expect(alert).toHaveTextContent("Return it first.");
  });

  it("asks before moving a branch, then shows the server's branch", async () => {
    vi.spyOn(api, "vehicles").mockResolvedValue({ items: [car(1)] });
    const update = vi
      .spyOn(api, "updateVehicle")
      .mockResolvedValue(car(1, { branch: "MKT" }));
    const user = userEvent.setup();
    render(<VehicleEditScreen vehicleId="1" />);
    await user.selectOptions(await screen.findByLabelText("New branch"), "MKT");
    await user.click(screen.getByRole("button", { name: "Move vehicle" }));
    expect(update).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Move YB-0001?" });
    await user.click(
      within(dialog).getByRole("button", { name: "Confirm move" }),
    );
    expect(update).toHaveBeenCalledWith(1, { branch: "MKT" });
    expect(
      await screen.findByText("Moved to Makati Business District."),
    ).toBeVisible();
  });

  it("sends a new odometer reading and shows the server's PMS answer", async () => {
    vi.spyOn(api, "vehicles").mockResolvedValue({ items: [car(1)] });
    const update = vi
      .spyOn(api, "updateVehicle")
      .mockResolvedValue(car(1, { odometer_km: 40000, pms_status: "WARNING" }));
    const user = userEvent.setup();
    render(<VehicleEditScreen vehicleId="1" />);
    await user.type(
      await screen.findByLabelText("New odometer reading"),
      "40000",
    );
    await user.click(screen.getByRole("button", { name: "Save odometer" }));
    expect(update).toHaveBeenCalledWith(1, { odometer_km: 40000 });
    expect(
      await screen.findByText("Saved. Odometer 40,000 km, PMS Warning."),
    ).toBeVisible();
  });
});

describe("MaintenanceScreen", () => {
  it("records a PMS, then re-reads the vehicle list for the server's status", async () => {
    const list = vi
      .spyOn(api, "vehicles")
      .mockResolvedValueOnce({
        items: [
          car(12, {
            status: "MAINTENANCE",
            pms_status: "DUE",
            since_pms_km: 30000,
          }),
        ],
      })
      .mockResolvedValueOnce({
        items: [
          car(12, { status: "AVAILABLE", pms_status: "OK", since_pms_km: 0 }),
        ],
      });
    vi.spyOn(api, "maintenance").mockResolvedValue(maint());
    const add = vi
      .spyOn(api, "addMaintenance")
      .mockResolvedValue(
        maint({ pms_status: "OK", since_pms_km: 0, records: [] }),
      );
    const user = userEvent.setup();
    render(<MaintenanceScreen vehicleId="12" />);
    expect(await screen.findByText("In maintenance")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Record PMS" }));
    expect(add).toHaveBeenCalledWith(12, {});
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    const line = await screen.findByText(/PMS recorded\./);
    expect(line).toHaveTextContent("PMS OK");
    await waitFor(() => expect(line).toHaveTextContent("vehicle Available"));
  });

  it("sends the odometer and trimmed notes when filled", async () => {
    vi.spyOn(api, "vehicles").mockResolvedValue({ items: [car(12)] });
    vi.spyOn(api, "maintenance").mockResolvedValue(maint());
    const add = vi.spyOn(api, "addMaintenance").mockResolvedValue(maint());
    const user = userEvent.setup();
    render(<MaintenanceScreen vehicleId="12" />);
    await user.type(
      await screen.findByLabelText("Odometer at service"),
      "42100",
    );
    await user.type(screen.getByLabelText("Notes"), "  Oil change ");
    await user.click(screen.getByRole("button", { name: "Record PMS" }));
    expect(add).toHaveBeenCalledWith(12, {
      odometer_km: 42100,
      notes: "Oil change",
    });
  });

  it("shows the server's odometer message under the field on a 422", async () => {
    vi.spyOn(api, "vehicles").mockResolvedValue({ items: [car(12)] });
    vi.spyOn(api, "maintenance").mockResolvedValue(maint());
    vi.spyOn(api, "addMaintenance").mockRejectedValue(
      problem(422, {
        errors: [
          { field: "odometer_km", msg: "lower than the current odometer" },
        ],
      }),
    );
    const user = userEvent.setup();
    render(<MaintenanceScreen vehicleId="12" />);
    await user.type(await screen.findByLabelText("Odometer at service"), "5");
    await user.click(screen.getByRole("button", { name: "Record PMS" }));
    expect(
      await screen.findByText("lower than the current odometer"),
    ).toBeVisible();
  });

  it("lists the history in Manila dates", async () => {
    vi.spyOn(api, "vehicles").mockResolvedValue({ items: [car(12)] });
    vi.spyOn(api, "maintenance").mockResolvedValue(
      maint({
        records: [
          {
            id: 1,
            kind: "PMS",
            odometer_km: 12000,
            notes: "Oil and filter change.",
            performed_at: "2026-05-02T10:00:00+08:00",
          },
        ],
      }),
    );
    render(<MaintenanceScreen vehicleId="12" />);
    expect(await screen.findByText("Oil and filter change.")).toBeVisible();
    expect(screen.getByText("May 2, 2026")).toBeVisible();
  });

  it("does not call the API for an id that is not a number", () => {
    const m = vi.spyOn(api, "maintenance");
    render(<MaintenanceScreen vehicleId="x1" />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This vehicle is not in the fleet.",
    );
    expect(m).not.toHaveBeenCalled();
  });
});

const dmg = (n: number, extra: Partial<DamageReport> = {}): DamageReport => ({
  id: `d-${n}`,
  rental_id: `r-${n}`,
  vehicle_id: n,
  plate: `YB-${String(n).padStart(4, "0")}`,
  vehicle_class: "ECONOMY_SEDAN",
  severity: "MINOR",
  notes: `Scratch ${n}.`,
  return_branch: "QC",
  photo_count: 2,
  created_at: "2026-05-02T10:00:00+08:00",
  ...extra,
});

const damagePage = (
  items: DamageReport[],
  total = items.length,
  offset = 0,
) => ({
  items,
  total,
  limit: 50,
  offset,
});

describe("DamageReportsScreen", () => {
  it("shows a loading status, then the rows exactly as sent", async () => {
    vi.spyOn(api, "listDamageReports").mockResolvedValue(
      damagePage([
        dmg(1, {
          severity: "SEVERE",
          notes: "<b>Door</b> dented; call 0917 000 0000",
          return_branch: "MKT",
          photo_count: 3,
        }),
        dmg(2),
      ]),
    );
    render(<DamageReportsScreen />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading damage");
    const table = await screen.findByRole("table", { name: "Damage reports" });
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(3);
    expect(within(rows[1]).getByText("YB-0001")).toBeVisible();
    expect(within(rows[1]).getByText("Severe")).toBeVisible();
    expect(within(rows[1]).getByText("Makati Business District")).toBeVisible();
    expect(within(rows[1]).getByText("May 2, 2026")).toBeVisible();
    expect(within(rows[1]).getByText("3")).toBeVisible();
    // notes are plain text: the tag characters stay visible, no element is made
    expect(
      within(rows[1]).getByText("<b>Door</b> dented; call 0917 000 0000"),
    ).toBeVisible();
    expect(table.querySelector("b")).toBeNull();
    expect(screen.getByText("2 of 2 reports shown")).toBeVisible();
  });

  it("says so when there are no reports", async () => {
    vi.spyOn(api, "listDamageReports").mockResolvedValue(damagePage([]));
    render(<DamageReportsScreen />);
    expect(await screen.findByText("No damage reports match.")).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("filters by severity and branch on the server and starts again at the first page", async () => {
    const list = vi
      .spyOn(api, "listDamageReports")
      .mockResolvedValue(damagePage([dmg(1)]));
    const user = userEvent.setup();
    render(<DamageReportsScreen />);
    await screen.findByRole("table");
    expect(list).toHaveBeenCalledWith({});

    await user.selectOptions(screen.getByLabelText("Severity"), "SEVERE");
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith({ severity: "SEVERE" }),
    );
    await user.selectOptions(screen.getByLabelText("Branch"), "MKT");
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith({
        severity: "SEVERE",
        branch: "MKT",
      }),
    );
  });

  it("loads more with the next offset and appends the rows", async () => {
    const list = vi
      .spyOn(api, "listDamageReports")
      .mockResolvedValueOnce(damagePage([dmg(1), dmg(2)], 3))
      .mockResolvedValueOnce(damagePage([dmg(3)], 3, 2));
    const user = userEvent.setup();
    render(<DamageReportsScreen />);
    expect(await screen.findByText("2 of 3 reports shown")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findByText("3 of 3 reports shown")).toBeVisible();
    expect(list).toHaveBeenLastCalledWith({ offset: 2 });
    expect(screen.getByText("YB-0003")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("shows the server's 403 in plain words, with no table", async () => {
    vi.spyOn(api, "listDamageReports").mockRejectedValue(problem(403));
    render(<DamageReportsScreen />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Only fleet admins can open damage reports.",
    );
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("offers Try again after another failure", async () => {
    const list = vi
      .spyOn(api, "listDamageReports")
      .mockRejectedValueOnce(problem(500))
      .mockResolvedValueOnce(damagePage([dmg(1)]));
    const user = userEvent.setup();
    render(<DamageReportsScreen />);
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("YB-0001")).toBeVisible();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("keeps notes out of the console, the address and storage", async () => {
    vi.spyOn(api, "listDamageReports").mockResolvedValue(
      damagePage([dmg(1, { notes: "Owner Juan, 0917 123 4567" })]),
    );
    render(<DamageReportsScreen />);
    await screen.findByRole("table");
    expect(logs.flat().map(String).join(" ")).not.toContain("0917");
    expect(window.location.href).not.toContain("0917");
    expect(
      JSON.stringify({ ...localStorage, ...sessionStorage }),
    ).not.toContain("0917");
  });
});
