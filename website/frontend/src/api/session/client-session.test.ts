import { describe, expect, it, vi } from "vitest";
import { ApiProblem, SessionExpiredError, createApiClient } from "../client";
import type { Transport, TransportRequest } from "../transport";

const problem = (status: number, extra: Record<string, unknown> = {}) => ({
  status,
  headers: {},
  body: { type: "about:blank", title: "x", status, ...extra },
});

/** A transport that answers from a function and records every request. */
function fake(
  answer: (
    req: TransportRequest,
    n: number,
  ) => {
    status: number;
    headers?: Record<string, string>;
    body?: unknown;
  },
) {
  const seen: TransportRequest[] = [];
  const transport: Transport = async (req) => {
    seen.push(req);
    const a = answer(req, seen.length);
    return { headers: {}, body: undefined, ...a };
  };
  return { seen, transport };
}

/** Accepts only `Bearer good`. */
const onlyGood = (req: TransportRequest) =>
  req.headers.Authorization === "Bearer good"
    ? { status: 200, body: [] }
    : problem(401);

describe("Authorization and CSRF headers", () => {
  it("sends the session Bearer on session calls but not on auth calls", async () => {
    const { seen, transport } = fake((req) =>
      req.path === "/auth/logout"
        ? { status: 204 }
        : req.path === "/branches"
          ? { status: 200, body: [] }
          : {
              status: 200,
              body: {
                access_token: "t",
                token_type: "Bearer",
                expires_in: 900,
              },
            },
    );
    const api = createApiClient({
      transport,
      getAccessToken: () => "tok",
      getCsrfToken: () => "c1",
    });
    await api.branches();
    await api.login({ email: "a", password: "b" });
    await api.refresh();
    await api.logout();
    expect(seen.map((r) => r.headers.Authorization)).toEqual([
      "Bearer tok",
      undefined,
      undefined,
      undefined,
    ]);
    expect(seen.map((r) => r.headers["X-CSRF-Token"])).toEqual([
      undefined,
      undefined,
      "c1",
      "c1",
    ]);
  });

  it("reads X-CSRF-Token from the yb_csrf cookie by default", async () => {
    document.cookie = "other=1; path=/";
    document.cookie = "yb_csrf=abc123; path=/";
    const { seen, transport } = fake(() => ({ status: 204 }));
    await createApiClient({ transport }).logout();
    expect(seen[0].headers["X-CSRF-Token"]).toBe("abc123");
    document.cookie = "yb_csrf=; path=/; max-age=0";
    await createApiClient({ transport }).logout();
    expect(seen[1].headers["X-CSRF-Token"]).toBeUndefined();
  });
});

describe("401 -> refresh once -> retry once", () => {
  it("refreshes, then retries the call with the new token", async () => {
    const { seen, transport } = fake(onlyGood);
    const refresh = vi.fn(async () => "good");
    const api = createApiClient({
      transport,
      getAccessToken: () => "old",
      refreshAccessToken: refresh,
    });
    await expect(api.branches()).resolves.toEqual([]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(seen.map((r) => r.headers.Authorization)).toEqual([
      "Bearer old",
      "Bearer good",
    ]);
  });

  it("throws SessionExpiredError without retrying when the refresh fails", async () => {
    const { seen, transport } = fake(onlyGood);
    const api = createApiClient({
      transport,
      getAccessToken: () => "old",
      refreshAccessToken: async () => null,
    });
    await expect(api.branches()).rejects.toBeInstanceOf(SessionExpiredError);
    expect(seen).toHaveLength(1);
  });

  it("retries only once: a second 401 ends the session", async () => {
    const { seen, transport } = fake(() => problem(401));
    const expired = vi.fn();
    const api = createApiClient({
      transport,
      getAccessToken: () => "old",
      refreshAccessToken: async () => "new",
      onSessionExpired: expired,
    });
    await expect(api.branches()).rejects.toBeInstanceOf(SessionExpiredError);
    expect(seen).toHaveLength(2);
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it("uses a token another call already refreshed instead of refreshing again", async () => {
    let current = "old";
    const { seen, transport } = fake((req) => {
      current = "good"; // someone refreshed while this request was in flight
      return onlyGood(req);
    });
    const refresh = vi.fn(async () => "never");
    const api = createApiClient({
      transport,
      getAccessToken: () => current,
      refreshAccessToken: refresh,
    });
    await expect(api.branches()).resolves.toEqual([]);
    expect(refresh).not.toHaveBeenCalled();
    expect(seen[1].headers.Authorization).toBe("Bearer good");
  });

  it("does not refresh for login (wrong password, MFA code), setup-token calls or calls sent without a token", async () => {
    const refresh = vi.fn(async () => "good");
    const { transport } = fake(() => problem(401, { mfa_required: true }));
    const api = createApiClient({
      transport,
      getAccessToken: () => null,
      refreshAccessToken: refresh,
    });
    const err = await api
      .login({ email: "a", password: "b" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiProblem);
    expect((err as ApiProblem).problem.mfa_required).toBe(true);
    await expect(api.enrollMfa("setup")).rejects.toBeInstanceOf(ApiProblem);
    await expect(api.refresh()).rejects.toBeInstanceOf(ApiProblem);
    await expect(api.branches()).rejects.toBeInstanceOf(ApiProblem); // anonymous: plain 401
    expect(refresh).not.toHaveBeenCalled();
  });

  it("resends the same Idempotency-Key on the retry", async () => {
    const { seen, transport } = fake((req) =>
      req.headers.Authorization === "Bearer good"
        ? { status: 500 }
        : problem(401),
    );
    const api = createApiClient({
      transport,
      getAccessToken: () => "old",
      refreshAccessToken: async () => "good",
    });
    await api
      .reserve({ vehicle_id: 1, start: "s", end: "e" }, "key-1")
      .catch(() => undefined);
    expect(seen.map((r) => r.headers["Idempotency-Key"])).toEqual([
      "key-1",
      "key-1",
    ]);
  });
});

describe("429 Retry-After", () => {
  it("exposes retryAfterSeconds from the header", async () => {
    const api = (headers: Record<string, string>) =>
      createApiClient({
        transport: fake(() => ({ ...problem(429), headers })).transport,
      });
    const err = await api({ "retry-after": "900" })
      .login({ email: "a", password: "b" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiProblem);
    expect((err as ApiProblem).status).toBe(429);
    expect((err as ApiProblem).retryAfterSeconds).toBe(900);

    const none = await api({})
      .login({ email: "a", password: "b" })
      .then(
        () => {
          throw new Error("expected 429");
        },
        (e: unknown) => e as ApiProblem,
      );
    expect(none.retryAfterSeconds).toBeUndefined();
    const date = await api({ "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" })
      .login({ email: "a", password: "b" })
      .then(
        () => {
          throw new Error("expected 429");
        },
        (e: unknown) => e as ApiProblem,
      );
    expect(date.retryAfterSeconds).toBeUndefined();
  });
});
