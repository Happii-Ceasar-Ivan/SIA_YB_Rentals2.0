import { describe, expect, it } from "vitest";
import {
  ApiContractError,
  ApiNetworkError,
  ApiProblem,
  SessionExpiredError,
  type RateCard,
  type RateScheduleItem,
} from "@/api";
import {
  ROWS,
  buildRequest,
  checkAmount,
  currentRates,
  initialValues,
  pesoCents,
  rateFailure,
  rowLabel,
} from "./rate-form";

const base = {
  model: "Vios",
  seats: 5,
  transmissions: ["AUTOMATIC" as const],
  daily_rate: 1500,
  overdue_hourly_rate: 150,
  overdue_ladder: [],
};

const card: RateCard = {
  effective_from: "2026-12-01",
  currency: "PHP",
  classes: [
    {
      ...base,
      vehicle_class: "ECONOMY_SEDAN",
      rates: [
        {
          branch: "QC",
          daily_rate: 1500,
          overdue_hourly_rate: 150,
          effective_from: "2026-12-01",
        },
        {
          branch: "MKT",
          daily_rate: 1650,
          overdue_hourly_rate: 150,
          effective_from: "2026-12-01",
        },
        {
          branch: "NAIA",
          daily_rate: 1800,
          overdue_hourly_rate: 150,
          effective_from: "2026-12-01",
        },
      ],
    },
    { ...base, vehicle_class: "FAMILY_SUV" },
  ],
  dropoff_fees: [],
};

const sent: RateScheduleItem[] = [
  {
    branch: "QC",
    vehicle_class: "ECONOMY_SEDAN",
    daily_rate: 1600,
    overdue_hourly_rate: 150,
  },
];

function problem(
  status: number,
  extra: Record<string, unknown> = {},
  title = `HTTP ${status}`,
) {
  return new ApiProblem({
    type: "about:blank",
    title,
    status,
    ...extra,
  });
}

