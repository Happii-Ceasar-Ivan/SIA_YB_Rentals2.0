export interface TransportRequest {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /** Path below /api/v1, for example "/reservations/abc". */
  path: string;
  query?: Record<string, string | undefined>;
  headers: Record<string, string>;
  body?: unknown;
}

export interface TransportResponse {
  status: number;
  /** Header names are lower-case. */
  headers: Record<string, string>;
  body: unknown;
}

export type Transport = (req: TransportRequest) => Promise<TransportResponse>;

export const API_BASE = "/api/v1";

/**
 * A call with no complete answer after this long is aborted. The client turns the abort
 * into ApiNetworkError, so callers can retry (POST /reservations resends the same
 * Idempotency-Key). Covers reading the body too.
 */
export const REQUEST_TIMEOUT_MS = 15_000;

/** The real transport: fetch against the site origin (A-01). */
export const httpTransport: Transport = async (req) => {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(req.query ?? {})) {
    if (v !== undefined) params.set(k, v);
  }
  const qs = params.toString();
  const headers = { ...req.headers };
  if (req.body !== undefined) headers["Content-Type"] = "application/json";

  // setTimeout + abort (not AbortSignal.timeout) so fake timers can drive it in tests.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let res: Response;
  let text: string;
  try {
    res = await fetch(`${API_BASE}${req.path}${qs ? `?${qs}` : ""}`, {
      method: req.method,
      headers,
      credentials: "same-origin",
      body: req.body === undefined ? undefined : JSON.stringify(req.body),
      signal: controller.signal,
    });
    text = await res.text();
  } finally {
    clearTimeout(timer);
  }

  let body: unknown = undefined;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { status: res.status, headers: Object.fromEntries(res.headers), body };
};
