import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiNetworkError, ApiProblem } from "@/api";
import type { DeskBooking, DeskBookingPage } from "@/api";
import { DeskFindScreen } from "./DeskFindScreen";
import { checkTerm } from "./find-text";

const h = vi.hoisted(() => ({
  status: "authenticated",
  role: "branch_staff",
  branch: "QC" as string | null,
  push: vi.fn(),
}));

vi.mock("@/api/session/useSession", () => ({
  useSession: () => ({
    status: h.status,
    user: { role: h.role, branch: h.branch, name: "Desk staff" },
  }),
}));
vi.mock("@/config", () => ({ useMocks: true }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push }),
}));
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

const RENTAL_ID = "00000000-0000-4000-8000-0000000000c1";

function row(n: number, over: Partial<DeskBooking> = {}): DeskBooking {
  const id = `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
  return {
    id,
    reference: id.slice(0, 8),
    plate: `YB-${String(n).padStart(4, "0")}`,
    vehicle_class: "SEDAN",
    pickup_branch: "QC",
    return_branch: "QC",
    start_at: "2026-12-08T09:00:00+08:00",
    end_at: "2026-12-10T09:00:00+08:00",
    status: "CONFIRMED",
    amount: 3000,
    customer_name: `Customer ${n}`,
    ...over,
  } as DeskBooking;
}
const page = (
  items: DeskBooking[],
  total = items.length,
  offset = 0,
): DeskBookingPage => ({ items, total, limit: 20, offset });
const problem = (status: number, extra: Record<string, unknown> = {}) =>
  new ApiProblem({ type: "about:blank", title: "Nope", status, ...extra });

async function search(user: ReturnType<typeof userEvent.setup>, term: string) {
  await user.type(screen.getByLabelText("Reference, plate or name"), term);
  await user.click(screen.getByRole("button", { name: "Search" }));
}

beforeEach(() => {
  vi.restoreAllMocks();
  h.status = "authenticated";
  h.role = "branch_staff";
  h.branch = "QC";
  h.push.mockClear();
});

describe("checkTerm", () => {
  it("rejects under 3, over 64 and bad characters, accepts names with ñ, dot, hyphen, apostrophe", () => {
    expect(checkTerm("ab").ok).toBe(false);
    expect(checkTerm("a".repeat(65)).ok).toBe(false);
    expect(checkTerm("ab<c").ok).toBe(false);
    for (const good of ["Peña", "O'Neil-Jr.", "0d9c8b7a"])
      expect(checkTerm(good)).toEqual({ ok: true, term: good });
  });
});

describe("DeskFindScreen", () => {
  it("too-short term shows the hint and sends no request", async () => {
    const user = userEvent.setup();
    const spy = vi.spyOn(api, "searchBranchBookings");
    render(<DeskFindScreen />);
    const input = screen.getByLabelText("Reference, plate or name");
    await user.type(input, "ab{Enter}");
    expect(screen.getByText(/Enter 3 to 64 letters/)).toBeVisible();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(spy).not.toHaveBeenCalled();
  });

  it("searches the session branch only", async () => {
    const user = userEvent.setup();
    const spy = vi
      .spyOn(api, "searchBranchBookings")
      .mockResolvedValue(page([row(1)]));
    render(<DeskFindScreen />);
    await search(user, "Maria");
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    expect(spy).toHaveBeenCalledWith("QC", {
      q: "Maria",
      limit: 20,
      offset: 0,
    });
  });

  it("shows rows and announces the count", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "searchBranchBookings").mockResolvedValue(
      page([row(1), row(2)]),
    );
    render(<DeskFindScreen />);
    await search(user, "Customer");
    expect(await screen.findByText("Customer 1")).toBeVisible();
    const body = screen.getAllByRole("rowgroup")[1];
    expect(within(body).getAllByRole("row")).toHaveLength(2);
    expect(screen.getByRole("status")).toHaveTextContent("2 bookings found");
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("empty result shows plain empty text", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "searchBranchBookings").mockResolvedValue(page([]));
    render(<DeskFindScreen />);
    await search(user, "Nobody");
    expect(await screen.findByText(/No bookings match/)).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("No bookings found");
  });

  it("403 from another branch shows plain words, not the term", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "searchBranchBookings").mockRejectedValue(problem(403));
    render(<DeskFindScreen />);
    await search(user, "Maria Secret");
    expect(
      await screen.findByText(
        "You can only search bookings at your own branch.",
      ),
    ).toBeVisible();
    expect(document.body.textContent).not.toContain("Maria Secret");
  });

  it("404 reads like 403", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "searchBranchBookings").mockRejectedValue(problem(404));
    render(<DeskFindScreen />);
    await search(user, "Maria");
    expect(
      await screen.findByText(
        "You can only search bookings at your own branch.",
      ),
    ).toBeVisible();
  });

  it("429 shows the wait text", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "searchBranchBookings").mockRejectedValue(
      new ApiProblem({ type: "about:blank", title: "Slow", status: 429 }, 120),
    );
    render(<DeskFindScreen />);
    await search(user, "Maria");
    expect(await screen.findByText("Too many searches.")).toBeVisible();
    expect(screen.getByText("Try again in about 2 minutes.")).toBeVisible();
  });

  it("422 never shows the server message", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "searchBranchBookings").mockRejectedValue(
      problem(422, {
        detail: "SECRET-detail",
        errors: [{ field: "q", msg: "SECRET-msg" }],
      }),
    );
    render(<DeskFindScreen />);
    await search(user, "Maria");
    expect(
      await screen.findByText("The search text was not accepted."),
    ).toBeVisible();
    expect(document.body.textContent).not.toContain("SECRET");
  });

  it("503 shows the unavailable text", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "searchBranchBookings").mockRejectedValue(problem(503));
    render(<DeskFindScreen />);
    await search(user, "Maria");
    expect(
      await screen.findByText("Booking search is unavailable right now."),
    ).toBeVisible();
  });

  it("network error shows the offline text", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "searchBranchBookings").mockRejectedValue(
      new ApiNetworkError(),
    );
    render(<DeskFindScreen />);
    await search(user, "Maria");
    expect(
      await screen.findByText(/You're offline, or we can't reach the server/),
    ).toBeVisible();
  });

  it("term never written to storage, URL or console", async () => {
    const user = userEvent.setup();
    const term = "Zorbatron";
    const spies = [
      vi.spyOn(Storage.prototype, "setItem"),
      vi.spyOn(console, "log"),
      vi.spyOn(console, "info"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "debug"),
      vi.spyOn(window.history, "pushState"),
      vi.spyOn(window.history, "replaceState"),
    ];
    vi.spyOn(api, "searchBranchBookings")
      .mockResolvedValueOnce(page([row(1)]))
      .mockRejectedValueOnce(problem(403));
    render(<DeskFindScreen />);
    await search(user, term);
    await screen.findByText("Customer 1");
    await user.click(screen.getByRole("button", { name: "Search" }));
    await screen.findByText("You can only search bookings at your own branch.");
    for (const spy of spies)
      for (const call of spy.mock.calls)
        expect(JSON.stringify(call)).not.toContain(term);
    expect(window.location.search).toBe("");
    expect(window.location.href).not.toContain(term);
  });

  it("unmount clears the term", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "searchBranchBookings").mockResolvedValue(page([row(1)]));
    const first = render(<DeskFindScreen />);
    await search(user, "Maria");
    await screen.findByText("Customer 1");
    first.unmount();
    render(<DeskFindScreen />);
    expect(screen.getByLabelText("Reference, plate or name")).toHaveValue("");
  });

  it("stale answer is ignored", async () => {
    const user = userEvent.setup();
    let resolveFirst!: (value: DeskBookingPage) => void;
    vi.spyOn(api, "searchBranchBookings")
      .mockReturnValueOnce(
        new Promise<DeskBookingPage>((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockResolvedValueOnce(page([row(2, { customer_name: "Second Row" })]));
    render(<DeskFindScreen />);
    await search(user, "First");
    await user.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("Second Row")).toBeVisible();
    await act(async () => {
      resolveFirst(page([row(1, { customer_name: "First Row" })]));
    });
    expect(screen.getByText("Second Row")).toBeVisible();
    expect(screen.queryByText("First Row")).toBeNull();
  });

  it("Show more appends with offset 20 and focuses the first new row", async () => {
    const user = userEvent.setup();
    const firstRows = Array.from({ length: 20 }, (_, i) => row(i + 1));
    const moreRows = Array.from({ length: 5 }, (_, i) => row(i + 21));
    const spy = vi
      .spyOn(api, "searchBranchBookings")
      .mockResolvedValueOnce(page(firstRows, 25))
      .mockResolvedValueOnce(page(moreRows, 25, 20));
    render(<DeskFindScreen />);
    await search(user, "Customer");
    await user.click(await screen.findByRole("button", { name: "Show more" }));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    expect(spy).toHaveBeenLastCalledWith("QC", {
      q: "Customer",
      limit: 20,
      offset: 20,
    });
    const body = screen.getAllByRole("rowgroup")[1];
    await waitFor(() =>
      expect(within(body).getAllByRole("row")).toHaveLength(25),
    );
    expect(
      screen.getByRole("button", {
        name: `Open booking ${moreRows[0].reference}`,
      }),
    ).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it.each([
    ["READY", "release"],
    ["RELEASED", "return"],
    ["OVERDUE", "return"],
  ] as const)("Open on a %s rental goes to %s", async (status, screen_) => {
    const user = userEvent.setup();
    const found = row(1);
    vi.spyOn(api, "searchBranchBookings").mockResolvedValue(page([found]));
    const find = vi
      .spyOn(api, "findRental")
      .mockResolvedValue({ items: [{ rental_id: RENTAL_ID, status }] });
    render(<DeskFindScreen />);
    await search(user, "Customer");
    await user.click(
      await screen.findByRole("button", {
        name: `Open booking ${found.reference}`,
      }),
    );
    await waitFor(() =>
      expect(h.push).toHaveBeenCalledWith(`/desk/${screen_}/${RENTAL_ID}`),
    );
    expect(find).toHaveBeenCalledWith(found.id);
  });

  it("Open with no waiting rental shows the row message and does not navigate", async () => {
    const user = userEvent.setup();
    const found = row(1);
    vi.spyOn(api, "searchBranchBookings").mockResolvedValue(page([found]));
    vi.spyOn(api, "findRental").mockResolvedValue({ items: [] });
    render(<DeskFindScreen />);
    await search(user, "Customer");
    const open = await screen.findByRole("button", {
      name: `Open booking ${found.reference}`,
    });
    await user.click(open);
    expect(
      await screen.findByText(
        "No rental is waiting for release or return on this booking.",
      ),
    ).toBeVisible();
    expect(h.push).not.toHaveBeenCalled();
    expect(open).toBeEnabled();
  });

  it("non-branch roles see the branch-staff notice and no request", () => {
    h.role = "fleet_admin";
    const spy = vi.spyOn(api, "searchBranchBookings");
    render(<DeskFindScreen />);
    expect(screen.getByText("This desk is for branch staff.")).toBeVisible();
    expect(screen.queryByLabelText("Reference, plate or name")).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it("staff without a branch see the no-branch notice", () => {
    h.branch = null;
    const spy = vi.spyOn(api, "searchBranchBookings");
    render(<DeskFindScreen />);
    expect(
      screen.getByText("Your staff account has no assigned branch."),
    ).toBeVisible();
    expect(spy).not.toHaveBeenCalled();
  });

  it("input has a label, no name attribute and autocomplete off", () => {
    render(<DeskFindScreen />);
    const input = screen.getByLabelText("Reference, plate or name");
    expect(input).not.toHaveAttribute("name");
    expect(input).toHaveAttribute("autocomplete", "off");
    expect(input).toHaveAttribute("type", "search");
  });
});
