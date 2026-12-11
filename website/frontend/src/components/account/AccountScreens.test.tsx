import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiProblem } from "@/api";
import { invoice, reservation } from "@/components/booking/test-fixtures";
import { pickDate, pickDateTime } from "@/test/pick-datetime";
import {
  AccountProfileScreen,
  BookingDetailScreen,
  BookingsScreen,
  LicenceAccountScreen,
} from "./AccountScreens";

const h = vi.hoisted(() => ({
  session: {
    status: "authenticated",
    user: { id: "customer-1", role: "customer" },
    signOut: undefined as (() => Promise<void>) | undefined,
  },
}));
const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => router }));

vi.mock("@/api/session/useSession", () => ({
  useSession: () => h.session,
}));

beforeEach(() => {
  h.session = {
    status: "authenticated",
    user: { id: "customer-1", role: "customer" },
    signOut: undefined,
  };
});
afterEach(() => vi.restoreAllMocks());

describe("account booking screens", () => {
  it("loads the customer profile and licence status from /me", async () => {
    vi.spyOn(api, "me").mockResolvedValue({
      user_id: "customer-1",
      email: "ana@example.test",
      role: "customer",
      branch: null,
      name: "Ana Reyes",
      mobile: "09171234567",
      address: null,
      mfa_enabled: false,
      licence: {
        id: "lic-1",
        status: "REJECTED",
        expiry: "2030-01-01",
        reason: "Photo is unclear.",
      },
    });
    render(<AccountProfileScreen />);
    expect(await screen.findByText("Ana Reyes")).toBeInTheDocument();
    expect(screen.getByText(/reason: photo is unclear/i)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /update licence/i }),
    ).toHaveAttribute("href", "/account/licence");
  });

  it("uploads a replacement licence and refreshes its server status", async () => {
    const user = userEvent.setup();
    const profile = {
      user_id: "customer-1",
      email: "ana@example.test",
      role: "customer" as const,
      branch: null,
      name: "Ana Reyes",
      mobile: "09171234567",
      address: null,
      mfa_enabled: false,
      licence: {
        id: "lic-1",
        status: "REJECTED",
        expiry: "2030-01-01",
        reason: "Photo is unclear.",
      },
    };
    vi.spyOn(api, "me")
      .mockResolvedValueOnce(profile)
      .mockResolvedValue({
        ...profile,
        licence: {
          id: "lic-2",
          status: "PENDING",
          expiry: "2031-01-01",
          reason: null,
        },
      });
    vi.spyOn(api, "presignUpload").mockResolvedValue({
      url: "https://uploads.example.test/",
      fields: {},
      key: "licence/mock-key",
      expires_in: 300,
    });
    vi.spyOn(api, "submitLicence").mockResolvedValue({
      id: "lic-2",
      status: "PENDING",
    });
    render(<LicenceAccountScreen />);
    await screen.findByText(/reason: photo is unclear/i);
    await user.upload(
      screen.getByLabelText(/photo of the licence/i),
      new File(["image"], "licence.jpg", { type: "image/jpeg" }),
    );
    await user.type(screen.getByLabelText("Licence number"), "D01-23-000777");
    await pickDate(user, "Expiry date", "2031-01-01");
    await user.click(screen.getByRole("button", { name: /upload licence/i }));
    expect(await screen.findByText(/pending review/i)).toBeInTheDocument();
    expect(api.submitLicence).toHaveBeenCalledWith({
      number: "D01-23-000777",
      expiry: "2031-01-01",
      image_key: "licence/mock-key",
    });
    await waitFor(() => expect(api.me).toHaveBeenCalledTimes(2));
  });

  it("cancels a confirmed booking and displays the server fee status", async () => {
    const user = userEvent.setup();
    const booking = reservation({ status: "CONFIRMED", hold_expires_at: null });
    vi.spyOn(api, "reservation")
      .mockResolvedValueOnce(booking)
      .mockResolvedValue(
        reservation({
          ...booking,
          status: "CANCELLED",
          cancel_reason: "CUSTOMER",
        }),
      );
    vi.spyOn(api, "invoice").mockResolvedValue(invoice({ status: "PAID" }));
    vi.spyOn(api, "cancelReservation").mockResolvedValue({
      reservation_id: booking.id,
      status: "CANCELLED",
      cancel_reason: "CUSTOMER",
      previous_status: "CONFIRMED",
      cancellation_fee: 0,
      cancellation_fee_status: "OPEN",
    });
    render(<BookingDetailScreen id={booking.id} />);
    await screen.findByText("Status: Confirmed.");
    await user.click(screen.getByRole("button", { name: /cancel booking/i }));
    expect(api.cancelReservation).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole("button", { name: "Confirm cancellation" }),
    );
    expect(
      await screen.findByText(/cancellation fee: php 0.*open/i),
    ).toBeInTheDocument();
    expect(api.cancelReservation).toHaveBeenCalledWith(booking.id);
    expect(
      await screen.findByText(/status updated: cancelled/i),
    ).toBeInTheDocument();
  });

  it("links the missing-photo error to the file input", async () => {
    const user = userEvent.setup();
    vi.spyOn(api, "me").mockResolvedValue({
      user_id: "customer-1",
      email: "ana@example.test",
      role: "customer" as const,
      branch: null,
      name: "Ana",
      mobile: null,
      address: null,
      mfa_enabled: false,
      licence: null,
    });
    render(<LicenceAccountScreen />);
    const file = await screen.findByLabelText(/photo of the licence/i);
    await user.click(screen.getByRole("button", { name: /upload licence/i }));
    expect(file).toHaveAttribute("aria-invalid", "true");
    expect(file).toHaveAttribute("aria-describedby", "ac-licence-file-err");
    expect(document.getElementById("ac-licence-file-err")).toHaveTextContent(
      /\S/,
    );
  });

  it("explains a rejected licence upload with safe corrective guidance", async () => {
    const user = userEvent.setup();
    const profile = {
      user_id: "customer-1",
      email: "ana@example.test",
      role: "customer" as const,
      branch: null,
      name: "Ana",
      mobile: null,
      address: null,
      mfa_enabled: false,
      licence: null,
    };
    vi.spyOn(api, "me").mockResolvedValue(profile);
    vi.spyOn(api, "presignUpload").mockResolvedValue({
      url: "https://uploads.example.test/",
      fields: {},
      key: "licence/mock-key",
      expires_in: 300,
    });
    vi.spyOn(api, "submitLicence").mockRejectedValue(
      new ApiProblem({
        type: "about:blank",
        title: "Invalid request",
        status: 422,
      }),
    );
    render(<LicenceAccountScreen />);
    await screen.findByText(/status: not uploaded/i);
    await user.upload(
      screen.getByLabelText(/photo of the licence/i),
      new File(["image"], "licence.jpg", { type: "image/jpeg" }),
    );
    await user.type(screen.getByLabelText("Licence number"), "D01-23-000777");
    await pickDate(user, "Expiry date", "2031-01-01");
    await user.click(screen.getByRole("button", { name: /upload licence/i }));
    expect(
      await screen.findByText(/check the number, expiry date and image/i),
    ).toBeInTheDocument();
  });

  it("sends the requested extension time and displays the server charge status", async () => {
    const user = userEvent.setup();
    const booking = reservation({ status: "CONFIRMED", hold_expires_at: null });
    vi.spyOn(api, "reservation").mockResolvedValue(booking);
    vi.spyOn(api, "invoice").mockResolvedValue(invoice({ status: "PAID" }));
    vi.spyOn(api, "extendReservation").mockResolvedValue({
      reservation_id: booking.id,
      status: "CONFIRMED",
      end: "2027-01-22T09:00:00+08:00",
      extension_charge: 0,
      extension_charge_status: "OPEN",
    });
    render(<BookingDetailScreen id={booking.id} />);
    await screen.findByText("Status: Confirmed.");
    await pickDateTime(user, "New return date and time", "2030-06-15T09:00");
    await user.click(screen.getByRole("button", { name: "Request extension" }));
    expect(
      await screen.findByText(/extension charge: php 0 \(open\)/i),
    ).toBeInTheDocument();
    expect(api.extendReservation).toHaveBeenCalledWith(booking.id, {
      new_end: new Date("2030-06-15T09:00").toISOString(),
    });
  }, 30000);

  it("shows a customer sign-out action on the account page", async () => {
    const signOut = vi.fn().mockResolvedValue(undefined);
    h.session = { ...h.session, signOut };
    vi.spyOn(api, "me").mockResolvedValue({
      user_id: "customer-1",
      email: "ana@example.test",
      role: "customer",
      branch: null,
      name: "Ana Reyes",
      mobile: null,
      address: null,
      mfa_enabled: false,
      licence: null,
    });
    render(<AccountProfileScreen />);
    await screen.findByText("Ana Reyes");
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /sign out/i }));
    await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
  });
  it("keeps the sign-out failure visible and allows a retry", async () => {
    const user = userEvent.setup();
    const signOut = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(undefined);
    h.session = { ...h.session, signOut };
    vi.spyOn(api, "me").mockResolvedValue({
      user_id: "customer-1",
      email: "ana@example.test",
      role: "customer",
      branch: null,
      name: "Ana Reyes",
      mobile: null,
      address: null,
      mfa_enabled: false,
      licence: null,
    });
    render(<AccountProfileScreen />);
    await screen.findByText("Ana Reyes");
    await user.click(screen.getByRole("button", { name: /sign out/i }));
    expect(
      await screen.findByText(/try again to end the server session/i),
    ).toBeInTheDocument();
    expect(router.replace).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole("button", { name: /try sign-out again/i }),
    );
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(2));
    expect(router.replace).toHaveBeenCalledWith("/login");
  });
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
