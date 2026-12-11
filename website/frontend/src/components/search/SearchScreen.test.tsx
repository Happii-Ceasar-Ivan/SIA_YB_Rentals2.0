import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiNetworkError, ApiProblem } from "@/api";
import { pickDateTime } from "@/test/pick-datetime";
import { SearchScreen } from "./SearchScreen";
import type { SearchQuery } from "./search-query";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const base: SearchQuery = {
  branch: "QC",
  returnBranch: "",
  vehicleClass: "",
  start: "2027-01-15T09:00",
  end: "2027-01-18T09:00",
};

afterEach(() => {
  vi.restoreAllMocks();
  push.mockClear();
});

describe("SearchScreen", () => {
  it("asks the server with +08:00 dates and shows its daily_rate per row", async () => {
    const spy = vi.spyOn(api, "availability");
    render(<SearchScreen query={base} />);
    const table = await screen.findByRole("table");
    expect(spy).toHaveBeenCalledWith({
      start: "2027-01-15T09:00:00+08:00",
      end: "2027-01-18T09:00:00+08:00",
      branch: "QC",
      vehicle_class: undefined,
    });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.length).toBeGreaterThan(0);
    const res = await spy.mock.results[0].value;
    expect(rows).toHaveLength(res.vehicles.length);
    const first = res.vehicles[0];
    const link = within(rows[0]).getByRole("link", { name: /^Reserve YB-/ });
    expect(link).toHaveAttribute(
      "href",
      `/cars/${first.id}?branch=QC&start=2027-01-15T09%3A00&end=2027-01-18T09%3A00`,
    );
    expect(
      within(rows[0]).getByRole("img", { name: /^\d/ }),
    ).toBeInTheDocument();
  });

  it("shows row frames and a busy flag while loading", async () => {
    let resolve!: (v: Awaited<ReturnType<typeof api.availability>>) => void;
    vi.spyOn(api, "availability").mockReturnValue(
      new Promise((r) => (resolve = r)),
    );
    render(<SearchScreen query={base} />);
    expect(screen.getByText("Loading free cars")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Find a car/ })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    resolve({ start: "", end: "", count: 0, vehicles: [] });
    await waitFor(() =>
      expect(screen.queryByText("Loading free cars")).not.toBeInTheDocument(),
    );
  });

  it("empty state names the branch, offers other options, keeps the form filled", async () => {
    render(
      <SearchScreen
        query={{ ...base, branch: "MKT", vehicleClass: "PREMIUM_VAN" }}
      />,
    );
    expect(
      await screen.findByText(
        "No free cars for these dates at Makati Business District.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Pick-up date and time")).toHaveTextContent(
      "Fri 15 Jan 2027, 9:00 AM",
    );
    expect(screen.getByLabelText("Vehicle class")).toHaveValue("PREMIUM_VAN");
    expect(
      await screen.findByRole("link", { name: "Try PUPQC Campus Hub" }),
    ).toHaveAttribute("href", expect.stringContaining("branch=QC"));
    expect(
      screen.getByRole("link", { name: "Try any branch" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Try any class" }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Change dates" }));
    expect(screen.getByLabelText("Pick-up date and time")).toHaveFocus();
  });

  it("offline shows the problem notice and Try again searches again", async () => {
    const spy = vi
      .spyOn(api, "availability")
      .mockRejectedValueOnce(new ApiNetworkError());
    render(<SearchScreen query={base} />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("You're offline");
    spy.mockRestore();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("table")).toBeInTheDocument();
  });

  it("shows the server's problem in words", async () => {
    vi.spyOn(api, "availability").mockRejectedValue(
      new ApiProblem({
        type: "about:blank",
        title: "Invalid range",
        status: 400,
        detail: "end must be after start",
      }),
    );
    render(<SearchScreen query={base} />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Invalid range");
    expect(alert).toHaveTextContent("end must be after start");
  });

  it("blocks a return before pick-up without calling the server", async () => {
    // Only a hand-edited URL can hold this; the picker itself never offers it.
    render(
      <SearchScreen
        query={{ ...base, start: "2027-01-18T09:00", end: "2027-01-15T09:00" }}
      />,
    );
    const spy = vi.spyOn(api, "availability");
    await userEvent.click(screen.getByRole("button", { name: "Find a car" }));
    expect(
      await screen.findByText("Return time must be after the pick-up time."),
    ).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("announces the return-before-pick-up message in a live region", () => {
    render(
      <SearchScreen
        query={{ ...base, start: "2027-01-18T09:00", end: "2027-01-15T09:00" }}
      />,
    );
    expect(
      screen.getByText(/Your return is before your pick-up/),
    ).toHaveAttribute("aria-live", "polite");
  });

  it("the return picker offers no day before pick-up", async () => {
    const user = userEvent.setup();
    render(<SearchScreen query={{ ...base, end: "" }} />);
    await user.click(screen.getByRole("button", { name: /^Return date/ }));
    expect(
      screen.getByRole("button", { name: "Thursday 14 January 2027" }),
    ).toHaveAttribute("aria-disabled", "true");
    // Same day stays open for later times: the earliest return is pick-up + 30 min.
    expect(
      screen.getByRole("button", { name: "Friday 15 January 2027" }),
    ).not.toHaveAttribute("aria-disabled");
  });

  it("moving pick-up past return moves return to pick-up + 1 day at the same time", async () => {
    const user = userEvent.setup();
    render(<SearchScreen query={base} />);
    await pickDateTime(user, "Pick-up date and time", "2027-01-20T09:00");
    expect(screen.getByLabelText("Pick-up date and time")).toHaveTextContent(
      "Wed 20 Jan 2027, 9:00 AM",
    );
    expect(screen.getByLabelText("Return date and time")).toHaveTextContent(
      "Thu 21 Jan 2027, 9:00 AM",
    );
  });

  it("a valid submit puts the search in the URL", async () => {
    const user = userEvent.setup();
    render(<SearchScreen query={{ ...base, start: "", end: "" }} />);
    await pickDateTime(user, "Pick-up date and time", "2027-01-15T09:00");
    await pickDateTime(user, "Return date and time", "2027-01-18T09:00");
    await user.click(screen.getByRole("button", { name: "Find a car" }));
    expect(push).toHaveBeenCalledWith(
      "/search?branch=QC&start=2027-01-15T09%3A00&end=2027-01-18T09%3A00",
    );
  });
});