describe("rate-form", () => {
  it("checkAmount mirrors the spec bounds", () => {
    expect(checkAmount("0", "daily")).toBe("Enter an amount above PHP 0.");
    expect(checkAmount("0.00", "daily")).toBe("Enter an amount above PHP 0.");
    expect(checkAmount("100000", "daily")).toBeNull();
    expect(checkAmount("100000.01", "daily")).toBe(
      "A daily rate can be at most PHP 100,000.00.",
    );
    expect(checkAmount("10000", "hourly")).toBeNull();
    expect(checkAmount("10000.01", "hourly")).toBe(
      "A late rate can be at most PHP 10,000.00.",
    );
    expect(checkAmount("12.345", "daily")).toBe("Use at most two decimals.");
    expect(checkAmount("abc", "daily")).toBe(
      "Enter an amount like 1500 or 1500.50.",
    );
    expect(checkAmount("", "daily")).toBe(
      "Enter an amount like 1500 or 1500.50.",
    );
    expect(checkAmount("-5", "daily")).toBe(
      "Enter an amount like 1500 or 1500.50.",
    );
    expect(checkAmount("1500.5", "daily")).toBeNull();
  });

  it("has nine rows in branch order, then class order", () => {
    expect(ROWS).toHaveLength(9);
    expect(ROWS[0]).toMatchObject({
      branch: "QC",
      vehicleClass: "ECONOMY_SEDAN",
    });
    expect(ROWS[1]).toMatchObject({ branch: "QC", vehicleClass: "FAMILY_SUV" });
    expect(ROWS[3]).toMatchObject({ branch: "MKT" });
    expect(rowLabel("QC", "ECONOMY_SEDAN")).toBe(
      "PUPQC Campus Hub, Economy Sedan",
    );
    expect(rowLabel("XX", "ODD")).toBe("XX, ODD");
    expect(pesoCents(1600.5)).toBe("1,600.50");
  });

  it("buildRequest sends only changed rows", () => {
    const current = currentRates(card);
    const values = {
      ...initialValues(current),
      "QC.ECONOMY_SEDAN.daily_rate": "1600.00",
    };
    const out = buildRequest(values, current, "2026-12-20");
    expect(out.errors).toEqual({});
    expect(out.formError).toBeNull();
    expect(out.body).toEqual({
      effective_from: "2026-12-20",
      rates: [
        {
          branch: "QC",
          vehicle_class: "ECONOMY_SEDAN",
          daily_rate: 1600,
          overdue_hourly_rate: 150,
        },
      ],
    });
  });

  it("sends a filled row that has no current rate", () => {
    const current = currentRates(card);
    const values = {
      ...initialValues(current),
      "QC.FAMILY_SUV.daily_rate": "2100",
      "QC.FAMILY_SUV.overdue_hourly_rate": "200.50",
    };
    const out = buildRequest(values, current, "2026-12-20");
    expect(out.body?.rates).toEqual([
      {
        branch: "QC",
        vehicle_class: "FAMILY_SUV",
        daily_rate: 2100,
        overdue_hourly_rate: 200.5,
      },
    ]);
  });

  it("nothing changed gives a form error and no body", () => {
    const current = currentRates(card);
    const out = buildRequest(initialValues(current), current, "2026-12-20");
    expect(out.body).toBeNull();
    expect(out.errors).toEqual({});
    expect(out.formError).toBe("Change at least one rate before you schedule.");
  });

  it("a half-filled row puts the error on the empty field", () => {
    const current = currentRates(card);
    const values = {
      ...initialValues(current),
      "QC.FAMILY_SUV.daily_rate": "2100",
    };
    const out = buildRequest(values, current, "2026-12-20");
    expect(out.body).toBeNull();
    expect(out.errors).toEqual({
      "QC.FAMILY_SUV.overdue_hourly_rate": "Enter both amounts for this row.",
    });
    expect(out.formError).toBeNull();
  });

  it("reports a bad amount on its own field", () => {
    const current = currentRates(card);
    const values = {
      ...initialValues(current),
      "QC.ECONOMY_SEDAN.daily_rate": "0",
    };
    const out = buildRequest(values, current, "2026-12-20");
    expect(out.body).toBeNull();
    expect(out.errors["QC.ECONOMY_SEDAN.daily_rate"]).toBe(
      "Enter an amount above PHP 0.",
    );
  });

  it("currentRates is null where classes[].rates is missing", () => {
    const current = currentRates(card);
    expect(current["QC.ECONOMY_SEDAN"]).toEqual({
      daily: 1500,
      hourly: 150,
      from: "2026-12-01",
    });
    expect(current["NAIA.ECONOMY_SEDAN"]?.daily).toBe(1800);
    expect(current["QC.FAMILY_SUV"]).toBeNull();
    expect(current["QC.PREMIUM_VAN"]).toBeNull();
    const values = initialValues(current);
    expect(values["QC.ECONOMY_SEDAN.daily_rate"]).toBe("1500.00");
    expect(values["QC.FAMILY_SUV.daily_rate"]).toBe("");
  });

  describe("rateFailure maps every row of the copy table", () => {
    it("409 with the row members", () => {
      const out = rateFailure(
        problem(409, {
          branch: "QC",
          vehicle_class: "ECONOMY_SEDAN",
          effective_from: "2026-12-20",
        }),
        sent,
        "2026-12-20",
      );
      expect(out.title).toBe("A different rate is already scheduled.");
      expect(out.detail).toBe(
        "PUPQC Campus Hub, Economy Sedan already has another rate from 20 December 2026. Nothing was saved. Pick a later date for this row.",
      );
    });

    it("409 without members", () => {
      const out = rateFailure(problem(409), sent, "2026-12-20");
      expect(out.title).toBe("A different rate is already scheduled.");
      expect(out.detail).toBe(
        "One of these rows already has another rate from 20 December 2026. Nothing was saved. Pick a later date.",
      );
    });

    it("422 on a row field", () => {
      const out = rateFailure(
        problem(422, {
          errors: [{ field: "rates.0.daily_rate", msg: "too high" }],
        }),
        sent,
        "2026-12-20",
      );
      expect(out.title).toBe("The server did not accept these rates.");
      expect(out.detail).toBe("Nothing was saved.");
      expect(out.fields).toEqual({ "QC.ECONOMY_SEDAN.daily_rate": "too high" });
    });

    it("422 on the date", () => {
      const out = rateFailure(
        problem(422, {
          errors: [{ field: "effective_from", msg: "must be after today" }],
        }),
        sent,
        "2026-12-20",
      );
      expect(out.title).toBe("The server did not accept the date.");
      expect(out.detail).toBe(
        "Choose a day after today (Manila time). Nothing was saved.",
      );
      expect(out.fields).toEqual({
        effective_from: "Choose a day after today.",
      });
    });

    it("422 that names the date only in its title", () => {
      const out = rateFailure(
        problem(422, {}, "effective_from must be after today (Asia/Manila)"),
        sent,
        "2026-12-20",
      );
      expect(out.title).toBe("The server did not accept the date.");
    });

    it("422 other", () => {
      const out = rateFailure(
        problem(422, {}, "Each branch and class may appear once"),
        sent,
        "2026-12-20",
      );
      expect(out.title).toBe("The server did not accept these rates.");
      expect(out.detail).toBe(
        "Each branch and class may appear once. Nothing was saved.",
      );
      expect(out.fields).toBeUndefined();
    });

    it("403, 401, 503", () => {
      expect(rateFailure(problem(403), sent, "2026-12-20")).toEqual({
        title: "Only the owner can schedule rates.",
        detail: "Nothing was saved.",
      });
      expect(rateFailure(problem(401), sent, "2026-12-20")).toEqual({
        title: "Your session has ended.",
        detail: "Sign in again, then schedule the rates. Nothing was saved.",
      });
      expect(rateFailure(new SessionExpiredError(), sent, "x").title).toBe(
        "Your session has ended.",
      );
      expect(rateFailure(problem(503), sent, "2026-12-20")).toEqual({
        title: "Our system is busy.",
        detail: "Nothing was saved. Try again in a few minutes.",
      });
    });

    it("network, contract and other errors", () => {
      const generic = {
        title: "We could not confirm the change.",
        detail:
          "Reload the page and review again. Sending the same rates again is safe: the server reports them as already scheduled.",
      };
      expect(rateFailure(new ApiNetworkError(), sent, "x")).toEqual(generic);
      expect(
        rateFailure(new ApiContractError("putRates", []), sent, "x"),
      ).toEqual(generic);
      expect(rateFailure(new Error("boom"), sent, "x")).toEqual(generic);
      expect(rateFailure(problem(500), sent, "x")).toEqual(generic);
    });
  });
});
