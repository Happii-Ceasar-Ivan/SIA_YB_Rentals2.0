import { z } from "zod";
import { expect, it } from "vitest";
import "./schemas";

it("zod runs without JIT (no Function() probe under the page CSP)", () => {
  expect(z.config().jitless).toBe(true);
});
