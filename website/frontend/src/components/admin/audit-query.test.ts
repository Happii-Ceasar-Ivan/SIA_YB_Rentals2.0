import { describe, expect, it } from "vitest";
import { toAuditQuery, type AuditForm } from "./audit-query";

const empty: AuditForm = {
  service: "",
  actor: "",
  action: "",
  entity: "",
  from: "",
  to: "",
};

describe("toAuditQuery", () => {
  it("sends only the paging for an empty form", () => {
    expect(toAuditQuery(empty, 0)).toEqual({ limit: 50, offset: 0 });
  });
  it("trims values and leaves out empty ones", () => {
    expect(
      toAuditQuery(
        { ...empty, actor: "  u-1 ", action: " user. ", entity: " " },
        0,
      ),
    ).toEqual({ actor: "u-1", action: "user.", limit: 50, offset: 0 });
  });
  it("passes dates and service unchanged", () => {
    expect(
      toAuditQuery(
        { ...empty, service: "billing", from: "2026-12-01", to: "2026-12-09" },
        0,
      ),
    ).toEqual({
      service: "billing",
      from: "2026-12-01",
      to: "2026-12-09",
      limit: 50,
      offset: 0,
    });
  });
  it("does not cap the offset in the browser", () => {
    expect(toAuditQuery(empty, 950).offset).toBe(950);
  });
});
