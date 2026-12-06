import { describe, expect, it } from "vitest";
import {
  ANNOUNCE_AT,
  announceBucket,
  announcement,
  classifyPay,
  formatClock,
  payLineLabel,
  secondsLeft,
} from "./pay-view";
import { NOW, expired, snap } from "./test-fixtures";

const line = (over: object) => ({
  id: 1,
  code: "RENTAL" as const,
  quantity: 3,
  unit_amount: 1500,
  amount: 4500,
  ...over,
});

describe("classifyPay", () => {
  it("pending with an open hold -> pay, with the server's expiry", () => {
    expect(classifyPay(snap(), NOW)).toEqual({
      kind: "pay",
      holdExpiresMs: Date.parse("2026-12-06T10:15:00+08:00"),
    });
  });
  it("hold time passed on the browser clock -> holdEnded at the server's time", () => {
    expect(classifyPay(snap(), NOW + 11 * 60_000)).toEqual({
      kind: "holdEnded",
      endedAt: "2026-12-06T10:15:00+08:00",
    });
  });
  it("no hold time from the server -> still pay, no countdown, nothing invented", () => {
    expect(classifyPay(snap({ hold_expires_at: null }), NOW)).toEqual({
      kind: "pay",
      holdExpiresMs: null,
    });
  });
  it.each(["CONFIRMED", "ACTIVE", "COMPLETED"] as const)(
    "%s -> confirmed",
    (s) => {
      expect(
        classifyPay(snap({ status: s }, { status: "PAID" }), NOW).kind,
      ).toBe("confirmed");
    },
  );
  it("invoice PAID but reservation not CONFIRMED -> paidConfirming", () => {
    expect(classifyPay(snap({}, { status: "PAID" }), NOW).kind).toBe(
      "paidConfirming",
    );
  });
  it("server says hold expired -> holdEnded with its cancelled_at", () => {
    expect(classifyPay(snap(expired.r, expired.i), NOW)).toEqual({
      kind: "holdEnded",
      endedAt: "2026-12-06T10:15:00+08:00",
    });
  });
  it("REFUNDED -> refunded; VOID (cancelled) or cancelled -> cancelled", () => {
    expect(classifyPay(snap({}, { status: "REFUNDED" }), NOW).kind).toBe(
      "refunded",
    );
    expect(
      classifyPay(
        snap(
          { status: "CANCELLED", cancel_reason: "CUSTOMER" },
          {
            status: "VOID",
            void_reason: "CANCELLED",
          },
        ),
        NOW,
      ).kind,
    ).toBe("cancelled");
    expect(classifyPay({ ...snap(), invoice: null }, NOW).kind).toBe(
      "cancelled",
    );
  });
});

describe("countdown helpers", () => {
  it("secondsLeft rounds up and never goes negative", () => {
    expect(secondsLeft(10_500, 10_000)).toBe(1);
    expect(secondsLeft(10_000, 20_000)).toBe(0);
  });
  it("formatClock", () => {
    expect(formatClock(900)).toBe("15:00");
    expect(formatClock(59)).toBe("0:59");
    expect(formatClock(-3)).toBe("0:00");
  });
  it("the announcement bucket changes only when a threshold is crossed", () => {
    expect(announceBucket(900)).toBe(-1);
    expect(announceBucket(601)).toBe(-1);
    expect(announceBucket(600)).toBe(600);
    expect(announceBucket(301)).toBe(600);
    expect(announceBucket(300)).toBe(300);
    expect(announceBucket(31)).toBe(60);
    expect(announceBucket(30)).toBe(30);
    expect(announceBucket(1)).toBe(30);
    expect(announceBucket(0)).toBe(0);
    expect(ANNOUNCE_AT.length).toBeLessThan(10);
  });
  it("announcement words", () => {
    expect(announcement(-1, 900)).toBe("You have about 15 minutes to pay.");
    expect(announcement(60, 50)).toBe("1 minute left to pay.");
    expect(announcement(30, 20)).toBe("30 seconds left to pay.");
    expect(announcement(0, 0)).toBe("Your hold has ended.");
  });
});

describe("payLineLabel", () => {
  it("labels come from the code", () => {
    expect(payLineLabel(line({}))).toEqual({
      label: "Rental, 3 days",
      note: "PHP 1,500 a day",
    });
    expect(payLineLabel(line({ quantity: 1 })).label).toBe("Rental, 1 day");
    expect(payLineLabel(line({ code: "DROPOFF", to: "QC" })).label).toBe(
      "Drop-off at another branch",
    );
    expect(payLineLabel(line({ code: "PENALTY", hours_late: 2 })).note).toBe(
      "2 hours late",
    );
    expect(payLineLabel(line({ code: "WAIVER" })).label).toBe("Waiver");
  });
});
