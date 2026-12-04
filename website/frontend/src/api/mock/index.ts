import type {
  Transport,
  TransportRequest,
  TransportResponse,
} from "../transport";
import { Fail, handlers, type MockContext } from "./handlers";
import { getState } from "./state";

export { resetMockState, mockPayInvoice, SEED } from "./state";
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

/** In-process stand-in for the backend. Same Transport type as httpTransport. */
export function createMockTransport({
  latencyMs = 0,
}: MockTransportOptions = {}): Transport {
  return async (req: TransportRequest) => {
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
    const auth = headers.authorization;
    let user = null;
    let setupUser = null;
    if (auth) {
      const m = /^Bearer mock\.(.+)$/.exec(auth);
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
      if (err instanceof Fail)
        return problemResponse(err.status, err.title, err.detail, err.extra);
      throw err;
    }
  };
}
