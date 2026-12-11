import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  api,
  ApiNetworkError,
  ApiProblem,
  SessionExpiredError,
  type Quote,
} from "@/api";
import type { SearchQuery } from "@/components/search/search-query";
import { VehicleScreen } from "./VehicleScreen";
import { reviewHref, retryWait } from "./vehicle-query";

vi.mock("@google/model-viewer", () => ({}));

let status: "unknown" | "anonymous" | "authenticated" = "anonymous";
vi.mock("@/api/session/useSession", () => ({
  useSession: () => ({ status }),
}));

const query: SearchQuery = {
  branch: "QC",
  returnBranch: "",
  vehicleClass: "",
  start: "2027-01-15T09:00",
  end: "2027-01-18T09:00",
};
const WHEN = "start=2027-01-15T09%3A00&end=2027-01-18T09%3A00";

const quote: Quote = {
  vehicle_id: 1,
  vehicle_class: "ECONOMY_SEDAN",
  start: "2027-01-15T09:00:00+08:00",
  end: "2027-01-18T09:00:00+08:00",
  currency: "PHP",
  days: 3,
  pickup_branch: "QC",
  return_branch: "QC",
  lines: [{ code: "RENTAL", quantity: 3, unit_amount: 1500, amount: 4500 }],
  amount: 4500,
  dropoff_fee_pending: false,
};

const free = (ids: number[]) => ({
  start: "",
  end: "",
  count: ids.length,
  vehicles: ids.map((id) => ({
    id,
    plate: `YB-000${id}`,
    vehicle_class: "ECONOMY_SEDAN" as const,
    branch: "QC" as const,
    daily_rate: 1500,
    look_code: null,
    paint_color: null,
    condition: null,
  })),
});

function stub(q: Quote | Error, ids = [1]) {
  const quoteSpy = vi
    .spyOn(api, "quote")
    .mockImplementation(() =>
      q instanceof Error ? Promise.reject(q) : Promise.resolve(q),
    );
  vi.spyOn(api, "availability").mockResolvedValue(free(ids));
  return quoteSpy;
}

const problem = (status: number, title: string, retry?: number) =>
  new ApiProblem({ type: "about:blank", title, status, detail: "" }, retry);

