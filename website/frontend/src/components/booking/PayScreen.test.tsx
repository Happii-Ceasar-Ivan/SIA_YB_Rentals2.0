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
import { PayScreen } from "./PayScreen";
import type { PaySnapshot } from "./pay-view";
import type { PayPageOptions } from "./usePayPage";
import { INV, NOW, RES, expired, refund, snap } from "./test-fixtures";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

// A fake server plus a fake clock. `answer` is what the next GET returns (or throws).
function server(first: PaySnapshot | Error) {
  let answer: PaySnapshot | Error = first;
  let t = NOW;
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
    checkout: vi.fn(async () => ({
      checkout_url: `http://localhost:8003/checkout/tok-${INV}`,
      expires_at: "2026-12-06T10:30:00+08:00",
      invoice_id: INV,
      amount: 4500,
      currency: "PHP" as const,
    })),
  };
  const navigate = vi.fn();
  const options: PayPageOptions = {
    client,
    sessionStatus: "authenticated",
    now: () => t,
    tickMs: 10,
    expiryReadsMs: [0, 30],
    navigate,
  };
  return {
    client,
    navigate,
    options,
    set: (a: PaySnapshot | Error) => {
      answer = a;
    },
    advance: (ms: number) => {
      t += ms;
    },
  };
}

const show = (s: ReturnType<typeof server>, status?: "anonymous") =>
  render(
    <PayScreen
      id={RES}
      options={status ? { ...s.options, sessionStatus: status } : s.options}
    />,
  );
const problem = (status: number, retry?: number) =>
  new ApiProblem({ type: "about:blank", title: "Nope", status }, retry);
const heading = () => screen.getByRole("heading", { level: 1 });
const confirmed = () =>
  snap({ status: "CONFIRMED", hold_expires_at: null }, { status: "PAID" });

beforeEach(() => replace.mockClear());

