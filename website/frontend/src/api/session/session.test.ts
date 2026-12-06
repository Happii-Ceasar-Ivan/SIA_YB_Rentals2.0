import { beforeEach, describe, expect, it } from "vitest";
import { ApiProblem, SessionExpiredError, createApiClient } from "../client";
import {
  MOCK_PASSWORD,
  MOCK_TOTP,
  createMockTransport,
  mockEndRefreshSession,
  mockExpireAccessTokens,
  resetMockState,
} from "../mock";
import type { Transport, TransportRequest } from "../transport";
import { reservationKeyFor } from "../reservation-key";
import { readCookie } from "./csrf";
import { createSession } from "./session";

const CUSTOMER = { email: "ana.reyes@example.test", password: MOCK_PASSWORD };

/** A fresh session + client on the shared mock backend (a new one = a page reload). */
function page(wrap?: (t: Transport) => Transport) {
  const seen: TransportRequest[] = [];
  const mock = createMockTransport();
  const base: Transport = async (req) => {
    seen.push(req);
    return mock(req);
  };
  const transport = wrap ? wrap(base) : base;
  const session = createSession(() => api);
  const api = createApiClient({
    transport,
    getAccessToken: session.getAccessToken,
    refreshAccessToken: session.refreshAccessToken,
    onSessionExpired: session.onSessionExpired,
  });
  const count = (path: string) => seen.filter((r) => r.path === path).length;
  return { api, session, seen, count };
}

beforeEach(() => {
  resetMockState();
  localStorage.clear();
  sessionStorage.clear();
});

describe("sign in and the in-memory token", () => {
  it("signs in, loads the user and sends the Bearer from memory only", async () => {
    const { api, session, seen } = page();
    expect(session.getSnapshot().status).toBe("unknown");
    const res = await session.signIn(CUSTOMER);
    expect(res.kind).toBe("signedIn");
    expect(session.getSnapshot()).toMatchObject({
      status: "authenticated",
      user: { email: CUSTOMER.email },
    });
    await api.me();
    const token = session.getAccessToken();
    expect(token).toBeTruthy();
    expect(seen.at(-1)!.headers.Authorization).toBe(`Bearer ${token}`);
    // never persisted anywhere readable
    const stored = [
      ...Object.values(localStorage),
      ...Object.values(sessionStorage),
      document.cookie,
      location.href,
    ].join(" ");
    expect(stored).not.toContain(token!);
    // the server set the JS-readable CSRF cookie
    expect(readCookie("yb_csrf")).toBeTruthy();
  });

  it("returns mfaSetupRequired for staff without MFA, then completes the setup", async () => {
    const { session } = page();
    const res = await session.signIn({
      email: "gina.lopez@example.test",
      password: MOCK_PASSWORD,
    });
    if (res.kind !== "mfaSetupRequired") throw new Error("expected setup");
    expect(session.getAccessToken()).toBeNull();
    expect(session.getSnapshot().status).not.toBe("authenticated");
    const user = await session.completeMfaSetup(MOCK_TOTP, res.setupToken);
    expect(user.email).toBe("gina.lopez@example.test");
    expect(session.getSnapshot().status).toBe("authenticated");
  });

  it("throws ApiProblem with mfa_required when a staff code is missing, without a refresh", async () => {
    const { session, count } = page();
    const err = await session
      .signIn({ email: "carla.santos@example.test", password: MOCK_PASSWORD })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiProblem);
    expect((err as ApiProblem).status).toBe(401);
    expect((err as ApiProblem).problem.mfa_required).toBe(true);
    expect(count("/auth/refresh")).toBe(0);
    expect(session.getSnapshot().status).not.toBe("authenticated");
    const ok = await session.signIn({
      email: "carla.santos@example.test",
      password: MOCK_PASSWORD,
      totp: MOCK_TOTP,
    });
    expect(ok.kind).toBe("signedIn");
  });

  it("signUp creates the account and signs in", async () => {
    const { session } = page();
    const res = await session.signUp({
      email: "new.one@example.test",
      password: "a-long-password",
      name: "New One",
      mobile: "+63 917 555 0100",
      consent: true,
    });
    expect(res.kind).toBe("signedIn");
    expect(session.getSnapshot().user?.email).toBe("new.one@example.test");
  });
});

