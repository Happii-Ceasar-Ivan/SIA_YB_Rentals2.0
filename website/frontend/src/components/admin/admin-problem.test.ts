import { describe, expect, it } from "vitest";
import {
  ApiContractError,
  ApiNetworkError,
  ApiProblem,
  SessionExpiredError,
} from "@/api";
import { adminProblem } from "./admin-problem";

const problem = (
  status: number,
  detail?: string,
  errors?: { field?: string; msg?: string }[],
  retry?: number,
) =>
  new ApiProblem(
    { type: "about:blank", title: `HTTP ${status}`, status, detail, errors },
    retry,
  );

describe("adminProblem", () => {
  it("marks a 403 on a read as denied", () => {
    expect(adminProblem(problem(403), "load").denied).toBe(true);
  });
  it("keeps the server's words on a 403 change and does not lock out", () => {
    const n = adminProblem(
      problem(403, "owner_admin accounts are managed outside the API"),
      "change",
    );
    expect(n.denied).toBeUndefined();
    expect(n.detail).toBe("owner_admin accounts are managed outside the API");
  });
  it("keeps the detail of a 409", () => {
    const n = adminProblem(
      problem(409, "You cannot disable or demote yourself"),
      "change",
    );
    expect(n.detail).toBe("You cannot disable or demote yourself");
  });
  it("maps 422 errors to field keys", () => {
    const n = adminProblem(
      problem(422, undefined, [{ field: "body.branch", msg: "required" }]),
      "change",
    );
    expect(n.fields).toEqual({ branch: "required" });
    expect(n.title).toBe("Check the highlighted fields.");
  });
  it("shows the detail of a 422 without field errors", () => {
    const n = adminProblem(
      problem(422, "offset + limit must be at most 1000."),
      "load",
    );
    expect(n.detail).toBe("offset + limit must be at most 1000.");
  });
  it("tells the admin to repeat a 503 change", () => {
    const n = adminProblem(
      problem(503, "Session cut-off not confirmed"),
      "change",
    );
    expect(`${n.title} ${n.detail}`).toContain("Repeat the same action");
    expect(n.detail).toContain("Session cut-off not confirmed");
  });
  it("shows the service named by a 503 read", () => {
    const n = adminProblem(problem(503, "billing did not answer"), "load");
    expect(n.detail).toBe("billing did not answer");
  });
  it("uses the shared wait text for 429", () => {
    const n = adminProblem(problem(429, undefined, undefined, 120), "change");
    expect(n.detail).toBe("Try again in about 2 minutes.");
  });
  it("handles network, session and contract errors", () => {
    expect(adminProblem(new ApiNetworkError(), "load").title).toContain(
      "offline",
    );
    expect(adminProblem(new SessionExpiredError(), "load").title).toBe(
      "Your session has ended.",
    );
    expect(adminProblem(new ApiContractError("x", []), "load").title).toContain(
      "not in the expected shape",
    );
    expect(adminProblem(new Error("x"), "load").title).toBe(
      "Something went wrong.",
    );
  });
  it("words 404 with the server's detail", () => {
    expect(
      adminProblem(problem(404, "User not found"), "change"),
    ).toMatchObject({
      title: "Not found.",
      detail: "User not found",
    });
  });
});
