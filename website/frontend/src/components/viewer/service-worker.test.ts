import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// 3D models and backgrounds are 400 KB each: the service worker must never cache them.
describe("public/sw.js", () => {
  const source = readFileSync(resolve(process.cwd(), "public/sw.js"), "utf8");

  it("precaches only the offline page", () => {
    const adds = source.match(/cache\.add(All)?\(/g) ?? [];
    expect(adds).toEqual(["cache.add("]);
    expect(source).toContain('const OFFLINE_URL = "/offline"');
  });

  it("has no rule that touches /models/ (code, not the comment)", () => {
    const code = source.replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toContain("/models");
  });
});
