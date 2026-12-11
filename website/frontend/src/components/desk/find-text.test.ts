import { describe, expect, it } from "vitest";
import type { RentalSummary } from "@/api";
import { NO_RENTAL_MESSAGE, hopTarget } from "./find-text";

// URL review (F6-2 item 6): the desk search text never reaches the page URL.
const HREF = /^\/desk\/(release|return)\/[^?#]+$/;
const rental = (status: string, rental_id: string) =>
  ({ rental_id, status }) as unknown as RentalSummary;

describe("hopTarget", () => {
  it.each([
    ["READY", "/desk/release/"],
    ["RELEASED", "/desk/return/"],
    ["OVERDUE", "/desk/return/"],
  ])(
    "%s gives a plain path with no query string or fragment",
    (status, prefix) => {
      const term = "Juan Dela Cruz";
      const t = hopTarget(
        rental(status, "3f2b6c1e-0d4a-4a7e-9a55-1c2d3e4f5a6b"),
      );
      expect(t).toHaveProperty("href");
      const href = (t as { href: string }).href;
      expect(href).toMatch(HREF);
      expect(href.startsWith(prefix)).toBe(true);
      expect(href).not.toContain(term);
      expect(href).not.toContain(encodeURIComponent(term));
    },
  );

  it("encodes an id so it cannot add a query string or fragment", () => {
    const t = hopTarget(rental("READY", "a?q=Juan#x"));
    const href = (t as { href: string }).href;
    expect(href).toMatch(HREF);
  });

  it("gives a fixed message, not a URL, when no rental is waiting", () => {
    expect(hopTarget(undefined)).toEqual({ message: NO_RENTAL_MESSAGE });
    expect(hopTarget(rental("RETURNED", "r1"))).toEqual({
      message: NO_RENTAL_MESSAGE,
    });
  });
});
