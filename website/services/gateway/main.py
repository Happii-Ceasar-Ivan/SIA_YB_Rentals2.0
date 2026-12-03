"""API gateway / BFF (port 8080). The only public entry point (D-04, D-15).

Security model:
  * Allowlist routing. Only the routes in ROUTES are forwarded, matched against the RAW
    request path with anchored regexes. Anything else, including /internal/*, encoded
    or dot-segment variants, service docs and ops endpoints, gets 404.
  * The upstream path is built from the route template, never copied from the client.
  * Only allowlisted request headers are forwarded (no Host, Cookie, hop-by-hop).
  * Body size limit, upstream timeouts, generic 502/504 (no upstream details leaked).
  * CORS for SITE_ORIGIN only ("*" is refused at startup).
  * Trace: accepts a valid W3C `traceparent` (else starts a new trace) and a safe
    `X-Request-ID` (else uses the trace id). Both are echoed on the response.
"""
import logging
import os
import re
import secrets
import time
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response

from shared.logging import reset_context, set_context, setup_logging

setup_logging("gateway")
access_log = logging.getLogger("access")

UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
# (method, raw path regex, upstream service, upstream path template)
ROUTES = [
    ("GET", re.compile(r"^/api/v1/vehicles/availability$"), "booking", "/v1/vehicles/availability"),
    ("POST", re.compile(r"^/api/v1/reservations$"), "booking", "/v1/reservations"),
    ("GET", re.compile(rf"^/api/v1/reservations/(?P<id>{UUID})$"), "booking", "/v1/reservations/{id}"),
    ("GET", re.compile(rf"^/api/v1/invoices/(?P<id>{UUID})$"), "billing", "/v1/invoices/{id}"),
    # Payment provider callback; protected by HMAC + gatewayRef in billing.
    ("POST", re.compile(r"^/api/v1/webhooks/payments$"), "billing", "/v1/webhooks/payments"),
]
FORWARD_HEADERS = {"content-type", "accept", "idempotency-key", "x-signature"}
RETURN_HEADERS = {"content-type", "idempotent-replay", "location"}
TRACEPARENT_RE = re.compile(r"^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$")
REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
MAX_BODY = int(os.environ.get("GATEWAY_MAX_BODY_BYTES", "65536"))
SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
}

SITE_ORIGIN = os.environ["SITE_ORIGIN"].rstrip("/")
if SITE_ORIGIN == "*" or not SITE_ORIGIN.startswith(("http://", "https://")):
    raise RuntimeError("SITE_ORIGIN must be one explicit http(s) origin, never '*'")

state: dict = {}


def problem(status: int, title: str, trace: dict | None = None) -> JSONResponse:
    resp = JSONResponse({"type": "about:blank", "title": title, "status": status},
                        status_code=status, media_type="application/problem+json")
    return _finish(resp, trace)


def _trace(request: Request) -> dict:
    m = TRACEPARENT_RE.match(request.headers.get("traceparent", "").strip().lower())
    if m and m.group(1) != "0" * 32 and m.group(2) != "0" * 16:
        trace_id, flags = m.group(1), m.group(3)
    else:
        trace_id, flags = secrets.token_hex(16), "01"
    span_id = secrets.token_hex(8)  # this hop's span; becomes the parent upstream
    rid = request.headers.get("x-request-id", "")
    return {"trace_id": trace_id, "traceparent": f"00-{trace_id}-{span_id}-{flags}",
            "request_id": rid if REQUEST_ID_RE.match(rid) else trace_id}


def _finish(resp: Response, trace: dict | None) -> Response:
    resp.headers.update(SECURITY_HEADERS)
    if trace:
        resp.headers["traceparent"] = trace["traceparent"]
        resp.headers["X-Request-ID"] = trace["request_id"]
    return resp


@asynccontextmanager
async def lifespan(app: FastAPI):
    state["upstreams"] = {"booking": os.environ["BOOKING_URL"], "billing": os.environ["BILLING_URL"]}
    state["http"] = httpx.AsyncClient(timeout=httpx.Timeout(10.0, connect=3.0), follow_redirects=False)
    yield
    await state["http"].aclose()


app = FastAPI(title="YB Gateway", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/health", include_in_schema=False)
async def health():
    return {"status": "ok"}


@app.api_route("/{full_path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"],
               include_in_schema=False)
async def proxy(request: Request, full_path: str):
    trace = _trace(request)
    tokens = set_context(trace["trace_id"], trace["request_id"])
    t0 = time.perf_counter()
    status = 500
    try:
        resp = await _proxy(request, trace)
        status = resp.status_code
        return resp
    finally:
        access_log.info("request", extra={
            "method": request.method, "path": request.scope.get("path"), "status": status,
            "duration_ms": round((time.perf_counter() - t0) * 1000, 2)})
        reset_context(tokens)


async def _proxy(request: Request, trace: dict):
    raw_path = request.scope.get("raw_path", b"").decode("latin-1")
    route = next(((svc, tmpl, m) for meth, rx, svc, tmpl in ROUTES
                  if meth == request.method and (m := rx.match(raw_path))), None)
    if route is None:
        return problem(404, "Not found", trace)
    svc, tmpl, match = route

    declared = request.headers.get("content-length")
    if declared and (not declared.isdigit() or int(declared) > MAX_BODY):
        return problem(413, "Request body too large", trace)
    body = b""
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_BODY:
            return problem(413, "Request body too large", trace)

    headers = {k: v for k, v in request.headers.items() if k.lower() in FORWARD_HEADERS}
    headers["traceparent"] = trace["traceparent"]
    headers["X-Request-ID"] = trace["request_id"]
    url = state["upstreams"][svc] + tmpl.format(**match.groupdict())
    try:
        up = await state["http"].request(request.method, url, content=body, headers=headers,
                                         params=request.query_params.multi_items())
    except httpx.TimeoutException:
        return problem(504, "Upstream timeout", trace)
    except httpx.HTTPError:
        return problem(502, "Upstream unavailable", trace)

    resp = Response(up.content, status_code=up.status_code,
                    headers={k: v for k, v in up.headers.items() if k.lower() in RETURN_HEADERS})
    return _finish(resp, trace)


# Added last = outermost, so preflights are answered before routing.
app.add_middleware(
    CORSMiddleware,
    allow_origins=[SITE_ORIGIN],
    allow_credentials=True,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "Idempotency-Key", "traceparent", "X-Request-ID"],
    expose_headers=["traceparent", "X-Request-ID", "Idempotent-Replay"],
    max_age=600,
)
