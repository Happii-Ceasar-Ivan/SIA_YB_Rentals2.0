import { describe, expect, it } from "vitest";
import { buildCsp } from "./csp";

function directives(csp: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const part of csp.split(";")) {
    const [name, ...vals] = part.trim().split(/\s+/);
    if (name) out[name] = vals;
  }
  return out;
}
const prod = (uploadOrigin?: string) =>
  directives(buildCsp({ nonce: "abc", dev: false, uploadOrigin }));

describe("buildCsp", () => {
  it("script-src has the nonce and strict-dynamic, no unsafe-inline", () => {
    const s = prod()["script-src"];
    expect(s).toContain("'nonce-abc'");
    expect(s).toContain("'strict-dynamic'");
    expect(s).not.toContain("'unsafe-inline'");
  });
  it("unsafe-eval only in dev", () => {
    expect(prod()["script-src"]).not.toContain("'unsafe-eval'");
    const dev = directives(buildCsp({ nonce: "abc", dev: true }));
    expect(dev["script-src"]).toContain("'unsafe-eval'");
  });
  it("style-src has no nonce and allows inline styles", () => {
    const s = prod()["style-src"];
    expect(s.join(" ")).not.toContain("nonce");
    expect(s).toContain("'unsafe-inline'");
  });
  it("fixed hardening directives", () => {
    const d = prod();
    expect(d["frame-ancestors"]).toEqual(["'none'"]);
    expect(d["object-src"]).toEqual(["'none'"]);
    expect(d["base-uri"]).toEqual(["'self'"]);
    expect(d["form-action"]).toEqual(["'self'"]);
    expect(d["worker-src"]).toEqual(["'self'"]);
    expect(d["frame-src"]).toEqual(["https://www.openstreetmap.org"]);
  });
  it("connect-src is self only without an upload origin", () => {
    expect(prod()["connect-src"]).toEqual(["'self'"]);
  });
  it("connect-src adds a valid upload origin", () => {
    expect(prod("http://127.0.0.1:9000")["connect-src"]).toEqual([
      "'self'",
      "http://127.0.0.1:9000",
    ]);
  });
  it.each(["http://x/path", "javascript:", "", "not a url", "http://x/"])(
    "ignores invalid upload origin %j",
    (v) => {
      expect(prod(v)["connect-src"]).toEqual(["'self'"]);
    },
  );
  it("upgrade-insecure-requests only for an https upload origin", () => {
    expect(prod()).not.toHaveProperty("upgrade-insecure-requests");
    expect(prod("http://127.0.0.1:9000")).not.toHaveProperty(
      "upgrade-insecure-requests",
    );
    expect(prod("https://files.example.com")).toHaveProperty(
      "upgrade-insecure-requests",
    );
  });
});
