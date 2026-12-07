import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api";
import { invoice, reservation } from "@/components/booking/test-fixtures";
import { BookingDetailScreen, BookingsScreen } from "./AccountScreens";

const h = vi.hoisted(() => ({
  session: {
    status: "authenticated",
    user: { id: "customer-1", role: "customer" },
  },
}));

vi.mock("@/api/session/useSession", () => ({
  useSession: () => h.session,
}));

afterEach(() => vi.restoreAllMocks());

describe("account booking screens", () => {
  it("groups bookings by server status and links to their detail pages", async () => {
    const upcoming = reservation();
    const active = reservation({
      id: "active-booking",
      status: "ACTIVE",
      start_at: "2027-02-15T09:00:00+08:00",
    });
    const past = reservation({
      id: "past-booking",
      status: "COMPLETED",
      start_at: "2026-11-15T09:00:00+08:00",
    });
    vi.spyOn(api, "myReservations").mockResolvedValue({
      items: [past, upcoming, active],
    });

    render(<BookingsScreen />);

    const upcomingGroup = await screen.findByRole("heading", {
      name: "Upcoming",
    });
    expect(
      within(upcomingGroup.parentElement!).getByRole("link", {
        name: "View booking",
      }),
    ).toHaveAttribute("href", `/account/bookings/${upcoming.id}`);
    expect(screen.getByRole("heading", { name: "Active" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Past" })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "View booking" })).toHaveLength(
      3,
    );
  });

  it("shows a RETURN invoice and polls until a pending booking is confirmed", async () => {
    const returnId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const pending = reservation({ return_invoice_id: returnId });
    const confirmed = reservation({
      return_invoice_id: returnId,
      status: "CONFIRMED",
      hold_expires_at: null,
    });
    const getReservation = vi
      .spyOn(api, "reservation")
      .mockResolvedValueOnce(pending)
      .mockResolvedValue(confirmed);
    vi.spyOn(api, "invoice").mockImplementation(async (id) =>
      id === returnId
        ? invoice({
            invoice_id: returnId,
            kind: "RETURN",
            amount: 900,
            status: "PENDING",
            lines: [
              {
                id: 901,
                code: "PENALTY",
                quantity: 1,
                unit_amount: 900,
                amount: 900,
              },
            ],
          })
        : invoice({ status: "PAID" }),
    );

    render(<BookingDetailScreen id={pending.id} />);

    expect(
      await screen.findByRole("heading", { name: "Return invoice" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Pay invoice" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("Booking status updated: Confirmed."),
    ).toBeInTheDocument();
    expect(getReservation).toHaveBeenCalledTimes(2);
  });
});
