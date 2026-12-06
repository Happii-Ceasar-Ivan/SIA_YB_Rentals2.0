import { ApiProblem, type ApiClient } from "../client";
import { clearReservationKey } from "../reservation-key";
import type { LoginRequest, Me, SignupRequest, TokenResponse } from "../types";
import { readCookie } from "./csrf";

// Session core (F2, high risk). The access token lives only in this closure:
// never in localStorage, sessionStorage, a readable cookie or a URL, and never logged.
// The refresh token is the server's httpOnly `yb_refresh` cookie; `yb_csrf` is copied
// into X-CSRF-Token by the client for refresh and logout.

export type SessionStatus = "unknown" | "anonymous" | "authenticated";
export interface SessionSnapshot {
  status: SessionStatus;
  user: Me | null;
}

export type SignInResult =
  | { kind: "signedIn"; user: Me }
  /** Staff without an authenticator yet: no session; use the setup token on the MFA calls. */
  | { kind: "mfaSetupRequired"; setupToken: string; expiresIn: number };

type SessionClient = Pick<
  ApiClient,
  "login" | "signup" | "refresh" | "logout" | "me" | "confirmMfa"
>;

const SERVER_SNAPSHOT: SessionSnapshot = { status: "unknown", user: null };

export function createSession(
  client: () => SessionClient,
  readCsrf: () => string | null = () => readCookie("yb_csrf"),
) {
  let token: string | null = null;
  let snapshot: SessionSnapshot = SERVER_SNAPSHOT;
  let refreshing: Promise<string | null> | null = null;
  let booting: Promise<void> | null = null;
  const listeners = new Set<() => void>();

  const publish = (next: SessionSnapshot) => {
    snapshot = next;
    listeners.forEach((l) => l());
  };
  const end = () => {
    token = null;
    publish({ status: "anonymous", user: null });
  };

  async function start(t: TokenResponse): Promise<Me> {
    token = t.access_token;
    try {
      const user = await client().me();
      publish({ status: "authenticated", user });
      return user;
    } catch (err) {
      end();
      throw err;
    }
  }

  /**
   * Single-flight: concurrent callers share one POST /auth/refresh (the server rotates the
   * refresh cookie, and replaying a used one ends the whole session). Resolves the new
   * token, or null when the server says the session is over (401, or 403 CSRF).
   * Network and 5xx errors are thrown and leave the session as it was.
   */
  function refreshAccessToken(): Promise<string | null> {
    refreshing ??= (async () => {
      try {
        const t = await client().refresh();
        token = t.access_token;
        return token;
      } catch (err) {
        if (
          err instanceof ApiProblem &&
          (err.status === 401 || err.status === 403)
        ) {
          end();
          return null;
        }
        throw err;
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  /**
   * Throws ApiProblem on failure: 401 with `problem.mfa_required` means "ask for the
   * 6-digit code and call again with `totp`"; 429 carries `retryAfterSeconds`.
   */
  async function signIn(body: LoginRequest): Promise<SignInResult> {
    const res = await client().login(body);
    if ("setup_token" in res)
      return {
        kind: "mfaSetupRequired",
        setupToken: res.setup_token,
        expiresIn: res.expires_in,
      };
    return { kind: "signedIn", user: await start(res) };
  }

  return {
    /** For the API client only. Always null on the server (module memory is shared there). */
    getAccessToken: (): string | null =>
      typeof window === "undefined" ? null : token,
    refreshAccessToken,
    /** For the API client: the retried call still got 401. */
    onSessionExpired: end,

    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    getServerSnapshot: () => SERVER_SNAPSHOT,

    /**
     * Once per page load: one refresh to restore the session from the cookie. Skipped
     * (anonymous) when there is no yb_csrf cookie, since the refresh would only get 403.
     */
    bootstrap(): Promise<void> {
      booting ??= (async () => {
        if (!readCsrf()) return end();
        try {
          if (!(await refreshAccessToken())) return; // already anonymous
          publish({ status: "authenticated", user: await client().me() });
        } catch {
          end(); // offline or server error: continue as a guest
        }
      })();
      return booting;
    },

    signIn,

    /** POST /auth/signup does not sign in, so this signs in right after with the same credentials. */
    async signUp(body: SignupRequest): Promise<SignInResult> {
      await client().signup(body);
      return signIn({ email: body.email, password: body.password });
    },

    /** Staff MFA enrolment: confirm the first code with the setup token, then the session starts. */
    async completeMfaSetup(totp: string, setupToken: string): Promise<Me> {
      return start(await client().confirmMfa({ totp }, setupToken));
    },

    /** POST /auth/logout, then forget the token. Memory is cleared even if logout fails (the error is rethrown). */
    async signOut(): Promise<void> {
      try {
        await client().logout();
      } finally {
        end();
        clearReservationKey(); // the next person on this tab never reuses this booking key
      }
    },
  };
}

export type Session = ReturnType<typeof createSession>;
