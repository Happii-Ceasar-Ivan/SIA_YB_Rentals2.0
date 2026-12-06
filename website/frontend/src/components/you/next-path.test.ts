import { describe, expect, it } from "vitest";
import {
  firstParam,
  isBookingNext,
  nextOr,
  safeNext,
  withNext,
} from "./next-path";

describe("safeNext", () => {
  it.each(["/search", "/book/licence?next=%2Fbook%2Freview", "/cars/3?a=1#x"])(
    "keeps %s",
    (p) => expect(safeNext(p)).toBe(p),
  );

  it.each([
    "//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "/\n/evil.example",
    "https://evil.example",
    "javascript:alert(1)",
    "evil.example",
    "search",
    "",
    undefined,
    null,
    42,
    "/login",
    "/signup?next=/search",
    "/search\\x",
  ])("refuses %j", (p) => expect(safeNext(p)).toBeNull());

  it("falls back to the default", () => {
    expect(nextOr("//evil.example", "/search")).toBe("/search");
    expect(nextOr("/book/review", "/search")).toBe("/book/review");
  });
});

describe("helpers", () => {
  it("knows booking paths", () => {
    expect(isBookingNext("/book/review")).toBe(true);
    expect(isBookingNext("/cars/3?x=1")).toBe(true);
    expect(isBookingNext("/bookmarks")).toBe(false);
    expect(isBookingNext("/search")).toBe(false);
    expect(isBookingNext(null)).toBe(false);
  });
  it("builds a link with an encoded next", () => {
    expect(withNext("/login", "/book/licence?next=/x")).toBe(
      "/login?next=%2Fbook%2Flicence%3Fnext%3D%2Fx",
    );
    expect(withNext("/login", null)).toBe("/login");
  });
  it("takes the first repeated param", () => {
    expect(firstParam(["/a", "/b"])).toBe("/a");
    expect(firstParam("/a")).toBe("/a");
    expect(firstParam(undefined)).toBeUndefined();
  });
});