beforeEach(() => {
  status = "anonymous";
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("VehicleScreen", () => {
  it("asks the server with +08:00 dates and shows its lines and total", async () => {
    const spy = stub(quote);
    render(<VehicleScreen id={1} query={query} />);
    expect(screen.getByText("Loading your price")).toBeInTheDocument();
    expect(await screen.findByText("Rental, 3 days")).toBeInTheDocument();
    expect(spy).toHaveBeenCalledWith({
      vehicle_id: 1,
      start: "2027-01-15T09:00:00+08:00",
      end: "2027-01-18T09:00:00+08:00",
      return_branch: undefined,
    });
    expect(screen.getByText("PHP 1,500 a day")).toBeInTheDocument();
    // line amount and total are the server's 4,500, shown twice, never computed here
    expect(screen.getAllByRole("img", { name: "4,500" })).toHaveLength(2);
    expect(screen.getByText("Total")).toBeInTheDocument();
    expect(screen.getByText("YB-0001")).toBeInTheDocument();
    expect(
      screen.getAllByText("PUPQC Campus Hub", { exact: false }),
    ).toHaveLength(2);
    expect(
      screen.getByRole("heading", { level: 2, name: "Economy Sedan" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("list", { name: "Booking steps" }).children[0],
    ).toHaveAttribute("aria-current", "step");
  });

  it("works against the real mock without any stubbing", async () => {
    render(<VehicleScreen id={1} query={query} />);
    expect(await screen.findByText(/^Rental, \d+ days?$/)).toBeInTheDocument();
  });

  it("a null drop-off amount shows 'To be set' and is not added to the total", async () => {
    stub({
      ...quote,
      return_branch: "MKT",
      lines: [
        ...quote.lines,
        { code: "DROPOFF", from: "QC", to: "MKT", amount: null },
      ],
      dropoff_fee_pending: true,
    });
    render(<VehicleScreen id={1} query={{ ...query, returnBranch: "MKT" }} />);
    expect(await screen.findByText("To be set")).toBeInTheDocument();
    expect(screen.getByText("Drop-off at another branch")).toBeInTheDocument();
    expect(screen.getByText("Total so far")).toBeInTheDocument();
    expect(
      screen.getByText(/drop-off fee is not set yet/i),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("img", { name: "4,500" })).toHaveLength(2);
  });

  it("anonymous: Reserve goes to sign-in and returns to the review screen", async () => {
    stub(quote);
    render(<VehicleScreen id={1} query={query} />);
    const reserve = await screen.findByRole("link", { name: "Reserve" });
    const review = `/book/review?vehicle=1&${WHEN}&branch=QC`;
    expect(reviewHref(1, query, "QC")).toBe(review);
    expect(reserve).toHaveAttribute(
      "href",
      `/login?next=${encodeURIComponent(review)}`,
    );
    expect(
      screen.getByRole("link", { name: "create an account" }),
    ).toHaveAttribute("href", `/signup?next=${encodeURIComponent(review)}`);
  });

  it("signed in: Reserve goes straight to the review screen with the return branch", async () => {
    status = "authenticated";
    stub({ ...quote, return_branch: "MKT" });
    render(<VehicleScreen id={1} query={{ ...query, returnBranch: "MKT" }} />);
    expect(
      await screen.findByRole("link", { name: "Reserve" }),
    ).toHaveAttribute(
      "href",
      `/book/review?vehicle=1&${WHEN}&branch=QC&return_branch=MKT`,
    );
    expect(screen.queryByText(/create an account/)).not.toBeInTheDocument();
  });

  it("vehicle no longer free: notice, Reserve off with the reason in words", async () => {
    stub(quote, [2]);
    render(<VehicleScreen id={1} query={query} />);
    expect(
      await screen.findByText("Someone just booked this car."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reserve" })).toBeDisabled();
    expect(screen.queryByRole("link", { name: "Reserve" })).toBeNull();
    expect(screen.getByText(/Reserve is off/)).toBeInTheDocument();
  });

  it("offline: plain words and Try again asks the server again", async () => {
    const spy = stub(new ApiNetworkError());
    render(<VehicleScreen id={1} query={query} />);
    expect(
      await screen.findByText("You're offline, or we can't reach the server."),
    ).toBeInTheDocument();
    spy.mockResolvedValue(quote);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Rental, 3 days")).toBeInTheDocument();
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("429: says when to try again from retryAfterSeconds", async () => {
    stub(problem(429, "Too Many Requests", 60));
    render(<VehicleScreen id={1} query={query} />);
    expect(await screen.findByText("Too many tries.")).toBeInTheDocument();
    expect(screen.getByText("Try again in 1 minute.")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Try again" }),
    ).toBeInTheDocument();
  });

  it("409: this car can't be booked, offers search, no retry", async () => {
    stub(problem(409, "Vehicle not available"));
    render(<VehicleScreen id={1} query={query} />);
    expect(
      await screen.findByText("This car can't be booked right now."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(
      screen.getByRole("link", { name: "Back to search" }),
    ).toHaveAttribute("href", `/search?branch=QC&${WHEN}`);
  });

  it("422: plain words, not the server's raw text", async () => {
    stub(problem(422, "Unprocessable Entity"));
    render(<VehicleScreen id={1} query={query} />);
    expect(
      await screen.findByText("We couldn't price these dates."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Unprocessable Entity")).toBeNull();
  });

  it("session expired: sign-in link comes back to this car", async () => {
    stub(new SessionExpiredError());
    render(<VehicleScreen id={1} query={query} />);
    expect(await screen.findByText("Your session ended.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      `/login?next=${encodeURIComponent(`/cars/1?branch=QC&${WHEN}`)}`,
    );
  });

  it("missing or invalid params: plain message and a link to search, no API call", async () => {
    const spy = stub(quote);
    const { rerender } = render(<VehicleScreen id={null} query={query} />);
    expect(screen.getByText("We can't tell which car this is.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Go to search" })).toHaveAttribute(
      "href",
      `/search?branch=QC&${WHEN}`,
    );
    rerender(<VehicleScreen id={1} query={{ ...query, end: "" }} />);
    expect(
      screen.getByText("We need your pick-up and return dates."),
    ).toBeVisible();
    await waitFor(() => expect(spy).not.toHaveBeenCalled());
  });

  it("shows View in 3D with this car's look and plate, and none for a car without a look", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      (() => ({})) as never,
    );
    vi.stubGlobal(
      "Image",
      class {
        onload: (() => void) | null = null;
        set src(_url: string) {
          queueMicrotask(() => this.onload?.());
        }
      },
    );
    const withLook = free([1]);
    withLook.vehicles[0] = {
      ...withLook.vehicles[0],
      look_code: "sedan-red-some_wear",
      paint_color: "red",
      condition: "some_wear",
    } as never;
    const user = userEvent.setup();
    const spy = stub(quote);
    spy.mockClear();
    vi.spyOn(api, "availability").mockResolvedValue(withLook);
    const { unmount } = render(<VehicleScreen id={1} query={query} />);
    await user.click(await screen.findByRole("button", { name: "View in 3D" }));
    const dialog = screen.getByRole("dialog", {
      name: "Economy Sedan YB-0001 in 3D",
    });
    expect(
      await screen.findByText("YB-0001", { selector: ".cv-plate" }),
    ).toBeVisible();
    await waitFor(() =>
      expect(dialog.querySelector("model-viewer")).not.toBeNull(),
    );
    expect(dialog.querySelector("model-viewer")).toHaveAttribute(
      "src",
      "/models/cars/sedan-red-some_wear.glb",
    );
    unmount();

    stub(quote); // availability now has look_code null
    render(<VehicleScreen id={1} query={query} />);
    await screen.findByText("Rental, 3 days");
    expect(screen.queryByRole("button", { name: "View in 3D" })).toBeNull();
  });

  it("retryWait words", () => {
    expect(retryWait(undefined)).toBe("in a minute");
    expect(retryWait(20)).toBe("in 20 seconds");
    expect(retryWait(61)).toBe("in 2 minutes");
  });
});
