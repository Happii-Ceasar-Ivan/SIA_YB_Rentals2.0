import { beforeEach, describe, expect, it } from "vitest";
import { ApiNetworkError, createApiClient } from "../client";
import { reserveWithKey } from "../reservation-key";
import {
  createMockTransport,
  getMockState,
  mockLoseNextReservation,
  mockRequests,
  resetMockState,
} from "./index";

// The e2e hook for "the connection dropped while booking" (e2e/review.spec.ts).
const api = createApiClient({
  transport: createMockTransport(),
  getAccessToken: () => "mock.u-cust-1",
});
const trip = {
  vehicle_id: 1,
  start: "2027-01-15T09:00:00+08:00",
  end: "2027-01-18T09:00:00+08:00",
};
const mine = () =>
  [...getMockState().reservations.values()].filter(
    (r) => r.vehicle_id === 1 && r.start === trip.start,
  );

beforeEach(() => {
  resetMockState();
  window.sessionStorage.clear();
});

describe("mockLoseNextReservation", () => {
  it("'after': the booking is stored, the answer is lost, the same-key retry replays it", async () => {
    mockLoseNextReservation("after");
    await expect(reserveWithKey(api, trip)).rejects.toBeInstanceOf(
      ApiNetworkError,
    );
    expect(mine()).toHaveLength(1);
    const again = await reserveWithKey(api, trip);
    expect(again.reservation_id).toBe(mine()[0].id);
    expect(mine()).toHaveLength(1);
  });

  it("'before': nothing is stored; it only affects one call", async () => {
    mockLoseNextReservation("before");
    await expect(reserveWithKey(api, trip)).rejects.toBeInstanceOf(
      ApiNetworkError,
    );
    expect(mine()).toHaveLength(0);
    await reserveWithKey(api, trip);
    expect(mine()).toHaveLength(1);
  });
});

describe("mockRequests", () => {
  it("logs each call, with the Idempotency-Key of a lost one and of its retry", async () => {
    const seen = mockRequests().length;
    mockLoseNextReservation("after");
    await expect(reserveWithKey(api, trip)).rejects.toBeInstanceOf(
      ApiNetworkError,
    );
    await reserveWithKey(api, trip);
    const posts = mockRequests()
      .slice(seen)
      .filter((r) => r.path === "/reservations");
    expect(posts).toHaveLength(2);
    expect(posts[0].idempotencyKey).toBeTruthy();
    expect(posts[1].idempotencyKey).toBe(posts[0].idempotencyKey);
  });
});
