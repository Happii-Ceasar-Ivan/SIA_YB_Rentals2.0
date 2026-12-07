import { describe, expect, it, vi } from "vitest";
import { ApiNetworkError, ApiProblem } from "@/api";
import {
  classify,
  formatManilaTime,
  matches,
  parseReturnQuery,
  pollOutcome,
  searchAgainHref,
  toManilaLocal,
  type Outcome,
  type Snapshot,
} from "./payment-outcome";
import {
  INV,
  NOW,
  RES,
  expired,
  payment,
  refund,
  reservation,
  snap,
} from "./test-fixtures";

describe("parseReturnQuery", () => {
  it("accepts the gateway's redirect query", () => {
    expect(
      parseReturnQuery({ invoice: INV, reservation: RES, status: "success" }),
    ).toEqual({ invoiceId: INV, reservationId: RES, status: "success" });
  });

  it.each([
    {},
    { invoice: INV, reservation: RES },
    { invoice: INV, reservation: RES, status: "paid" },
    { invoice: "abc", reservation: RES, status: "success" },
    { invoice: INV, reservation: "../etc", status: "failed" },
    { invoice: [INV, INV], reservation: RES, status: "success" },
  ])("rejects missing or malformed params: %j", (p) => {
    expect(parseReturnQuery(p)).toBeNull();
  });
});

describe("classify", () => {
  const c = (s: Snapshot, g: "success" | "failed" | "cancelled" = "success") =>
    classify(s, g, NOW);

  it("is confirmed only when the server says CONFIRMED (or later)", () => {
    expect(c(snap({ status: "CONFIRMED" }, { status: "PAID" }))).toEqual({
      kind: "confirmed",
    });
    expect(c(snap({ status: "ACTIVE" }, { status: "PAID" })).kind).toBe(
      "confirmed",
    );
    expect(c(snap({ status: "COMPLETED" }, { status: "PAID" })).kind).toBe(
      "confirmed",
    );
  });

  it("status=success proves nothing: a PENDING_PAYMENT booking keeps waiting", () => {
    expect(c(snap())).toEqual({ kind: "waiting", for: "confirmation" });
    // PAID invoice but booking not confirmed yet: still waiting, even if the URL says failed.
    expect(
      c(snap({}, { status: "PAID", payments: [payment] }), "failed"),
    ).toEqual({
      kind: "waiting",
      for: "confirmation",
    });
  });

  it("failed or cancelled at the gateway: not completed, retry while the hold is open", () => {
    for (const g of ["failed", "cancelled"] as const) {
      expect(c(snap(), g)).toEqual({
        kind: "notCompleted",
        canRetry: true,
        holdExpiresAt: "2026-12-06T10:15:00+08:00",
      });
    }
    // Hold time already passed (server has not cancelled yet): no retry offered.
    expect(
      c(snap({ hold_expires_at: "2026-12-06T10:00:00+08:00" }), "failed"),
    ).toMatchObject({ kind: "notCompleted", canRetry: false });
  });

  it("hold expired with no payment: hold ended at the server's cancelled_at", () => {
    expect(c(snap(expired.r, expired.i), "cancelled")).toEqual({
      kind: "holdEnded",
      endedAt: "2026-12-06T10:15:00+08:00",
    });
    // Invoice voided before the reservation flipped: uses voided_at.
    expect(c(snap({}, expired.i), "failed")).toEqual({
      kind: "holdEnded",
      endedAt: "2026-12-06T10:15:02+08:00",
    });
  });

  it("paid after the hold expired (billing refunds INVOICE_VOID): late refund with the server's rows", () => {
    const rf = refund({ reason: "INVOICE_VOID" });
    expect(
      c(snap(expired.r, { ...expired.i, payments: [payment], refunds: [rf] })),
    ).toEqual({ kind: "lateRefund", refunds: [rf] });
  });

  it("paid, then the hold expired before booking confirmed (refund HOLD_EXPIRED): late refund", () => {
    const rf = refund({ reason: "HOLD_EXPIRED", status: "REFUNDED" });
    expect(
      c(
        snap(expired.r, {
          status: "REFUNDED",
          payments: [payment],
          refunds: [rf],
        }),
      ),
    ).toEqual({ kind: "lateRefund", refunds: [rf] });
  });

  it("hold expired, payment seen but no refund row yet: keeps waiting (never 'nothing charged')", () => {
    expect(
      c(snap(expired.r, { status: "PAID", payments: [payment] }), "failed"),
    ).toEqual({ kind: "waiting", for: "refund" });
    expect(c(snap(expired.r, expired.i), "success")).toEqual({
      kind: "waiting",
      for: "refund",
    });
  });

  it("ignores refunds for other reasons when deciding a late refund", () => {
    const dup = refund({ reason: "DUPLICATE_PAYMENT" });
    expect(
      c(snap(expired.r, { ...expired.i, refunds: [dup] }), "cancelled").kind,
    ).toBe("holdEnded");
  });

  it("invoice REFUNDED after a customer cancel: refunded", () => {
    const rf = refund({ reason: "CANCELLED", status: "REFUNDED" });
    expect(
      c(
        snap(
          {
            status: "CANCELLED",
            cancel_reason: "CUSTOMER",
            hold_expires_at: null,
          },
          { status: "REFUNDED", payments: [payment], refunds: [rf] },
        ),
      ),
    ).toEqual({ kind: "refunded", refunds: [rf] });
  });

  it("cancelled by the customer before paying: cancelled", () => {
    expect(
      c(
        snap(
          {
            status: "CANCELLED",
            cancel_reason: "CUSTOMER",
            hold_expires_at: null,
          },
          { status: "VOID", void_reason: "CANCELLED" },
        ),
        "cancelled",
      ),
    ).toEqual({ kind: "cancelled" });
  });
});

