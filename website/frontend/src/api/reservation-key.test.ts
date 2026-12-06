import { beforeEach, describe, expect, it } from "vitest";
import { ApiNetworkError, ApiProblem, createApiClient } from "./client";
import { createMockTransport, resetMockState } from "./mock";
import {
  clearReservationKey,
  reservationKeyFor,
  reserveWithKey,
} from "./reservation-key";
import type { Transport, TransportRequest } from "./transport";

const trip = {
  vehicle_id: 1,
  start: "2026-12-20T10:00:00+08:00",
  end: "2026-12-22T10:00:00+08:00",
  return_branch: "QC" as const,
};

/** Customer client on the mock. `lose` drops the next response after the server handled it. */
function customer(id = "u-cust-1", answer?: Transport) {
  const seen: TransportRequest[] = [];
  const mock = answer ?? createMockTransport();
  let lose = 0;
  const transport: Transport = async (req) => {
    seen.push(req);
    const res = await mock(req);
    if (lose > 0) {
      lose--;
      throw new TypeError("connection lost");
    }
    return res;
  };
  const api = createApiClient({
    transport,
    getAccessToken: () => `mock.${id}`,
  });
  const keys = () => seen.map((r) => r.headers["Idempotency-Key"]);
  return { api, seen, keys, loseNext: () => (lose = 1) };
}

beforeEach(() => {
  resetMockState();
  sessionStorage.clear();
  clearReservationKey();
});

describe("reservationKeyFor", () => {
  it("keeps one key per trip in sessionStorage and makes a new one when the trip changes", () => {
    const k1 = reservationKeyFor(trip);
    expect(reservationKeyFor({ ...trip })).toBe(k1);
    expect(JSON.stringify(sessionStorage)).toContain(k1); // survives a page refresh
    const k2 = reservationKeyFor({ ...trip, return_branch: "MKT" });
    expect(k2).not.toBe(k1);
    expect(
      reservationKeyFor({ ...trip, end: "2026-12-23T10:00:00+08:00" }),
    ).not.toBe(k2);
  });

  it("treats a missing return_branch the same every time", () => {
    const noReturn = { vehicle_id: 1, start: trip.start, end: trip.end };
    expect(reservationKeyFor(noReturn)).toBe(
      reservationKeyFor({ ...noReturn }),
    );
  });
});

describe("reserveWithKey", () => {
  it("clears the key after success, so the next booking gets a new key", async () => {
    const { api, keys } = customer();
    await reserveWithKey(api, trip);
    await reserveWithKey(api, { ...trip, vehicle_id: 2 });
    expect(keys()[0]).not.toBe(keys()[1]);
    expect(sessionStorage.length).toBe(0);
  });

  it("reuses the key after a lost response: the server replays, no double booking", async () => {
    const { api, seen, keys, loseNext } = customer();
    loseNext();
    await expect(reserveWithKey(api, trip)).rejects.toBeInstanceOf(
      ApiNetworkError,
    );
    const created = await reserveWithKey(api, trip); // user taps "Try again"
    expect(keys()).toEqual([keys()[0], keys()[0]]);
    expect(seen).toHaveLength(2);
    const mine = await api.myReservations();
    const booked = mine.items.filter(
      (r) =>
        r.vehicle_id === trip.vehicle_id && r.id === created.reservation_id,
    );
    expect(booked).toHaveLength(1);
    expect(
      mine.items.filter(
        (r) => r.vehicle_id === trip.vehicle_id && r.start_at === created.start,
      ),
    ).toHaveLength(1);
  });

  it("drops the key after 409, so a later try is not a replay of the conflict", async () => {
    await reserveWithKey(customer("u-cust-2").api, trip); // someone else holds the car
    const { api, keys } = customer();
    const err = await reserveWithKey(api, trip).catch((e: unknown) => e);
    expect((err as ApiProblem).status).toBe(409);
    expect(sessionStorage.length).toBe(0);
    await reserveWithKey(api, trip).catch(() => undefined);
    expect(keys()[1]).not.toBe(keys()[0]);
  });

  it("drops the key after 422 and keeps it after 5xx", async () => {
    const answer =
      (status: number): Transport =>
      async () => ({
        status,
        headers: {},
        body: { type: "about:blank", title: "x", status },
      });
    const bad = customer("u-cust-1", answer(422));
    await expect(reserveWithKey(bad.api, trip)).rejects.toBeInstanceOf(
      ApiProblem,
    );
    expect(sessionStorage.length).toBe(0);

    const down = customer("u-cust-1", answer(502));
    await reserveWithKey(down.api, trip).catch(() => undefined);
    await reserveWithKey(down.api, trip).catch(() => undefined);
    expect(down.keys()[1]).toBe(down.keys()[0]);

    sessionStorage.clear();
    clearReservationKey();
    const gatewayTimeout = customer("u-cust-1", answer(504));
    await reserveWithKey(gatewayTimeout.api, trip).catch(() => undefined);
    await reserveWithKey(gatewayTimeout.api, trip).catch(() => undefined);
    expect(gatewayTimeout.keys()[1]).toBe(gatewayTimeout.keys()[0]);
  });

  it("keeps the key after a client timeout (fetch aborted with TimeoutError)", async () => {
    sessionStorage.clear();
    const timedOut = customer("u-cust-1", async () => {
      throw new DOMException("timed out", "TimeoutError");
    });
    await expect(reserveWithKey(timedOut.api, trip)).rejects.toBeInstanceOf(
      ApiNetworkError,
    );
    expect(reservationKeyFor(trip)).toBe(timedOut.keys()[0]);
  });
});
