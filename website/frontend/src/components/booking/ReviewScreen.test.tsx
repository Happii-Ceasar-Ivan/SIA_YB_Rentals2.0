import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  api,
  ApiNetworkError,
  ApiProblem,
  SessionExpiredError,
  type Quote,
  type ReservationCreated,
} from "@/api";
import type { SearchQuery } from "@/components/search/search-query";
import { ReviewScreen } from "./ReviewScreen";

const h = vi.hoisted(() => ({
  status: "authenticated" as "unknown" | "anonymous" | "authenticated",
  push: vi.fn(),
  replace: vi.fn(),
  reminder: [] as (string | undefined)[],
}));
vi.mock("@/api/session/useSession", () => ({
  useSession: () => ({ status: h.status }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push, replace: h.replace }),
}));
vi.mock("@/components/you/LicenceReminder", () => ({
  LicenceReminder: ({ returnTo }: { returnTo?: string }) => {
    h.reminder.push(returnTo);
    return <p>licence reminder</p>;
  },
}));

const KEY_SLOT = "yb.reserve.idempotency";
const query: SearchQuery = {
  branch: "QC",
  returnBranch: "",
  vehicleClass: "",
  start: "2027-01-15T09:00",
  end: "2027-01-18T09:00",
};
const HERE =
  "/book/review?vehicle=1&start=2027-01-15T09%3A00&end=2027-01-18T09%3A00&branch=QC";
const START = "2027-01-15T09:00:00+08:00";
const END = "2027-01-18T09:00:00+08:00";

const quote: Quote = {
  vehicle_id: 1,
  vehicle_class: "ECONOMY_SEDAN",
  start: START,
  end: END,
  currency: "PHP",
  days: 3,
  pickup_branch: "QC",
  return_branch: "QC",
  lines: [{ code: "RENTAL", quantity: 3, unit_amount: 1500, amount: 4500 }],
  amount: 4500,
  dropoff_fee_pending: false,
};

const created: ReservationCreated = {
  reservation_id: "11111111-1111-4111-8111-111111111111",
  status: "PENDING_PAYMENT",
  amount: 4500,
  vehicle_id: 1,
  start: START,
  end: END,
  invoice_id: "22222222-2222-4222-8222-222222222222",
  pickup_branch: "QC",
  return_branch: "QC",
  lines: quote.lines,
  dropoff_fee_pending: false,
  hold_expires_at: "2026-12-06T10:15:00+08:00",
};

const problem = (
  status: number,
  extra: Record<string, unknown> = {},
  retry?: number,
) =>
  new ApiProblem(
    { type: "about:blank", title: "x", status, detail: "", ...extra },
    retry,
  );

const reserveSpy = () => vi.spyOn(api, "reserve");
const keys = (spy: ReturnType<typeof reserveSpy>) =>
  spy.mock.calls.map((c) => c[1]);

async function ready(q: Quote = quote, at: SearchQuery = query) {
  const quoteSpy = vi.spyOn(api, "quote").mockResolvedValue(q);
  render(<ReviewScreen id={1} query={at} />);
  await screen.findByText("Rental, 3 days");
  return quoteSpy;
}
const reserveButton = () => screen.getByRole("button", { name: /^Reserv/ });