describe("matches", () => {
  it("accepts the referenced booking invoice", () => {
    const q = {
      invoiceId: INV,
      reservationId: RES,
      status: "success" as const,
    };
    expect(matches(snap(), q)).toBe(true);
    expect(matches(snap({ invoice_id: "other" }), q)).toBe(false);
    expect(matches(snap({}, { reservation_id: "other" }), q)).toBe(false);
  });

  it("accepts only a RETURN invoice referenced by the booking", () => {
    const returnId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const q = {
      invoiceId: returnId,
      reservationId: RES,
      status: "success" as const,
    };
    const s = snap(
      { return_invoice_id: returnId },
      { invoice_id: returnId, kind: "RETURN" },
    );
    expect(matches(s, q)).toBe(true);
    expect(matches(snap({}, { invoice_id: returnId, kind: "RETURN" }), q)).toBe(
      false,
    );
    expect(
      matches(
        snap(
          { return_invoice_id: returnId },
          { invoice_id: returnId, kind: "RESERVATION" },
        ),
        q,
      ),
    ).toBe(false);
    expect(
      matches(
        snap(
          { return_invoice_id: returnId },
          { invoice_id: returnId, reservation_id: "other", kind: "RETURN" },
        ),
        q,
      ),
    ).toBe(false);
  });
});

describe("pollOutcome", () => {
  // A fake clock: sleep advances it, nothing really waits.
  function clock() {
    let t = 0;
    const slept: number[] = [];
    return {
      now: () => t,
      sleep: async (ms: number) => {
        slept.push(ms);
        t += ms;
      },
      slept,
    };
  }
  const waiting = snap();
  const done = snap({ status: "CONFIRMED" }, { status: "PAID" });
  const decide = (s: Snapshot): Outcome => classify(s, "success", NOW);

  it("polls with backoff (500 ms growing to 3 s) until the server confirms", async () => {
    const k = clock();
    const answers = [
      waiting,
      waiting,
      waiting,
      waiting,
      waiting,
      waiting,
      done,
    ];
    const load = vi.fn(async () => answers.shift()!);
    const r = await pollOutcome({ load, decide, budgetMs: 60_000, ...k });
    expect(r).toEqual({
      type: "settled",
      snapshot: done,
      outcome: { kind: "confirmed" },
    });
    expect(load).toHaveBeenCalledTimes(7);
    expect(k.slept).toEqual([500, 750, 1125, 1688, 2532, 3000]);
  });

  it("stops after the 60 s budget with the last answer (slow, not an error)", async () => {
    const k = clock();
    const load = vi.fn(async () => waiting);
    const r = await pollOutcome({ load, decide, budgetMs: 60_000, ...k });
    expect(r.type).toBe("timeout");
    if (r.type === "timeout")
      expect(r.last?.outcome).toEqual({ kind: "waiting", for: "confirmation" });
    expect(k.now()).toBeLessThanOrEqual(60_000);
    expect(k.now()).toBeGreaterThan(55_000);
  });

  it("budget 0 checks exactly once", async () => {
    const k = clock();
    const load = vi.fn(async () => waiting);
    const r = await pollOutcome({ load, decide, budgetMs: 0, ...k });
    expect(r.type).toBe("timeout");
    expect(load).toHaveBeenCalledTimes(1);
    expect(k.slept).toEqual([]);
  });

  it("keeps polling through 5xx and 429, but stops on a network error", async () => {
    const k = clock();
    const errs: unknown[] = [
      new ApiProblem({
        type: "about:blank",
        title: "Bad gateway",
        status: 502,
      }),
      new ApiProblem({ type: "about:blank", title: "Slow down", status: 429 }),
    ];
    const load = vi.fn(async () => {
      const e = errs.shift();
      if (e) throw e;
      return done;
    });
    expect(
      (await pollOutcome({ load, decide, budgetMs: 60_000, ...k })).type,
    ).toBe("settled");
    const offline = new ApiNetworkError();
    const r = await pollOutcome({
      load: async () => {
        throw offline;
      },
      decide,
      budgetMs: 60_000,
      ...clock(),
    });
    expect(r).toEqual({ type: "error", error: offline });
  });

  it("stops quietly when cancelled (page left or restarted)", async () => {
    let cancelled = false;
    const r = await pollOutcome({
      load: async () => {
        cancelled = true;
        return waiting;
      },
      decide,
      budgetMs: 60_000,
      isCancelled: () => cancelled,
      ...clock(),
    });
    expect(r).toEqual({ type: "cancelled" });
  });
});

describe("display helpers", () => {
  it("formats server times in Manila", () => {
    expect(formatManilaTime("2026-12-06T10:15:00+08:00")).toBe(
      "10:15 am, 6 Dec 2026",
    );
    expect(formatManilaTime("2026-12-06T02:15:00+00:00")).toBe(
      "10:15 am, 6 Dec 2026",
    );
    expect(formatManilaTime(null)).toBeNull();
  });

  it("turns any offset into the Manila local search format", () => {
    expect(toManilaLocal("2027-01-15T09:00:00+08:00")).toBe("2027-01-15T09:00");
    expect(toManilaLocal("2027-01-15T01:00:00+00:00")).toBe("2027-01-15T09:00");
  });

  it("builds search-again with the same dates, branches and class", () => {
    expect(searchAgainHref(reservation())).toBe(
      "/search?branch=MKT&class=ECONOMY_SEDAN&start=2027-01-15T09%3A00&end=2027-01-18T09%3A00",
    );
    expect(searchAgainHref(reservation({ return_branch: "QC" }))).toContain(
      "return_branch=QC",
    );
  });
});
