import { beforeEach, describe, expect, it } from "vitest";
import { createApiClient } from "../client";
import {
  createMockTransport,
  enableMockPersistence,
  getMockState,
  mockCompleteRefunds,
  mockCreateHold,
  mockExpireHold,
  mockPayInvoice,
  mockSetConfirmDelay,
  mockSignInAs,
  resetMockState,
} from "./index";

// The mock's stand-in for the gateway + billing webhook (B3 behaviour) and the e2e hooks
// the payment-return spec uses. Own file: enabling persistence is module-wide.

const CUST = "u-cust-1";
const api = createApiClient({
  transport: createMockTransport(),
  getAccessToken: () => `mock.${CUST}`,
});
const trip = {
  vehicle_id: 1,
  start: "2027-01-15T09:00:00+08:00",
  end: "2027-01-18T09:00:00+08:00",
};

beforeEach(() => resetMockState());

const hold = () => mockCreateHold(CUST, trip);

describe("mock checkout and payment", () => {
  it("checkout_url is the in-app TEST gateway page on this origin", async () => {
    const h = await hold();
    const c = await api.checkout(h.invoice_id!);
    expect(c.checkout_url).toBe(
      `${window.location.origin}/mock-gateway/${h.invoice_id}`,
    );
  });

  it("a payment confirms the reservation at once by default", async () => {
    const h = await hold();
    mockPayInvoice(h.invoice_id!);
    expect((await api.reservation(h.reservation_id)).status).toBe("CONFIRMED");
    expect((await api.invoice(h.invoice_id!)).status).toBe("PAID");
  });

  it("with a confirm delay the invoice is PAID but the booking waits; null = never", async () => {
    mockSetConfirmDelay(5000);
    const h = await hold();
    mockPayInvoice(h.invoice_id!);
    expect((await api.invoice(h.invoice_id!)).status).toBe("PAID");
    expect((await api.reservation(h.reservation_id)).status).toBe(
      "PENDING_PAYMENT",
    );
    // Time passes: the confirmation is due.
    getMockState().pendingConfirm.set(h.reservation_id, Date.now() - 1);
    expect((await api.reservation(h.reservation_id)).status).toBe("CONFIRMED");

    mockSetConfirmDelay(null);
    const h2 = await mockCreateHold(CUST, {
      ...trip,
      start: "2027-02-15T09:00:00+08:00",
      end: "2027-02-16T09:00:00+08:00",
    });
    mockPayInvoice(h2.invoice_id!);
    expect(getMockState().pendingConfirm.get(h2.reservation_id)).toBeNull();
    expect((await api.reservation(h2.reservation_id)).status).toBe(
      "PENDING_PAYMENT",
    );
  });

  it("paying after the hold expired keeps the invoice VOID and refunds INVOICE_VOID (like billing)", async () => {
    const h = await hold();
    mockExpireHold(h.reservation_id);
    mockPayInvoice(h.invoice_id!);
    const r = await api.reservation(h.reservation_id);
    expect(r).toMatchObject({
      status: "CANCELLED",
      cancel_reason: "HOLD_EXPIRED",
    });
    const inv = await api.invoice(h.invoice_id!);
    expect(inv.status).toBe("VOID");
    expect(inv.payments).toHaveLength(1);
    expect(inv.refunds).toEqual([
      expect.objectContaining({
        reason: "INVOICE_VOID",
        status: "PENDING",
        amount: inv.amount,
      }),
    ]);
    mockCompleteRefunds();
    const after = await api.invoice(h.invoice_id!);
    expect(after.status).toBe("REFUNDED");
    expect(after.refunds[0].status).toBe("REFUNDED");
  });

  it("paid but the hold ran out before confirmation: CANCELLED + refund HOLD_EXPIRED", async () => {
    mockSetConfirmDelay(null);
    const h = await hold();
    mockPayInvoice(h.invoice_id!);
    mockExpireHold(h.reservation_id);
    expect((await api.reservation(h.reservation_id)).cancel_reason).toBe(
      "HOLD_EXPIRED",
    );
    const inv = await api.invoice(h.invoice_id!);
    expect(inv.status).toBe("PAID");
    expect(inv.refunds.map((x) => x.reason)).toEqual(["HOLD_EXPIRED"]);
  });

  it("paying a PAID invoice again changes nothing (same gatewayRef upstream)", async () => {
    const h = await hold();
    mockPayInvoice(h.invoice_id!);
    mockPayInvoice(h.invoice_id!);
    const inv = await api.invoice(h.invoice_id!);
    expect(inv.payments).toHaveLength(1);
    expect(inv.refunds).toHaveLength(0);
  });
});

describe("mock persistence (browser mock builds)", () => {
  it("keeps bookings and the simulated refresh cookie across a page load", async () => {
    enableMockPersistence();
    mockSignInAs(CUST);
    const h = await hold();
    const stored = window.sessionStorage.getItem("yb.mock.state.v1");
    expect(stored).toContain(h.reservation_id);
    // A new page load starts from storage (simulated by re-reading it).
    const parsed = JSON.parse(stored!) as {
      refreshUserId: string;
      csrf: string;
      reservations: [string, unknown][];
    };
    expect(parsed.refreshUserId).toBe(CUST);
    expect(document.cookie).toContain(`yb_csrf=${parsed.csrf}`);
    expect(new Map(parsed.reservations).has(h.reservation_id)).toBe(true);

    resetMockState();
    expect(window.sessionStorage.getItem("yb.mock.state.v1")).not.toContain(
      h.reservation_id,
    );
  });
});
