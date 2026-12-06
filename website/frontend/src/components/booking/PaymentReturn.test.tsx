import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  ApiNetworkError,
  ApiProblem,
  SessionExpiredError,
  type Invoice,
  type Reservation,
  type SessionStatus,
} from "@/api";
import { PaymentReturn } from "./PaymentReturn";
import type { GatewayStatus, Snapshot } from "./payment-outcome";
import type { PaymentConfirmationOptions } from "./usePaymentConfirmation";
import { INV, NOW, RES, expired, payment, refund, snap } from "./test-fixtures";

// A fake server: `answer` is what the next GET returns (or throws). Stable references,
// so the hook's effect does not restart on every render.
function server(first: Snapshot | Error) {
  let answer: Snapshot | Error = first;
  let t = NOW;
  const get = <K extends keyof Snapshot>(k: K) =>
    vi.fn(async (): Promise<Snapshot[K]> => {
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
  const opts = (
    status: SessionStatus = "authenticated",
  ): PaymentConfirmationOptions => ({
    client,
    sessionStatus: status,
    budgetMs: 60_000,
    // Fake time: each sleep moves the clock, nothing really waits.
    sleep: async (ms: number) => {
      t += ms;
      await new Promise((r) => setTimeout(r, 0));
    },
    now: () => t,
    navigate,
  });
  return {
    client,
    navigate,
    opts,
    set: (a: Snapshot | Error) => {
      answer = a;
    },
  };
}

const q = (status: GatewayStatus) => ({
  invoiceId: INV,
  reservationId: RES,
  status,
});

function show(
  status: GatewayStatus,
  s: ReturnType<typeof server>,
  session?: SessionStatus,
) {
  return render(<PaymentReturn query={q(status)} options={s.opts(session)} />);
}

const heading = () => screen.getByRole("heading", { level: 1 });

describe("/booking/payment-return", () => {
  it("is step 4 (Pay) of the booking steps, and all four are complete once Booked", async () => {
    const s = server(snap({ status: "CONFIRMED" }, { status: "PAID" }));
    show("success", s);
    const steps = screen.getByRole("list", { name: "Booking steps" });
    expect(within(steps).getAllByRole("listitem")[3]).toHaveAttribute(
      "aria-current",
      "step",
    );
    await screen.findByRole("heading", { name: "Booked" });
    expect(within(steps).getAllByText(/completed/)).toHaveLength(4);
    expect(
      within(steps).queryByRole("listitem", { current: "step" }),
    ).toBeNull();
  });

  it("success: shows 'checking' until the server says CONFIRMED, then links to /book/done", async () => {
    const s = server(snap()); // PENDING_PAYMENT although the gateway said success
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const orig = s.client.reservation;
    s.client.reservation = vi.fn(async (id: string) => {
      await gate;
      return orig(id);
    });
    show("success", s);
    expect(heading()).toHaveTextContent("Checking your payment");
    expect(screen.getByRole("status")).toHaveTextContent(
      /Checking with our server/,
    );
    expect(screen.queryByText(/Payment confirmed/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "See your booking" }),
    ).not.toBeInTheDocument();
    release();
    s.set(
      snap(
        { status: "CONFIRMED", hold_expires_at: null },
        { status: "PAID", payments: [payment] },
      ),
    );
    expect(
      await screen.findByRole("heading", { name: "Booked" }),
    ).toBeInTheDocument();
    expect(screen.getByText("PHP 4,500")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "See your booking" }),
    ).toHaveAttribute("href", `/book/done/${RES}`);
  });

  it("slow confirmation: after 60 s says 'still confirming' (never an error), Check again re-reads", async () => {
    const s = server(snap({}, { status: "PAID", payments: [payment] }));
    show("success", s);
    expect(
      await screen.findByText(/still confirming your payment/i),
    ).toBeInTheDocument();
    expect(heading()).toHaveTextContent("Still confirming");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "My bookings" })).toHaveAttribute(
      "href",
      "/account/bookings",
    );
    const calls = (s.client.reservation as ReturnType<typeof vi.fn>).mock.calls
      .length;
    expect(calls).toBeGreaterThan(10); // it really polled for the whole budget

    s.set(snap({ status: "CONFIRMED" }, { status: "PAID" }));
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(
      await screen.findByRole("heading", { name: "Booked" }),
    ).toBeInTheDocument();
  });

  it("slow confirmation: Keep waiting polls again", async () => {
    const s = server(snap());
    show("success", s);
    await screen.findByRole("button", { name: "Keep waiting" });
    s.set(snap({ status: "CONFIRMED" }, { status: "PAID" }));
    await userEvent.click(screen.getByRole("button", { name: "Keep waiting" }));
    expect(
      await screen.findByRole("heading", { name: "Booked" }),
    ).toBeInTheDocument();
  });

  it.each(["failed", "cancelled"] as const)(
    "%s at the gateway: 'not completed', and Pay again goes back to the gateway",
    async (g) => {
      const s = server(snap());
      show(g, s);
      expect(
        await screen.findByText("Payment not completed."),
      ).toBeInTheDocument();
      expect(screen.getByText(/Nothing was charged/)).toBeInTheDocument();
      expect(
        screen.getByText(/kept until 10:15 am, 6 Dec 2026/),
      ).toBeInTheDocument();
      const pay = screen.getByRole("button", { name: "Pay PHP 4,500" });
      await userEvent.click(pay);
      expect(s.client.checkout).toHaveBeenCalledWith(INV);
      expect(s.navigate).toHaveBeenCalledWith(
        `http://localhost:8003/checkout/tok-${INV}`,
      );
      expect(pay).toHaveAttribute("aria-busy", "true");
    },
  );

  it("Pay again: a provider outage is shown in plain words and nothing navigates", async () => {
    const s = server(snap());
    s.client.checkout.mockRejectedValueOnce(
      new ApiProblem({
        type: "about:blank",
        title: "Payment provider unavailable",
        status: 502,
      }),
    );
    show("failed", s);
    await userEvent.click(
      await screen.findByRole("button", { name: "Pay PHP 4,500" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The payment provider is not answering.",
    );
    expect(s.navigate).not.toHaveBeenCalled();
  });

  it("Pay again after the hold ended (409 VOID): re-reads the server and shows the hold ended", async () => {
    const s = server(snap());
    s.client.checkout.mockImplementationOnce(async () => {
      s.set(snap(expired.r, expired.i));
      throw new ApiProblem({
        type: "about:blank",
        title: "Invoice cannot be paid",
        status: 409,
        invoice_status: "VOID",
      });
    });
    show("cancelled", s);
    await userEvent.click(
      await screen.findByRole("button", { name: "Pay PHP 4,500" }),
    );
    expect(
      await screen.findByText(
        /Your hold ended at 10:15 am, 6 Dec 2026\. The car may still be free\./,
      ),
    ).toBeInTheDocument();
  });

  it("hold expired: 'Your hold ended at {time}' + search again with the same dates", async () => {
    const s = server(snap(expired.r, expired.i));
    show("cancelled", s);
    expect(
      await screen.findByText(
        /Your hold ended at 10:15 am, 6 Dec 2026\. The car may still be free\./,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Search again" })).toHaveAttribute(
      "href",
      "/search?branch=MKT&class=ECONOMY_SEDAN&start=2027-01-15T09%3A00&end=2027-01-18T09%3A00",
    );
    expect(
      screen.queryByRole("button", { name: /^Pay/ }),
    ).not.toBeInTheDocument();
  });

  it("payment arrived after the hold expired: 'We are refunding PHP X' with the server's amount", async () => {
    const s = server(
      snap(expired.r, {
        ...expired.i,
        payments: [payment],
        refunds: [refund({ amount: 4500, reason: "INVOICE_VOID" })],
      }),
    );
    show("success", s);
    const msg = await screen.findByText(
      /Your hold expired before the payment arrived\./,
    );
    expect(msg.closest("p")).toHaveTextContent(
      "Your hold expired before the payment arrived. We are refunding PHP 4,500.",
    );
  });

  it("late refund already done: 'We have refunded'", async () => {
    const s = server(
      snap(expired.r, {
        status: "REFUNDED",
        payments: [payment],
        refunds: [
          refund({
            status: "REFUNDED",
            completed_at: "2026-12-06T10:17:00+08:00",
          }),
        ],
      }),
    );
    show("success", s);
    expect(
      (await screen.findByText(/Your hold expired before/)).closest("p"),
    ).toHaveTextContent("We have refunded PHP 4,500.");
  });

  it("invoice REFUNDED (cancelled after paying): refunded state", async () => {
    const s = server(
      snap(
        {
          status: "CANCELLED",
          cancel_reason: "CUSTOMER",
          hold_expires_at: null,
        },
        {
          status: "REFUNDED",
          payments: [payment],
          refunds: [
            refund({ reason: "CANCELLED", status: "REFUNDED", amount: 3000 }),
          ],
        },
      ),
    );
    show("success", s);
    expect(
      await screen.findByRole("heading", { name: "Refunded" }),
    ).toBeInTheDocument();
    expect(screen.getByText("PHP 3,000")).toBeInTheDocument();
  });

  it("cancelled before paying: cancelled state", async () => {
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
    show("cancelled", s);
    expect(
      await screen.findByRole("heading", { name: "Booking cancelled" }),
    ).toBeInTheDocument();
  });

  it.each<[string, Error]>([
    ["SessionExpiredError", new SessionExpiredError()],
    [
      "401",
      new ApiProblem({
        type: "about:blank",
        title: "Unauthorised",
        status: 401,
      }),
    ],
  ])("%s: asks to sign in and come back to this page", async (_n, err) => {
    const s = server(err);
    show("success", s);
    const link = await screen.findByRole("link", { name: "Sign in" });
    expect(link).toHaveAttribute(
      "href",
      `/login?next=${encodeURIComponent(`/booking/payment-return?invoice=${INV}&reservation=${RES}&status=success`)}`,
    );
  });

  it("signed out (session bootstrap found no session): sign in, no API call", async () => {
    const s = server(snap());
    show("success", s, "anonymous");
    expect(screen.getByRole("link", { name: "Sign in" })).toBeInTheDocument();
    expect(s.client.reservation).not.toHaveBeenCalled();
  });

  it("waits for the session bootstrap before the first call", () => {
    const s = server(snap());
    show("success", s, "unknown");
    expect(heading()).toHaveTextContent("Checking your payment");
    expect(s.client.reservation).not.toHaveBeenCalled();
  });

  it("offline: Problem notice with Try again, which recovers", async () => {
    const s = server(new ApiNetworkError(new TypeError("Failed to fetch")));
    show("success", s);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "You're offline, or we can't reach the server.",
    );
    s.set(snap({ status: "CONFIRMED" }, { status: "PAID" }));
    await userEvent.click(
      within(alert).getByRole("button", { name: "Try again" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Booked" }),
    ).toBeInTheDocument();
  });

  it("missing or malformed query: a plain not-found message, no API call", () => {
    const s = server(snap());
    render(<PaymentReturn query={null} options={s.opts()} />);
    expect(heading()).toHaveTextContent("Payment not found");
    expect(screen.getByText(/couldn't find this payment/)).toBeInTheDocument();
    expect(s.client.reservation).not.toHaveBeenCalled();
  });

  it("404 from the server: not found", async () => {
    const s = server(
      new ApiProblem({
        type: "about:blank",
        title: "Reservation not found",
        status: 404,
      }),
    );
    show("success", s);
    expect(
      await screen.findByRole("heading", { name: "Payment not found" }),
    ).toBeInTheDocument();
  });

  it("ids that do not belong together: not found (never another booking's state)", async () => {
    const s = server(
      snap(
        {
          status: "CONFIRMED",
          invoice_id: "99999999-9999-4999-8999-999999999999",
        },
        { status: "PAID" },
      ),
    );
    show("success", s);
    expect(
      await screen.findByRole("heading", { name: "Payment not found" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Booked/)).not.toBeInTheDocument();
  });
});
