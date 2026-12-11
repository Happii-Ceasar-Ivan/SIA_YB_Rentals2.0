import { describe, expect, it } from "vitest";
import { mocksOn } from "./mock-flag";

describe("mocksOn (fail closed in production)", () => {
  it.each([
    ["true", "production", true],
    ["false", "development", false],
    [undefined, "production", false],
    [undefined, "development", true],
    [undefined, "test", true],
    ["yes", "production", false],
  ] as const)("flag %j in %s -> %s", (flag, env, want) => {
    expect(mocksOn(flag, env)).toBe(want);
  });
});
