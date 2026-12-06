import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiNetworkError,
  ApiProblem,
  SessionExpiredError,
  type Invoice,
  type Reservation,
} from "@/api";
import { DoneScreen } from "./DoneScreen";
import type { PaySnapshot } from "./pay-view";
import { INV, RES, expired, snap } from "./test-fixtures";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

function server(first: PaySnapshot | Error) {
  let answer: PaySnapshot | Error = first;
  const get = <K extends keyof PaySnapshot>(k: K) =>
    vi.fn(async () => {
      if (answer instanceof Error) throw answer;
      return structuredClone(answer[k]);
    });
  const client = {
    reservation: get("reservation") as unknown as (
      id: string,
    ) => Promise<Reservation>,
    invoice: get("invoice") as unknown as (id: string) => Promise<Invoice>,
  };
  return {
    client,
    set: (a: PaySnapshot | Error) => {
      answer = a;
    },
    show: (status?: "anonymous") =>
      render(
        <DoneScreen
          id={RES}
          options={{ client, sessionStatus: status ?? "authenticated" }}
        />,
      ),
  };
}
const problem = (status: number, retry?: number) =>
  new ApiProblem({ type: "about:blank", title: "Nope", status }, retry);
const paid = () =>
  snap(
    { status: "CONFIRMED", hold_expires_at: null },
    {
      status: "PAID",
      paid_at: "2026-12-06T10:08:00+08:00",
    },
  );

beforeEach(() => replace.mockClear());

describe("/book/done/[id]", () => {
  it("CONFIRMED: reference, car, dates, branches and the server's paid total as a lit numeral", async () => {
    const s = server(paid());
    s.show();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Booked" }),
    ).toBeInTheDocument();
    const steps = screen.getByRole("list", { name: "Booking steps" });
    // Paid and confirmed: all four steps are complete, none is current.
    expect(within(steps).getAllByText(/completed/)).toHaveLength(4);
    expect(screen.getByText(RES)).toBeInTheDocument();
    expect(screen.getByText("Economy Sedan")).toBeInTheDocument();
    expect(screen.getByText(/9:00 am, 15 Jan 2027/)).toBeInTheDocument();
    expect(screen.getByText(/9:00 am, 18 Jan 2027/)).toBeInTheDocument();
    expect(screen.getAllByText(/Makati Business District/)).toHaveLength(2);
    expect(screen.getByRole("img", { name: "4,500" })).toBeInTheDocument();
    expect(screen.getByText("Paid")).toBeInTheDocument();
    expect(s.client.invoice).toHaveBeenCalledWith(INV);
    expect(screen.getByRole("link", { name: "My bookings" })).toHaveAttribute(
      "href",
      "/account/bookings",
    );
  });

  it("not CONFIRMED yet (not paid): 'not paid yet' with a link to the pay page, no booking details", async () => {
    const s = server(snap());
    s.show();
    expect(
      await screen.findByRole("heading", { name: "Not paid yet" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to payment" })).toHaveAttribute(
      "href",
      `/book/pay/${RES}`,
    );
    expect(screen.queryByText("Booked")).not.toBeInTheDocument();
  });

  it("invoice PAID but the reservation not CONFIRMED: still confirming, never 'Booked'", async () => {
    const s = server(snap({}, { status: "PAID" }));
    s.show();
    expect(await screen.findByText(/We have your payment/)).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Booked" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to payment" })).toBeVisible();
  });

  it("hold ended / refunded", async () => {
    const s = server(snap(expired.r, expired.i));
    const { unmount } = s.show();
    expect(
      await screen.findByText(/cancelled or its hold ended/),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Search again/ })).toBeVisible();
    unmount();
    s.set(snap({}, { status: "REFUNDED" }));
    s.show();
    expect(await screen.findByText(/payment was refunded/)).toBeInTheDocument();
  });

  it.each([404, 403])("%i: not found", async (status) => {
    const s = server(problem(status));
    s.show();
    expect(
      await screen.findByText(/couldn.t find this booking/),
    ).toBeInTheDocument();
  });

  it("offline: Problem notice, Try again reads again", async () => {
    const s = server(new ApiNetworkError());
    s.show();
    expect(await screen.findByRole("alert")).toHaveTextContent("offline");
    s.set(paid());
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("heading", { name: "Booked" }),
    ).toBeInTheDocument();
  });

  it("429 says when to try again", async () => {
    const s = server(problem(429, 45));
    s.show();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Try again in 45 seconds.",
    );
  });

  it("signed out and session expiry go to sign-in with this page as next", async () => {
    const next = `/login?next=${encodeURIComponent(`/book/done/${RES}`)}`;
    const s = server(paid());
    const first = s.show("anonymous");
    expect(
      await screen.findByRole("link", { name: "Sign in" }),
    ).toHaveAttribute("href", next);
    expect(replace).toHaveBeenCalledWith(next);
    first.unmount();
    replace.mockClear();
    const e = server(new SessionExpiredError());
    e.show();
    await waitFor(() => expect(replace).toHaveBeenCalledWith(next));
    expect(await screen.findByRole("link", { name: "Sign in" })).toBeVisible();
  });
});