describe("/book/pay/[id]", () => {
  it("is step 4 (Pay) and shows the car, dates, branches, lines and the server's total", async () => {
    const s = server(snap());
    show(s);
    expect(await screen.findByText("Economy Sedan")).toBeInTheDocument();
    const steps = screen.getByRole("list", { name: "Booking steps" });
    expect(within(steps).getAllByRole("listitem")[3]).toHaveAttribute(
      "aria-current",
      "step",
    );
    expect(heading()).toHaveTextContent("Pay for your booking");
    expect(screen.getAllByText(/Makati Business District/)).toHaveLength(2);
    expect(screen.getByText(/9:00 am, 15 Jan 2027/)).toBeInTheDocument();
    expect(screen.getByText(/9:00 am, 18 Jan 2027/)).toBeInTheDocument();
    expect(screen.getByText("Rental, 3 days")).toBeInTheDocument();
    expect(screen.getByText("PHP 1,500 a day")).toBeInTheDocument();
    // line amount and total are both the server's 4,500
    expect(screen.getAllByRole("img", { name: "4,500" })).toHaveLength(2);
    expect(screen.getByText("Total")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Pay PHP 4,500" }),
    ).toBeInTheDocument();
    // it read the reservation, then the invoice named by the reservation
    expect(s.client.reservation).toHaveBeenCalledWith(RES);
    expect(s.client.invoice).toHaveBeenCalledWith(INV);
  });

  it("a line with no amount reads 'To be set' and is not added into the total", async () => {
    const s = server(
      snap(
        { dropoff_fee_pending: true, return_branch: "QC" },
        {
          amount: 4500,
          lines: [
            {
              id: 1,
              code: "RENTAL",
              quantity: 3,
              unit_amount: 1500,
              amount: 4500,
            },
            {
              id: 2,
              code: "DROPOFF",
              quantity: 1,
              unit_amount: null,
              amount: null,
              to: "QC",
            },
          ],
        },
      ),
    );
    show(s);
    expect(await screen.findByText("To be set")).toBeInTheDocument();
    expect(screen.getByText("Drop-off at another branch")).toBeInTheDocument();
    expect(screen.getByText("Total so far")).toBeInTheDocument();
    expect(screen.getAllByRole("img", { name: "4,500" })).toHaveLength(2);
  });

  it("counts down from the server's hold_expires_at, silently, and speaks only at thresholds", async () => {
    const s = server(snap());
    show(s);
    await screen.findByText("10:00");
    const status = () =>
      screen.getByText(/to pay\.$/, { selector: "span[role=status]" });
    expect(status()).toHaveTextContent("10 minutes left to pay.");
    expect(screen.getByText(/at 10:15 am, 6 Dec 2026/)).toBeInTheDocument();
    // the visible clock is hidden from screen readers
    expect(screen.getByText("10:00")).toHaveAttribute("aria-hidden", "true");

    s.advance(61_000);
    await screen.findByText("8:59");
    expect(status()).toHaveTextContent("10 minutes left to pay."); // unchanged

    s.advance(4 * 60_000); // 4:59 left: crossed 5 minutes
    await screen.findByText("4:59");
    expect(status()).toHaveTextContent("5 minutes left to pay.");

    s.advance(4 * 60_000 + 30_000); // 29 s left
    await screen.findByText("0:29");
    expect(status()).toHaveTextContent("30 seconds left to pay.");
  });

  it("Pay asks for the checkout, navigates, and stays busy", async () => {
    const s = server(snap());
    show(s);
    const pay = await screen.findByRole("button", { name: "Pay PHP 4,500" });
    await userEvent.click(pay);
    expect(s.client.checkout).toHaveBeenCalledWith(INV);
    expect(s.navigate).toHaveBeenCalledWith(
      `http://localhost:8003/checkout/tok-${INV}`,
    );
    expect(pay).toHaveAttribute("aria-busy", "true");
    await userEvent.click(pay); // repeat click is ignored
    expect(s.client.checkout).toHaveBeenCalledTimes(1);
  });

  it("a provider outage shows plain words, nothing navigates, Pay is usable again", async () => {
    const s = server(snap());
    s.client.checkout.mockRejectedValueOnce(problem(502));
    show(s);
    await userEvent.click(
      await screen.findByRole("button", { name: "Pay PHP 4,500" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The payment provider is not answering.",
    );
    expect(s.navigate).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Pay PHP 4,500" }),
    ).not.toHaveAttribute("aria-busy");
  });

  it("a 429 on Pay says how long to wait", async () => {
    const s = server(snap());
    s.client.checkout.mockRejectedValueOnce(problem(429, 30));
    show(s);
    await userEvent.click(
      await screen.findByRole("button", { name: "Pay PHP 4,500" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Wait 30 seconds, then try again.",
    );
  });

  it("session ended during Pay: offers sign-in with a way back", async () => {
    const s = server(snap());
    s.client.checkout.mockRejectedValueOnce(new SessionExpiredError());
    show(s);
    await userEvent.click(
      await screen.findByRole("button", { name: "Pay PHP 4,500" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your session has ended.",
    );
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      `/login?next=${encodeURIComponent(`/book/pay/${RES}`)}`,
    );
  });

  it("Pay answers 409 VOID: re-reads the server and shows the hold ended", async () => {
    const s = server(snap());
    s.client.checkout.mockRejectedValueOnce(
      new ApiProblem({
        type: "about:blank",
        title: "Conflict",
        status: 409,
        invoice_status: "VOID",
      }),
    );
    show(s);
    const pay = await screen.findByRole("button", { name: "Pay PHP 4,500" });
    s.set(snap(expired.r, expired.i));
    await userEvent.click(pay);
    expect(
      await screen.findByText(/Your hold ended at 10:15 am, 6 Dec 2026\./),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Pay PHP/ }),
    ).not.toBeInTheDocument();
  });

  it("the hold runs out while the page is open: Pay goes away, the server is asked again", async () => {
    const s = server(snap());
    show(s);
    await screen.findByRole("button", { name: "Pay PHP 4,500" });
    const reads = () =>
      (s.client.reservation as ReturnType<typeof vi.fn>).mock.calls.length;
    const before = reads();
    s.set(snap(expired.r, expired.i)); // billing voids the invoice
    s.advance(10 * 60_000 + 1000);
    expect(
      await screen.findByText(/Your hold ended at 10:15 am, 6 Dec 2026\./),
    ).toBeInTheDocument();
    expect(screen.getByText(/The car may still be free\./)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Pay PHP/ }),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    const again = screen.getByRole("link", {
      name: "Search again with the same dates",
    });
    expect(again).toHaveAttribute(
      "href",
      "/search?branch=MKT&class=ECONOMY_SEDAN&start=2027-01-15T09%3A00&end=2027-01-18T09%3A00",
    );
  });

  it("the hold ran out on the clock but the server says it was paid in time: shows the booking link", async () => {
    const s = server(snap());
    show(s);
    await screen.findByRole("button", { name: "Pay PHP 4,500" });
    s.set(confirmed());
    s.advance(10 * 60_000 + 1000);
    expect(
      await screen.findByRole("link", { name: "See your booking" }),
    ).toHaveAttribute("href", `/book/done/${RES}`);
  });

  it("the server already says the hold ended: no Pay, a late payment's refund is mentioned", async () => {
    const s = server(snap(expired.r, { ...expired.i, refunds: [refund()] }));
    show(s);
    expect(
      await screen.findByText(/Your hold ended at 10:15 am, 6 Dec 2026\./),
    ).toBeInTheDocument();
    expect(heading()).toHaveTextContent("Hold ended");
    expect(screen.getByText(/refunded automatically/)).toHaveTextContent(
      "PHP 4,500",
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("CONFIRMED: links to /book/done/[id], no Pay", async () => {
    const s = server(confirmed());
    show(s);
    expect(
      await screen.findByRole("link", { name: "See your booking" }),
    ).toHaveAttribute("href", `/book/done/${RES}`);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("invoice PAID while the reservation is still pending: link to the booking", async () => {
    const s = server(snap({}, { status: "PAID" }));
    show(s);
    expect(await screen.findByText(/We have your payment/)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "See your booking" }),
    ).toBeVisible();
  });

  it("invoice REFUNDED", async () => {
    const s = server(snap({}, { status: "REFUNDED", refunds: [refund()] }));
    show(s);
    expect(await screen.findByText(/payment was refunded/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Pay/ }),
    ).not.toBeInTheDocument();
  });

  it("invoice VOID after a cancel", async () => {
    const s = server(
      snap(
        {
          status: "CANCELLED",
          cancel_reason: "CUSTOMER",
          hold_expires_at: null,
        },
        { status: "VOID", void_reason: "CANCELLED" },
      ),
    );
    show(s);
    expect(await screen.findByText(/was cancelled/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Search again/ })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /^Pay/ }),
    ).not.toBeInTheDocument();
  });

  it.each([404, 403])("%i: 'couldn't find this booking'", async (status) => {
    const s = server(problem(status));
    show(s);
    expect(
      await screen.findByText(/couldn.t find this booking/),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "My bookings" })).toHaveAttribute(
      "href",
      "/account/bookings",
    );
  });

  it("a malformed id is not found and asks the server nothing", () => {
    const s = server(snap());
    render(<PayScreen id="not-an-id" options={s.options} />);
    expect(screen.getByText(/couldn.t find this booking/)).toBeInTheDocument();
    expect(s.client.reservation).not.toHaveBeenCalled();
  });

  it("offline: a Problem notice with Try again that reads again", async () => {
    const s = server(new ApiNetworkError());
    show(s);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You're offline, or we can't reach the server.",
    );
    s.set(snap());
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", { name: "Pay PHP 4,500" }),
    ).toBeInTheDocument();
  });

  it("429 on load says when to try again", async () => {
    const s = server(problem(429, 30));
    show(s);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Try again in 30 seconds.",
    );
  });

  it("a server error on load", async () => {
    const s = server(problem(500));
    show(s);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't load your booking.",
    );
  });

  it("signed out: goes to sign-in with this page as next", async () => {
    const s = server(snap());
    show(s, "anonymous");
    expect(
      await screen.findByRole("link", { name: "Sign in" }),
    ).toHaveAttribute(
      "href",
      `/login?next=${encodeURIComponent(`/book/pay/${RES}`)}`,
    );
    expect(replace).toHaveBeenCalledWith(
      `/login?next=${encodeURIComponent(`/book/pay/${RES}`)}`,
    );
    expect(s.client.reservation).not.toHaveBeenCalled();
  });

  it("session expiry while loading goes to sign-in too", async () => {
    const s = server(new SessionExpiredError());
    show(s);
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith(
        `/login?next=${encodeURIComponent(`/book/pay/${RES}`)}`,
      ),
    );
  });

  it("loading shows a status, not a price", () => {
    const s = server(snap());
    show(s);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Loading your booking",
    );
    expect(screen.queryByText(/^Pay PHP/)).not.toBeInTheDocument();
  });
});
