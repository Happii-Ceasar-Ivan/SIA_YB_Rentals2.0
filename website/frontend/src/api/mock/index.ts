import type {
  Transport,
  TransportRequest,
  TransportResponse,
} from "../transport";
import type { ReservationCreated, ReserveRequest } from "../types";
import { Fail, handlers, type MockContext } from "./handlers";
import {
  applyConfirmations,
  expireHolds,
  getState,
  saveMockState,
} from "./state";

export {
  resetMockState,
  enableMockPersistence,
  getState as getMockState,
  mockPayInvoice,
  mockExpireAccessTokens,
  mockEndRefreshSession,
  mockSignInAs,
  mockExpireHold,
  mockSetConfirmDelay,
  mockConfirmNow,
  mockCompleteRefunds,
  SEED,
} from "./state";
export { MOCK_PASSWORD, MOCK_TOTP, MOCK_RESET_TOKEN } from "./fixtures";

interface Route {
  method: string;
  segments: string[];
  params: number;
  handler: (typeof handlers)[string];
}

const routes: Route[] = Object.entries(handlers)
  .map(([key, handler]) => {
    const [method, path] = key.split(" ");
    const segments = path.split("/").filter(Boolean);
    return {
      method,
      segments,
      params: segments.filter((s) => s.startsWith("{")).length,
      handler,
    };
  })
  // Literal paths first, so /vehicles/availability wins over /vehicles/{id}.
  .sort((a, b) => a.params - b.params);

function match(
  method: string,
  path: string,
): { route: Route; params: Record<string, string> } | null {
  const parts = path.split("/").filter(Boolean);
  for (const route of routes) {
    if (route.method !== method || route.segments.length !== parts.length)
      continue;
    const params: Record<string, string> = {};
    const hit = route.segments.every((seg, i) => {
      if (seg.startsWith("{")) {
        params[seg.slice(1, -1)] = decodeURIComponent(parts[i]);
        return true;
      }
      return seg === parts[i];
    });
    if (hit) return { route, params };
  }
  return null;
}

const problemResponse = (
  status: number,
  title: string,
  detail = "",
  extra: Record<string, unknown> = {},
): TransportResponse => ({
  status,
  headers: { "content-type": "application/problem+json" },
  body: { type: "about:blank", title, status, detail, ...extra },
});

export interface MockTransportOptions {
  /** Fixed delay, or [min, max] in ms. Default 0 (tests). */
  latencyMs?: number | [number, number];
}

// Test hook state (not in MockState, so it is never persisted): the next POST /reservations
// gets no answer. "before": the request never reaches the server. "after": the server
// stores the booking, then the answer is lost (the case the Idempotency-Key exists for).
let loseNextReservation: "before" | "after" | null = null;

/** One call the page made to the mock backend (test hook, for e2e assertions). */
export interface MockRequestEntry {
  method: string;
  path: string;
  idempotencyKey?: string;
}
const requestLog: MockRequestEntry[] = [];

/** Test hook: every call since this page load, including ones that lost their answer. */
export const mockRequests = (): MockRequestEntry[] =>
  structuredClone(requestLog);

/** Test hook: the next POST /reservations fails like a lost connection (ApiNetworkError). */
export function mockLoseNextReservation(when: "before" | "after" = "after") {
  loseNextReservation = when;
}

/** In-process stand-in for the backend. Same Transport type as httpTransport. */
export function createMockTransport({
  latencyMs = 0,
}: MockTransportOptions = {}): Transport {
  const handle: Transport = async (req: TransportRequest) => {
    const delay = Array.isArray(latencyMs)
      ? latencyMs[0] + Math.random() * (latencyMs[1] - latencyMs[0])
      : latencyMs;
    if (delay > 0) await new Promise((r) => setTimeout(r, delay));

    const headers = Object.fromEntries(
      Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), v]),
    );
    const found = match(req.method, req.path);
    if (!found) {
      return problemResponse(
        404,
        "Not found",
        `${req.method} ${req.path} is not a mocked endpoint`,
      );
    }

    const state = getState();
    applyConfirmations(state);
    expireHolds(state);
    const auth = headers.authorization;
    let user = null;
    let setupUser = null;
    if (auth) {
      // `mock.<userId>` (hand-made in tests, never expires) or `mock.<userId>.<generation>` (issued).
      const m = /^Bearer mock\.([^.]+)(?:\.(\d+))?$/.exec(auth);
      if (m?.[2] && Number(m[2]) < state.accessGen)
        return problemResponse(401, "Session expired", "Sign in again.");
      user = (m && state.users.find((u) => u.user_id === m[1])) || null;
      // A setup token only works for the two MFA calls; everywhere else `user` stays null.
      const setup = /^Bearer mock-setup\.(.+)$/.exec(auth);
      setupUser =
        (setup && state.users.find((u) => u.user_id === setup[1])) || null;
      if (!user && !setupUser)
        return problemResponse(
          401,
          "Sign in required",
          "Your session is not valid.",
        );
    }

    const ctx: MockContext = {
      req,
      headers,
      params: found.params,
      query: req.query ?? {},
      body: req.body === undefined ? undefined : structuredClone(req.body),
      state,
      user,
      setupUser,
    };
    try {
      const res = found.route.handler(ctx);
      saveMockState();
      return {
        status: res.status,
        headers: {
          ...(res.body === undefined
            ? {}
            : { "content-type": "application/json" }),
          ...res.headers,
        },
        body: res.body === undefined ? undefined : structuredClone(res.body),
      };
    } catch (err) {
      saveMockState(); // a failed call can still change state (expired holds, CSRF reset)
      if (err instanceof Fail)
        return problemResponse(err.status, err.title, err.detail, err.extra);
      throw err;
    }
  };
  return async (req: TransportRequest) => {
    const key = Object.entries(req.headers).find(
      ([k]) => k.toLowerCase() === "idempotency-key",
    )?.[1];
    requestLog.push({
      method: req.method,
      path: req.path,
      ...(key ? { idempotencyKey: key } : {}),
    });
    const lose =
      req.method === "POST" && req.path === "/reservations"
        ? loseNextReservation
        : null;
    if (lose) loseNextReservation = null;
    if (lose === "before") throw new Error("mock: connection lost");
    const res = await handle(req);
    if (lose === "after") throw new Error("mock: the answer was lost");
    return res;
  };
}

/**
 * Test hook: `userId` books a hold (PENDING_PAYMENT) through the mock's own
 * POST /reservations, as the booking pages would. Returns the 201 body.
 */
export async function mockCreateHold(
  userId: string,
  body: ReserveRequest,
): Promise<ReservationCreated> {
  const res = await createMockTransport()({
    method: "POST",
    path: "/reservations",
    headers: {
      Authorization: `Bearer mock.${userId}`,
      "Idempotency-Key": crypto.randomUUID(),
    },
    body,
  });
  if (res.status !== 201)
    throw new Error(
      `mockCreateHold: ${res.status} ${JSON.stringify(res.body)}`,
    );
  return res.body as ReservationCreated;
}
