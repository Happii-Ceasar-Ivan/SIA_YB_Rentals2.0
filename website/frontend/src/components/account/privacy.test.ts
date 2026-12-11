import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiContractError,
  ApiNetworkError,
  ApiProblem,
  SessionExpiredError,
  session,
} from "@/api";
import {
  deletionFailure,
  endLocalSession,
  exportFailure,
  exportFileName,
  exportWait,
  saveJsonFile,
} from "./privacy";

afterEach(() => vi.restoreAllMocks());

const problem = (
  status: number,
  extra: Record<string, unknown> = {},
  retry?: number,
) =>
  new ApiProblem(
    { type: "about:blank", title: "t", status, ...extra } as never,
    retry,
  );

describe("privacy helpers", () => {
  it("exportFileName builds yb-data-export-YYYYMMDD.json from generated_at", () => {
    expect(exportFileName("2026-12-07T10:15:00+00:00")).toBe(
      "yb-data-export-20261207.json",
    );
  });

  it("exportWait says hours for long waits", () => {
    expect(exportWait(86400)).toBe("in about 24 hours");
    expect(exportWait(90)).toBe("in 2 minutes");
    expect(exportWait(undefined)).toBe("in a minute");
  });

  it("deletionFailure maps every status", () => {
    expect(
      deletionFailure(problem(403, { code: "PASSWORD_CONFIRM_FAILED" })),
    ).toMatchObject({
      title: "Your password is not correct.",
      field: "password",
      detail: "That password is not correct. Nothing was deleted.",
    });
    expect(deletionFailure(problem(403)).title).toBe(
      "Account deletion is for customer accounts.",
    );
    expect(
      deletionFailure(
        problem(409, { reasons: ["UPCOMING_RESERVATION", "OPEN_RENTAL"] }),
      ),
    ).toMatchObject({
      title: "You can't delete your account yet.",
      reasons: ["UPCOMING_RESERVATION", "OPEN_RENTAL"],
    });
    expect(
      deletionFailure(problem(409, { code: "ALREADY_DELETED" })).outcome,
    ).toBe("done");
    expect(deletionFailure(problem(422)).title).toBe("Check the form.");
    expect(deletionFailure(problem(429, {}, 120))).toMatchObject({
      title: "Too many wrong passwords.",
      detail: expect.stringContaining("in 2 minutes"),
    });
    expect(deletionFailure(problem(503)).title).toBe("Our system is busy.");
    expect(deletionFailure(problem(401))).toMatchObject({
      title: "Your sign-in has expired.",
      signIn: true,
    });
    expect(deletionFailure(new SessionExpiredError()).signIn).toBe(true);
    expect(deletionFailure(new ApiNetworkError()).title).toBe(
      "We couldn't reach the server.",
    );
    expect(deletionFailure(new ApiContractError("x", [])).outcome).toBe("done");
    expect(deletionFailure(new Error("boom")).title).toBe(
      "Something went wrong.",
    );
  });

  it("exportFailure maps 401, 403, 429, 503, network, other", () => {
    expect(exportFailure(problem(401))).toMatchObject({ signIn: true });
    expect(exportFailure(new SessionExpiredError()).signIn).toBe(true);
    expect(exportFailure(problem(403)).title).toBe(
      "Data download is for customer accounts.",
    );
    expect(exportFailure(problem(429, {}, 7200)).detail).toContain(
      "in about 2 hours",
    );
    expect(exportFailure(problem(503)).detail).toContain("still counts");
    expect(exportFailure(new ApiNetworkError()).title).toContain("offline");
    expect(exportFailure(new Error("x")).title).toBe(
      "We couldn't make your file.",
    );
  });

  it("saveJsonFile revokes the object URL even if click throws", () => {
    const create = vi.fn(() => "blob:x");
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => saveJsonFile({ a: 1 }, "f.json")).toThrow("blocked");
    expect(revoke).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith("blob:x");
    expect(document.body.querySelector("a")).toBeNull();
  });

  it("endLocalSession ends the in-memory session without a network call", () => {
    const end = vi
      .spyOn(session, "onSessionExpired")
      .mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    endLocalSession();
    expect(end).toHaveBeenCalledOnce();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
