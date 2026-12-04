import { describe, expect, it } from "vitest";
import { formatPeso } from "./format";

describe("formatPeso", () => {
  it("formats with a thousands separator and no decimals", () => {
    expect(formatPeso(1500)).toBe("1,500");
    expect(formatPeso(3500)).toBe("3,500");
  });
});
