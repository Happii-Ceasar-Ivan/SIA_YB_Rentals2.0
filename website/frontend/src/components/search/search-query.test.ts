import { describe, expect, it } from "vitest";
import {
  carHref,
  END_ERROR,
  formatWhen,
  isComplete,
  parseSearch,
  searchHref,
  toManilaIso,
  validate,
} from "./search-query";

const q = {
  branch: "MKT",
  returnBranch: "",
  vehicleClass: "FAMILY_SUV",
  start: "2027-01-15T09:00",
  end: "2027-01-18T09:00",
};

describe("search query", () => {
  it("reads the home form params, dropping bad values", () => {
    expect(
      parseSearch({
        branch: "QC",
        class: "FAMILY_SUV",
        start: "2027-01-15T09:00",
        end: "nonsense",
        return_branch: ["NAIA", "x"],
      }),
    ).toEqual({
      branch: "QC",
      returnBranch: "NAIA",
      vehicleClass: "FAMILY_SUV",
      start: "2027-01-15T09:00",
      end: "",
    });
    expect(parseSearch({ class: "SPACESHIP" }).vehicleClass).toBe("");
  });

  it("sends Manila ISO with +08:00", () => {
    expect(toManilaIso("2027-01-15T09:00")).toBe("2027-01-15T09:00:00+08:00");
  });

  it("needs both dates and end after start", () => {
    expect(isComplete(q)).toBe(true);
    expect(isComplete({ ...q, end: q.start })).toBe(false);
    expect(validate({ ...q, end: "2027-01-14T09:00" })).toEqual({
      end: END_ERROR,
    });
    expect(validate({ ...q, start: "" }).start).toMatch(/pick-up/);
    expect(validate(q)).toEqual({});
  });

  it("builds links that carry the search", () => {
    expect(searchHref(q)).toBe(
      "/search?branch=MKT&class=FAMILY_SUV&start=2027-01-15T09%3A00&end=2027-01-18T09%3A00",
    );
    expect(carHref(7, q)).toMatch(
      /^\/cars\/7\?branch=MKT&class=FAMILY_SUV&start=/,
    );
  });

  it("formats a time for display without shifting it", () => {
    expect(formatWhen("2027-01-15T09:00")).toBe("15 Jan 2027, 9:00 am");
    expect(formatWhen("bad")).toBe("bad");
  });
});
