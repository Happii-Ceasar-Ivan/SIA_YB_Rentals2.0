import { useMocks } from "@/config";
import { createApiClient } from "./client";
import { createSession } from "./session/session";
import { httpTransport, type Transport } from "./transport";

// The mock is loaded with a dynamic import so it is not in the bundle when mocks are off.
let mockModule: Promise<typeof import("./mock")> | undefined;

/**
 * Mock builds only: the in-process backend. In the browser its state is kept in
 * sessionStorage across page loads (like a real server), and `window.__ybMock` gets the
 * e2e hooks. Also used by the in-app TEST gateway page (/mock-gateway/[token]).
 */
export function loadMock(): Promise<typeof import("./mock")> {
  // Inline env test (same rule as mocksOn) so the bundler can drop the dynamic import below
  // from production builds that have mocks off.
  if (
    process.env.NODE_ENV === "production" &&
    process.env.NEXT_PUBLIC_USE_MOCKS !== "true"
  )
    return Promise.reject(new Error("Mocks are off"));
  if (!useMocks) return Promise.reject(new Error("Mocks are off"));
  mockModule ??= import("./mock").then((mock) => {
    if (typeof window !== "undefined") {
      if (process.env.NODE_ENV !== "test") mock.enableMockPersistence();
      Object.assign(window, {
        __ybMock: {
          expireAccessTokens: mock.mockExpireAccessTokens,
          endRefreshSession: mock.mockEndRefreshSession,
          signInAs: mock.mockSignInAs,
          createHold: mock.mockCreateHold,
          expireHold: mock.mockExpireHold,
          setConfirmDelay: mock.mockSetConfirmDelay,
          confirmNow: mock.mockConfirmNow,
          payInvoice: mock.mockPayInvoice,
          completeRefunds: mock.mockCompleteRefunds,
          loseNextReservation: mock.mockLoseNextReservation,
          requests: mock.mockRequests,
        },
      });
    }
    return mock;
  });
  return mockModule;
}

let mockImpl: Transport | undefined;
const mockTransport: Transport = async (req) => {
  if (!mockImpl) {
    const mock = await loadMock();
    mockImpl ??= mock.createMockTransport({
      latencyMs: process.env.NODE_ENV === "development" ? [150, 400] : 0,
    });
  }
  return mockImpl(req);
};

/** The one session for the page (F2). Screens use `useSession` from "@/api/session/useSession". */
export const session = createSession(() => api);

export const api = createApiClient({
  transport: useMocks ? mockTransport : httpTransport,
  getAccessToken: session.getAccessToken,
  refreshAccessToken: session.refreshAccessToken,
  onSessionExpired: session.onSessionExpired,
});

export * from "./client";
export {
  reserveWithKey,
  reservationKeyFor,
  clearReservationKey,
} from "./reservation-key";
export type {
  Session,
  SessionSnapshot,
  SessionStatus,
  SignInResult,
} from "./session/session";
export type * from "./types";