beforeEach(() => {
  h.status = "authenticated";
  h.push.mockReset();
  h.replace.mockReset();
  h.reminder = [];
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ReviewScreen: page", () => {
  it("a missing car or dates gives a plain message and a link to search", () => {
    const spy = vi.spyOn(api, "quote");
    const { unmount } = render(<ReviewScreen id={null} query={query} />);
    expect(
      screen.getByText("We can't tell which car this is."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to search" })).toHaveAttribute(
      "href",
      "/search?branch=QC&start=2027-01-15T09%3A00&end=2027-01-18T09%3A00",
    );
    unmount();
    render(<ReviewScreen id={1} query={{ ...query, end: "" }} />);
    expect(
      screen.getByText("We need your pick-up and return dates."),
    ).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
    expect(h.replace).not.toHaveBeenCalled();
  });

  it("a guest goes to sign-in with next = this page, but only once the session is known", async () => {
    vi.spyOn(api, "quote").mockResolvedValue(quote);
    h.status = "unknown";
    const { rerender } = render(<ReviewScreen id={1} query={query} />);
    expect(screen.getByText("Loading your price")).toBeInTheDocument();
    expect(h.replace).not.toHaveBeenCalled();
    h.status = "anonymous";
    rerender(<ReviewScreen id={1} query={query} />);
    await waitFor(() =>
      expect(h.replace).toHaveBeenCalledWith(
        `/login?next=${encodeURIComponent(HERE)}`,
      ),
    );
    expect(screen.queryByRole("button", { name: /^Reserve/ })).toBeNull();
  });

  it("shows a skeleton, then a fresh server quote, the trip and the licence reminder", async () => {
    let resolve!: (q: Quote) => void;
    const spy = vi
      .spyOn(api, "quote")
      .mockReturnValue(new Promise<Quote>((r) => (resolve = r)));
    render(<ReviewScreen id={1} query={query} />);
    expect(screen.getByText("Loading your price")).toBeInTheDocument();
    expect(spy).toHaveBeenCalledWith({
      vehicle_id: 1,
      start: START,
      end: END,
      return_branch: undefined,
    });
    await act(async () => resolve(quote));
    expect(screen.getByText("Rental, 3 days")).toBeInTheDocument();
    // the server's 4,500 shown for the line and the total, never computed here
    expect(screen.getAllByRole("img", { name: "4,500" })).toHaveLength(2);
    expect(
      screen.getByRole("heading", { level: 2, name: "Economy Sedan" }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText("PUPQC Campus Hub", { exact: false }),
    ).toHaveLength(2);
    expect(screen.getByText("licence reminder")).toBeInTheDocument();
    expect(h.reminder.at(-1)).toBe(HERE);
    const steps = screen.getByRole("list", { name: "Booking steps" });
    expect(steps.children[2]).toHaveAttribute("aria-current", "step");
    expect(reserveButton()).toBeEnabled();
  });

  it("a null drop-off fee is 'To be set' with the pending note; the total is the server's", async () => {
    await ready(
      {
        ...quote,
        return_branch: "MKT",
        lines: [
          ...quote.lines,
          { code: "DROPOFF", from: "QC", to: "MKT", amount: null },
        ],
        dropoff_fee_pending: true,
      },
      { ...query, returnBranch: "MKT" },
    );
    expect(screen.getByText("To be set")).toBeInTheDocument();
    expect(screen.getByText("Total so far")).toBeInTheDocument();
    expect(
      screen.getByText(/The drop-off fee is not set yet/),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("img", { name: "4,500" })).toHaveLength(2);
  });

  it("a quote that fails offline offers 'Try again', which asks the server again", async () => {
    const spy = vi
      .spyOn(api, "quote")
      .mockRejectedValueOnce(new ApiNetworkError())
      .mockResolvedValueOnce(quote);
    render(<ReviewScreen id={1} query={query} />);
    expect(
      await screen.findByText("You're offline, or we can't reach the server."),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Rental, 3 days")).toBeInTheDocument();
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe("ReviewScreen: Reserve", () => {
  it("sends the trip with an Idempotency-Key and goes to the pay step; repeat clicks are ignored", async () => {
    await ready(quote, { ...query, returnBranch: "MKT" });
    let resolve!: (c: ReservationCreated) => void;
    const spy = reserveSpy().mockReturnValue(
      new Promise<ReservationCreated>((r) => (resolve = r)),
    );
    const user = userEvent.setup();
    const button = reserveButton();
    await user.click(button);
    await user.click(button);
    await user.dblClick(button);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(
      { vehicle_id: 1, start: START, end: END, return_branch: "MKT" },
      expect.stringMatching(/^[0-9a-f-]{36}$/),
    );
    expect(reserveButton()).toHaveTextContent("Reserving");
    await act(async () => resolve(created));
    expect(h.push).toHaveBeenCalledWith(`/book/pay/${created.reservation_id}`);
    expect(window.sessionStorage.getItem(KEY_SLOT)).toBeNull();
  });

  it("offline: says it was not sent twice, and 'Try again' reuses the SAME key", async () => {
    await ready();
    const spy = reserveSpy()
      .mockRejectedValueOnce(new ApiNetworkError())
      .mockResolvedValueOnce(created);
    const user = userEvent.setup();
    await user.click(reserveButton());
    const notice = await screen.findByRole("alert");
    expect(notice).toHaveTextContent("You're offline");
    expect(notice).toHaveTextContent("not sent twice");
    expect(window.sessionStorage.getItem(KEY_SLOT)).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(h.push).toHaveBeenCalled());
    expect(spy).toHaveBeenCalledTimes(2);
    const [first, second] = keys(spy);
    expect(second).toBe(first);
  });

  it("a refresh after a lost answer still sends the same key (it lives in sessionStorage)", async () => {
    await ready();
    const spy = reserveSpy().mockRejectedValueOnce(new ApiNetworkError());
    await userEvent.click(reserveButton());
    await screen.findByRole("alert");
    // "refresh": the page is gone, a new screen opens for the same URL
    cleanup();
    spy.mockResolvedValueOnce(created);
    render(<ReviewScreen id={1} query={query} />);
    await screen.findByText("Rental, 3 days");
    await userEvent.click(reserveButton());
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    expect(keys(spy)[1]).toBe(keys(spy)[0]);
  });

  it("409: plain words, Reserve off, key cleared, and the server's next free cars of the same class", async () => {
    await ready();
    reserveSpy().mockRejectedValue(problem(409, { vehicle_id: 1 }));
    const avail = vi.spyOn(api, "availability").mockResolvedValue({
      start: START,
      end: END,
      count: 1,
      vehicles: [
        {
          id: 4,
          plate: "YB-0004",
          vehicle_class: "ECONOMY_SEDAN",
          branch: "QC",
          daily_rate: 1500,
          look_code: null,
          paint_color: null,
          condition: null,
        },
      ],
    });
    await userEvent.click(reserveButton());
    expect(
      await screen.findByText("Someone just booked this car."),
    ).toBeInTheDocument();
    expect(avail).toHaveBeenCalledWith({
      start: START,
      end: END,
      branch: "QC",
      vehicle_class: "ECONOMY_SEDAN",
    });
    const link = await screen.findByRole("link", { name: /YB-0004/ });
    expect(link).toHaveAttribute(
      "href",
      "/cars/4?branch=QC&class=ECONOMY_SEDAN&start=2027-01-15T09%3A00&end=2027-01-18T09%3A00",
    );
    expect(reserveButton()).toBeDisabled();
    expect(window.sessionStorage.getItem(KEY_SLOT)).toBeNull();
  });

  it("409 with no other free car says so and links back to search", async () => {
    await ready();
    reserveSpy().mockRejectedValue(problem(409));
    vi.spyOn(api, "availability").mockResolvedValue({
      start: START,
      end: END,
      count: 0,
      vehicles: [],
    });
    await userEvent.click(reserveButton());
    expect(
      await screen.findByText(/No other Economy Sedan is free/),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("link", { name: "Back to search" }).length,
    ).toBeGreaterThan(0);
  });

  it("422: each field in plain words (code checked first), never the raw server text; key cleared", async () => {
    await ready();
    reserveSpy().mockRejectedValue(
      problem(422, {
        errors: [
          { code: "SOMETHING_NEW" },
          { field: "body.start", msg: "RAW zod text" },
          { field: "return_branch", msg: "RAW unknown branch" },
          { field: "end", msg: "RAW" },
        ],
      }),
    );
    await userEvent.click(reserveButton());
    const notice = await screen.findByRole("alert");
    expect(notice).toHaveTextContent("We couldn't reserve with these details.");
    expect(notice).toHaveTextContent("Check the pick-up date and time.");
    expect(notice).toHaveTextContent("Check the return date and time.");
    expect(notice).toHaveTextContent("Choose a return branch from the list.");
    expect(notice).toHaveTextContent(
      "Something about this booking is not allowed.",
    );
    expect(notice).not.toHaveTextContent("RAW");
    expect(window.sessionStorage.getItem(KEY_SLOT)).toBeNull();
  });

  it("422 without errors[] (for example a reused key) gives one plain message", async () => {
    await ready();
    reserveSpy().mockRejectedValue(problem(422));
    await userEvent.click(reserveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Go back to search and choose the car again.",
    );
  });

  it("429: 'try again in 20 seconds', Reserve off until then, and the same key after", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await ready();
    const spy = reserveSpy()
      .mockRejectedValueOnce(problem(429, {}, 20))
      .mockResolvedValueOnce(created);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(reserveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Try again in 20 seconds.",
    );
    expect(reserveButton()).toBeDisabled();
    await user.click(reserveButton());
    expect(spy).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTime(19_000));
    expect(reserveButton()).toBeDisabled();
    await act(async () => vi.advanceTimersByTime(1_500));
    expect(reserveButton()).toBeEnabled();
    await user.click(reserveButton());
    await waitFor(() => expect(h.push).toHaveBeenCalled());
    expect(keys(spy)[1]).toBe(keys(spy)[0]);
  });

  it("429 without Retry-After waits a minute", async () => {
    await ready();
    reserveSpy().mockRejectedValue(problem(429));
    await userEvent.click(reserveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Try again in a minute.",
    );
    expect(reserveButton()).toBeDisabled();
  });

  it("session expired: asks to sign in and come back to this page", async () => {
    await ready();
    reserveSpy().mockRejectedValue(new SessionExpiredError());
    await userEvent.click(reserveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your session ended.",
    );
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      `/login?next=${encodeURIComponent(HERE)}`,
    );
    // the key is kept, so the booking after sign-in replays instead of doubling
    expect(window.sessionStorage.getItem(KEY_SLOT)).not.toBeNull();
  });

  it("a server error keeps the key and offers 'Try again'", async () => {
    await ready();
    const spy = reserveSpy()
      .mockRejectedValueOnce(problem(503))
      .mockResolvedValueOnce(created);
    await userEvent.click(reserveButton());
    await userEvent.click(
      await screen.findByRole("button", { name: "Try again" }),
    );
    await waitFor(() => expect(h.push).toHaveBeenCalled());
    expect(keys(spy)[1]).toBe(keys(spy)[0]);
  });
});
