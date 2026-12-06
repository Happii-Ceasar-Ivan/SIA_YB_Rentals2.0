import type { Invoice, Refund, Reservation } from "@/api";
import type { Snapshot } from "./payment-outcome";

// Server-shaped answers for the payment-return tests (spec ReservationDetail / Invoice).

export const RES = "11111111-1111-4111-8111-111111111111";
export const INV = "22222222-2222-4222-8222-222222222222";
export const NOW = Date.parse("2026-12-06T10:05:00+08:00");

export function reservation(over: Partial<Reservation> = {}): Reservation {
  return {
    id: RES,
    vehicle_id: 2,
    customer_id: "u-cust-1",
    start_at: "2027-01-15T09:00:00+08:00",
    end_at: "2027-01-18T09:00:00+08:00",
    status: "PENDING_PAYMENT",
    amount: 4500,
    created_at: "2026-12-06T10:00:00+08:00",
    branch: "MKT",
    invoice_id: INV,
    vehicle_class: "ECONOMY_SEDAN",
    return_branch: "MKT",
    dropoff_fee_pending: false,
    cancel_reason: null,
    cancelled_at: null,
    hold_expires_at: "2026-12-06T10:15:00+08:00",
    ...over,
  };
}

export function invoice(over: Partial<Invoice> = {}): Invoice {
  return {
    invoice_id: INV,
    reservation_id: RES,
    amount: 4500,
    status: "PENDING",
    paid_at: null,
    payments: [],
    currency: "PHP",
    voided_at: null,
    void_reason: null,
    lines: [
      { id: 101, code: "RENTAL", quantity: 3, unit_amount: 1500, amount: 4500 },
    ],
    refunds: [],
    kind: "RESERVATION",
    ...over,
  };
}

export const payment = {
  gateway_ref: "GW-abc",
  amount: 4500,
  provider: "GCASH",
  received_at: "2026-12-06T10:16:00+08:00",
};

export function refund(over: Partial<Refund> = {}): Refund {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    amount: 4500,
    reason: "INVOICE_VOID",
    status: "PENDING",
    requested_at: "2026-12-06T10:16:00+08:00",
    completed_at: null,
    ...over,
  };
}

export const snap = (
  r: Partial<Reservation> = {},
  i: Partial<Invoice> = {},
): Snapshot => ({ reservation: reservation(r), invoice: invoice(i) });

/** The hold ran out at 10:15 Manila; invoice VOID. */
export const expired = {
  r: {
    status: "CANCELLED" as const,
    cancel_reason: "HOLD_EXPIRED" as const,
    cancelled_at: "2026-12-06T10:15:00+08:00",
    hold_expires_at: null,
  },
  i: {
    status: "VOID" as const,
    voided_at: "2026-12-06T10:15:02+08:00",
    void_reason: "HOLD_EXPIRED" as const,
  },
};
