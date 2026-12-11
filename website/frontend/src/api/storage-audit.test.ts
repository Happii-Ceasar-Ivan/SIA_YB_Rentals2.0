import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApiClient } from "./client";
import { reserveWithKey } from "./reservation-key";
import { createSession } from "./session/session";
import { httpTransport } from "./transport";

// F6-2 item 4: what the browser side stores during login, /me, reserve, refresh and logout.
const TOKEN = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MSJ9.c2lnbmF0dXJlLWJ5dGVz";
const REFRESHED = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MiJ9.cmVmcmVzaGVkLXNpZw";
const PII = {
  email: "juan.delacruz@example.test",
  mobile: "+639171234567",
  licence: "N01-23-456789",
};
const ME = {
  user_id: "u1",
  email: PII.email,
  role: "customer",
  branch: null,
  name: "Juan Dela Cruz",
  mobile: PII.mobile,
  address: null,
  mfa_enabled: false,
  licence: { id: PII.licence, status: "VERIFIED" },
};
const RESERVED = {
  reservation_id: "r1",
  status: "PENDING_PAYMENT",
  amount: 1000,
  vehicle_id: 7,
  start: "2027-01-10T08:00:00+08:00",
  end: "2027-01-12T08:00:00+08:00",
  invoice_id: null,
  pickup_branch: "QC",
  return_branch: "QC",
  lines: [],
  dropoff_fee_pending: false,
  hold_expires_at: "2027-01-10T08:15:00+08:00",
};
const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });

describe("browser storage audit", () => {
  let local: ReturnType<typeof vi.spyOn>;
  let sessionSet: ReturnType<typeof vi.spyOn>;
  let cookieSet: ReturnType<typeof vi.fn<(v: string) => void>>;
  const original = Object.getOwnPropertyDescriptor(
    Document.prototype,
    "cookie",
  );

  beforeEach(() => {
    window.sessionStorage.clear();
    // Storage.prototype.setItem covers both stores; split the calls by receiver.
    local = vi.spyOn(Storage.prototype, "setItem");
    sessionSet = local;
    cookieSet = vi.fn<(v: string) => void>();
    Object.defineProperty(Document.prototype, "cookie", {
      configurable: true,
      set: cookieSet,
      get: () => "yb_csrf=t",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/auth/login"))
          return json(200, {
            access_token: TOKEN,
            token_type: "Bearer",
            expires_in: 900,
          });
        if (url.endsWith("/auth/refresh"))
          return json(200, {
            access_token: REFRESHED,
            token_type: "Bearer",
            expires_in: 900,
          });
        if (url.endsWith("/auth/logout")) return json(204);
        if (url.endsWith("/me")) return json(200, ME);
        if (url.endsWith("/reservations")) return json(201, RESERVED);
        return json(404, { type: "about:blank", title: "x", status: 404 });
      }),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (original) Object.defineProperty(Document.prototype, "cookie", original);
    window.sessionStorage.clear();
  });

  it("stores only the idempotency slot, never a cookie, token or personal data", async () => {
    const stores: Storage[] = [];
    const calls: { store: Storage; key: string; value: string }[] = [];
    sessionSet.mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      stores.push(this);
      calls.push({ store: this, key, value });
    });

    const api = createApiClient({
      transport: httpTransport,
      getAccessToken: () => session.getAccessToken(),
      refreshAccessToken: () => session.refreshAccessToken(),
      onSessionExpired: () => session.onSessionExpired(),
    });
    const session = createSession(
      () => api,
      () => "t",
    );

    await session.signIn({ email: PII.email, password: "not-stored-anywhere" });
    expect(session.getAccessToken()).toBe(TOKEN);
    const trip = {
      vehicle_id: 7,
      start: RESERVED.start,
      end: RESERVED.end,
      pickup_branch: "QC",
      return_branch: "QC",
    } as unknown as Parameters<typeof reserveWithKey>[1];
    await reserveWithKey(api, trip);
    expect(await session.refreshAccessToken()).toBe(REFRESHED);
    await session.signOut();

    // 1. the browser never writes a cookie (yb_csrf is set by the server)
    expect(cookieSet).not.toHaveBeenCalled();
    // 2. nothing in localStorage
    expect(calls.filter((c) => c.store === window.localStorage)).toEqual([]);
    // 3. sessionStorage only holds the idempotency slot
    const sessionCalls = calls.filter((c) => c.store === window.sessionStorage);
    expect(sessionCalls.length).toBeGreaterThan(0);
    for (const c of sessionCalls) expect(c.key).toBe("yb.reserve.idempotency");
    // 4. its value is exactly { trip, key }: trip = 4 items, key = UUID
    for (const c of sessionCalls) {
      const v = JSON.parse(c.value) as { trip: string; key: string };
      expect(Object.keys(v).sort()).toEqual(["key", "trip"]);
      expect(v.key).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
      const t = JSON.parse(v.trip) as unknown[];
      expect(Array.isArray(t)).toBe(true);
      expect(t).toHaveLength(4);
    }
    // 5. no stored value (any store, any key) holds a token or personal data
    const everything = JSON.stringify([
      calls.map((c) => [c.key, c.value]),
      Object.entries(window.localStorage),
      Object.entries(window.sessionStorage),
    ]);
    for (const secret of [TOKEN, REFRESHED, PII.email, PII.mobile, PII.licence])
      expect(everything).not.toContain(secret);
    // 6. after logout: no token in memory, and the booking key slot is gone
    expect(session.getAccessToken()).toBeNull();
    expect(window.sessionStorage.getItem("yb.reserve.idempotency")).toBeNull();
    expect(stores.length).toBe(calls.length);
  });
});
