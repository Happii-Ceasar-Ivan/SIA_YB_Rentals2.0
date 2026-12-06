import { describe, expect, it } from "vitest";
import {
  addDays,
  addMinutes,
  addMonths,
  earliestPickup,
  followReturn,
  manilaNow,
  monthWeeks,
  roundUp30,
  timeLabel,
  triggerLabel,
} from "./datetime";

describe("datetime helpers", () => {
  it("reads Manila time (UTC+8) from an instant, across midnight", () => {
    expect(manilaNow(new Date("2026-12-06T17:05:00Z"))).toBe(
      "2026-12-07T01:05",
    );
    expect(manilaNow(new Date("2026-12-06T03:00:00Z"))).toBe(
      "2026-12-06T11:00",
    );
  });

  it("rounds the earliest pick-up up to the next half hour", () => {
    expect(earliestPickup(new Date("2026-12-06T03:01:00Z"))).toBe(
      "2026-12-06T11:30",
    );
    expect(earliestPickup(new Date("2026-12-06T03:31:00Z"))).toBe(
      "2026-12-06T12:00",
    );
    expect(roundUp30("2026-12-06T11:30")).toBe("2026-12-06T11:30");
    expect(roundUp30("2026-12-31T23:40")).toBe("2027-01-01T00:00");
  });

  it("does calendar maths without a time zone", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addMonths("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-15");
    expect(addMinutes("2026-12-31T23:45", 30)).toBe("2027-01-01T00:15");
  });

  it("lays out December 2026 Sunday-first (1 Dec is a Tuesday)", () => {
    const weeks = monthWeeks(2026, 11);
    expect(weeks[0]).toEqual([
      null,
      null,
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
    ]);
    expect(weeks.every((w) => w.length === 7)).toBe(true);
    expect(weeks.flat().filter(Boolean)).toHaveLength(31);
  });

  it("words the trigger plainly and adds the year only when it is not this year", () => {
    const now = new Date("2026-12-06T03:00:00Z");
    expect(triggerLabel("2026-12-12T09:00", now)).toBe("Sat 12 Dec, 9:00 AM");
    expect(triggerLabel("2027-01-15T13:30", now)).toBe(
      "Fri 15 Jan 2027, 1:30 PM",
    );
    expect(timeLabel("00:00")).toBe("12:00 AM");
    expect(timeLabel("12:30")).toBe("12:30 PM");
  });

  it("moves return to pick-up + 1 day at the same time when pick-up passes it", () => {
    expect(followReturn("2027-01-18T10:00", "2027-01-15T09:00")).toBe(
      "2027-01-19T10:00",
    );
    expect(followReturn("2027-01-15T09:00", "2027-01-15T09:00")).toBe(
      "2027-01-16T09:00",
    );
    expect(followReturn("2027-01-15T09:00", "2027-01-18T09:00")).toBe(
      "2027-01-18T09:00",
    );
    expect(followReturn("2027-01-15T09:00", "")).toBe("");
  });
});
