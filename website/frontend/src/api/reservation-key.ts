import {
  ApiNetworkError,
  ApiProblem,
  SessionExpiredError,
  newIdempotencyKey,
  type ApiClient,
} from "./client";
import type { ReservationCreated, ReserveRequest } from "./types";

// Idempotency-Key for POST /reservations (F2, high risk).
// One key per booking attempt, kept in sessionStorage under one slot together with the
// trip it belongs to, so a page refresh or a retry after a lost connection sends the SAME
// key and the server replays its first answer instead of booking twice.
// Changing the trip (vehicle, start, end, return branch) makes a new key: the server
// answers 422 to an old key with a different body.

const SLOT = "yb.reserve.idempotency";

interface Stored {
  trip: string;
  key: string;
}

const tripOf = (b: ReserveRequest) =>
  JSON.stringify([b.vehicle_id, b.start, b.end, b.return_branch ?? null]);

let memory: Stored | null = null; // used when sessionStorage is not available

function load(): Stored | null {
  try {
    const raw = window.sessionStorage.getItem(SLOT);
    return raw ? (JSON.parse(raw) as Stored) : null;
  } catch {
    return memory;
  }
}

function save(v: Stored | null) {
  memory = v;
  try {
    if (v) window.sessionStorage.setItem(SLOT, JSON.stringify(v));
    else window.sessionStorage.removeItem(SLOT);
  } catch {
    // private mode or server: the in-memory copy is enough for this page
  }
}

/** The key for this trip: the stored one if the trip is unchanged, else a new one (stored). */
export function reservationKeyFor(body: ReserveRequest): string {
  const trip = tripOf(body);
  const hit = load();
  if (hit?.trip === trip) return hit.key;
  const key = newIdempotencyKey();
  save({ trip, key });
  return key;
}

export function clearReservationKey(): void {
  save(null);
}

/**
 * POST /reservations with the trip's key. When to keep the key for the next try:
 * - success: cleared (the attempt is over; a new booking gets a new key).
 * - network error, timeout, 5xx, 429, session expired: KEPT. The server may or may not
 *   have stored the booking; resending the same key and body is safe (it replays).
 * - 409 (vehicle taken or not bookable), 422 (invalid body, or key used with another body)
 *   and other 4xx: CLEARED. That attempt is over; the next try is a new booking attempt.
 *   (The booking service stores only the 201 per key, so a kept key would not replay a 409,
 *   but a kept key after 422 "key reused" would fail forever.)
 */
export async function reserveWithKey(
  client: Pick<ApiClient, "reserve">,
  body: ReserveRequest,
): Promise<ReservationCreated> {
  const key = reservationKeyFor(body);
  try {
    const created = await client.reserve(body, key);
    clearReservationKey();
    return created;
  } catch (err) {
    const keep =
      err instanceof ApiNetworkError ||
      err instanceof SessionExpiredError ||
      (err instanceof ApiProblem && (err.status >= 500 || err.status === 429));
    if (!keep && err instanceof ApiProblem) clearReservationKey();
    throw err;
  }
}