describe("401 -> refresh once -> continue", () => {
  it("concurrent 401s share one refresh, then every call succeeds", async () => {
    const { api, session, count } = page();
    await session.signIn(CUSTOMER);
    const before = session.getAccessToken();
    mockExpireAccessTokens();
    const results = await Promise.all([api.me(), api.me(), api.me(), api.me()]);
    expect(results.every((r) => r.email === CUSTOMER.email)).toBe(true);
    expect(count("/auth/refresh")).toBe(1);
    expect(session.getAccessToken()).not.toBe(before);
    expect(session.getSnapshot().status).toBe("authenticated");
  });

  it("refresh fails -> SessionExpiredError, token cleared, status anonymous", async () => {
    const { api, session, count } = page();
    await session.signIn(CUSTOMER);
    mockExpireAccessTokens();
    mockEndRefreshSession();
    const errs = await Promise.all(
      [api.me(), api.me()].map((p) => p.catch((e: unknown) => e)),
    );
    expect(errs.every((e) => e instanceof SessionExpiredError)).toBe(true);
    expect(count("/auth/refresh")).toBe(1);
    expect(session.getAccessToken()).toBeNull();
    expect(session.getSnapshot()).toEqual({ status: "anonymous", user: null });
  });

  it("a network error during refresh is thrown and keeps the session", async () => {
    let offline = false;
    const { api, session } = page((t) => async (req) => {
      if (offline && req.path === "/auth/refresh")
        throw new TypeError("offline");
      return t(req);
    });
    await session.signIn(CUSTOMER);
    mockExpireAccessTokens();
    offline = true;
    await expect(api.me()).rejects.toThrow("Could not reach the server");
    expect(session.getSnapshot().status).toBe("authenticated");
    offline = false;
    await expect(api.me()).resolves.toMatchObject({ email: CUSTOMER.email });
  });
});

describe("bootstrap (page load)", () => {
  it("restores the session with one refresh, however often it is called", async () => {
    await page().session.signIn(CUSTOMER);
    const reload = page(); // memory is gone, the cookies stay
    expect(reload.session.getAccessToken()).toBeNull();
    await Promise.all([reload.session.bootstrap(), reload.session.bootstrap()]);
    await reload.session.bootstrap();
    expect(reload.count("/auth/refresh")).toBe(1);
    expect(reload.session.getSnapshot()).toMatchObject({
      status: "authenticated",
      user: { email: CUSTOMER.email },
    });
  });

  it("is anonymous without a request when there is no yb_csrf cookie", async () => {
    const { session, seen } = page();
    await session.bootstrap();
    expect(seen).toHaveLength(0);
    expect(session.getSnapshot().status).toBe("anonymous");
  });

  it("is anonymous when the refresh cookie is no longer valid", async () => {
    await page().session.signIn(CUSTOMER);
    mockEndRefreshSession();
    const reload = page();
    await reload.session.bootstrap();
    expect(reload.session.getSnapshot().status).toBe("anonymous");
  });
});

describe("sign out", () => {
  it("calls logout with the CSRF header and forgets the token", async () => {
    const { session, seen } = page();
    await session.signIn(CUSTOMER);
    const csrf = readCookie("yb_csrf");
    await session.signOut();
    const logout = seen.find((r) => r.path === "/auth/logout")!;
    expect(logout.headers["X-CSRF-Token"]).toBe(csrf);
    expect(session.getAccessToken()).toBeNull();
    expect(session.getSnapshot().status).toBe("anonymous");
    expect(readCookie("yb_csrf")).toBeNull();
    // the server session is gone too
    const reload = page();
    await reload.session.bootstrap();
    expect(reload.session.getSnapshot().status).toBe("anonymous");
  });

  it("forgets a kept booking key, so the next person on the tab gets a new one", async () => {
    const { session } = page();
    await session.signIn(CUSTOMER);
    const trip = {
      vehicle_id: 1,
      start: "2026-12-20T10:00:00+08:00",
      end: "2026-12-21T10:00:00+08:00",
    };
    const kept = reservationKeyFor(trip);
    await session.signOut();
    expect(reservationKeyFor(trip)).not.toBe(kept);
  });

  it("clears memory even when logout cannot reach the server", async () => {
    const { session } = page((t) => async (req) => {
      if (req.path === "/auth/logout") throw new TypeError("offline");
      return t(req);
    });
    await session.signIn(CUSTOMER);
    await expect(session.signOut()).rejects.toThrow();
    expect(session.getAccessToken()).toBeNull();
    expect(session.getSnapshot().status).toBe("anonymous");
  });
});

describe("mock cookie endpoints", () => {
  it("refresh and logout answer 403 without the CSRF header", async () => {
    const { session } = page();
    await session.signIn(CUSTOMER);
    const noCsrf = createApiClient({
      transport: createMockTransport(),
      getCsrfToken: () => null,
    });
    await expect(noCsrf.refresh()).rejects.toMatchObject({ status: 403 });
    await expect(noCsrf.logout()).rejects.toMatchObject({ status: 403 });
  });
});

describe("subscribe", () => {
  it("notifies listeners on every status change", async () => {
    const { session } = page();
    const seen: string[] = [];
    const stop = session.subscribe(() =>
      seen.push(session.getSnapshot().status),
    );
    await session.signIn(CUSTOMER);
    await session.signOut();
    stop();
    await session.signIn(CUSTOMER);
    expect(seen).toEqual(["authenticated", "anonymous"]);
  });
});
