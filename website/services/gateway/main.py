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
  * Auth (B1-2, deny by default): every route declares who may call it. Protected
    routes need `Authorization: Bearer <access JWT>`, verified here with the Ed25519
    PUBLIC key only (EdDSA, aud yb-api, iss yb-customer, exp required). Missing/bad
    token -> 401, wrong role -> 403. The gateway then sets X-User-Id, X-User-Role,
    X-User-Branch and X-Client-IP itself; client-sent copies are never forwarded
    because only allowlisted headers pass. Services re-check roles (shared.authz).
  * Cookies are forwarded only to the auth routes that need them (yb_refresh, yb_csrf
    and X-CSRF-Token), and Set-Cookie is returned only from the auth routes.
"""
import base64
import logging
import os
import re
import secrets
import time
from contextlib import asynccontextmanager

import httpx
import jwt
import redis.asyncio as aioredis
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from gateway import ratelimit
from gateway.headers import security_headers
from shared import token_version
from shared.authz import ROLES
from shared.internal_key import HEADER as INTERNAL_KEY_HEADER, key_from_env
from shared.logging import reset_context, set_context, setup_logging

setup_logging("gateway")
access_log = logging.getLogger("access")
log = logging.getLogger("gateway")

UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
PUBLIC = None                                   # no token needed
ANY = frozenset(ROLES)                          # any signed-in user
OWNER_OR_STAFF = frozenset({"customer", "branch_staff", "fleet_admin", "owner_admin"})
CUSTOMER = frozenset({"customer"})
DESK = frozenset({"branch_staff"})
DESK_OR_OWNER = frozenset({"branch_staff", "owner_admin"})
CUSTOMER_OR_DESK = frozenset({"customer", "branch_staff"})
FLEET_ADMIN = frozenset({"fleet_admin"})
OWNER_ADMIN = frozenset({"owner_admin"})
IT_ADMIN = frozenset({"it_admin"})
AUDIT_READERS = frozenset({"it_admin", "owner_admin"})     # B6-5 audit viewer
OWNER_OR_FLEET = frozenset({"owner_admin", "fleet_admin"})
VEHICLE_READERS = frozenset({"branch_staff", "fleet_admin", "owner_admin"})
DESK_LOOKUP = frozenset({"branch_staff", "fleet_admin", "owner_admin"})   # B7-4 booking lookup at the desk
VEHICLE_ID = r"[0-9]{1,9}"
BRANCH_ID = r"QC|MKT|NAIA"
# Per-route options: "cookies" forwards yb_refresh/yb_csrf + X-CSRF-Token;
# "set_cookies" returns Set-Cookie; "bearer" forwards Authorization (MFA setup token).
# (method, raw path regex, upstream service, upstream path template, allowed roles, options)
ROUTES = [
    ("GET", re.compile(r"^/api/v1/vehicles/availability$"), "booking", "/v1/vehicles/availability", PUBLIC, ()),
    ("POST", re.compile(r"^/api/v1/reservations$"), "booking", "/v1/reservations", CUSTOMER, ()),
    # B2: fleet service (D-25) and the booking lifecycle
    ("GET", re.compile(r"^/api/v1/rates$"), "fleet", "/v1/rates", PUBLIC, ()),
    ("PUT", re.compile(r"^/api/v1/rates$"), "fleet", "/v1/rates", OWNER_ADMIN, ()),   # B7-2
    ("PUT", re.compile(r"^/api/v1/rates/dropoff-fees$"), "fleet", "/v1/rates/dropoff-fees", OWNER_ADMIN, ()),   # B7X-1
    ("GET", re.compile(r"^/api/v1/branches$"), "fleet", "/v1/branches", PUBLIC, ()),
    ("POST", re.compile(r"^/api/v1/quotes$"), "booking", "/v1/quotes", PUBLIC, ()),
    ("GET", re.compile(r"^/api/v1/reservations$"), "booking", "/v1/reservations", CUSTOMER, ()),
    ("POST", re.compile(rf"^/api/v1/reservations/(?P<id>{UUID})/cancel$"), "booking", "/v1/reservations/{id}/cancel",
     CUSTOMER_OR_DESK, ()),
    ("POST", re.compile(rf"^/api/v1/reservations/(?P<id>{UUID})/extend$"), "booking", "/v1/reservations/{id}/extend",
     CUSTOMER_OR_DESK, ()),
    ("GET", re.compile(r"^/api/v1/vehicles$"), "fleet", "/v1/vehicles", VEHICLE_READERS, ()),
    ("POST", re.compile(r"^/api/v1/vehicles$"), "fleet", "/v1/vehicles", FLEET_ADMIN, ()),
    ("PATCH", re.compile(rf"^/api/v1/vehicles/(?P<id>{VEHICLE_ID})$"), "fleet", "/v1/vehicles/{id}",
     FLEET_ADMIN, ()),
    ("GET", re.compile(rf"^/api/v1/reservations/(?P<id>{UUID})$"), "booking", "/v1/reservations/{id}",
     OWNER_OR_STAFF, ()),
    ("GET", re.compile(rf"^/api/v1/invoices/(?P<id>{UUID})$"), "billing", "/v1/invoices/{id}", OWNER_OR_STAFF, ()),
    # B3: checkout (customer's own invoice) and fee waivers (owner_admin, FR-PAY-005)
    ("POST", re.compile(rf"^/api/v1/invoices/(?P<id>{UUID})/checkout$"), "billing", "/v1/invoices/{id}/checkout",
     CUSTOMER, ()),
    ("POST", re.compile(rf"^/api/v1/invoices/(?P<id>{UUID})/waivers$"), "billing", "/v1/invoices/{id}/waivers",
     OWNER_ADMIN, ()),
    # Payment provider callback; protected by HMAC(X-Timestamp + body), the replay window and gatewayRef in billing.
    ("POST", re.compile(r"^/api/v1/webhooks/payments$"), "billing", "/v1/webhooks/payments", PUBLIC, ()),
    # B4: fleet maintenance (PMS), rentals (release/return/photos) and the desk dashboard
    ("GET", re.compile(rf"^/api/v1/vehicles/(?P<id>{VEHICLE_ID})/maintenance$"), "fleet",
     "/v1/vehicles/{id}/maintenance", VEHICLE_READERS, ()),
    ("POST", re.compile(rf"^/api/v1/vehicles/(?P<id>{VEHICLE_ID})/maintenance$"), "fleet",
     "/v1/vehicles/{id}/maintenance", FLEET_ADMIN, ()),
    ("GET", re.compile(r"^/api/v1/rentals$"), "rental", "/v1/rentals", DESK_OR_OWNER, ()),
    ("GET", re.compile(r"^/api/v1/damage-reports$"), "rental", "/v1/damage-reports", FLEET_ADMIN, ()),   # B7-3
    ("GET", re.compile(rf"^/api/v1/rentals/(?P<id>{UUID})$"), "rental", "/v1/rentals/{id}", DESK_OR_OWNER, ()),
    ("POST", re.compile(rf"^/api/v1/rentals/(?P<id>{UUID})/photos/presigned-url$"), "rental",
     "/v1/rentals/{id}/photos/presigned-url", DESK_OR_OWNER, ()),
    ("POST", re.compile(rf"^/api/v1/rentals/(?P<id>{UUID})/release$"), "rental", "/v1/rentals/{id}/release",
     DESK_OR_OWNER, ()),
    ("POST", re.compile(rf"^/api/v1/rentals/(?P<id>{UUID})/return$"), "rental", "/v1/rentals/{id}/return",
     DESK_OR_OWNER, ()),
    ("GET", re.compile(rf"^/api/v1/branches/(?P<id>{BRANCH_ID})/today$"), "rental", "/v1/branches/{id}/today",
     DESK_OR_OWNER, ()),
    ("GET", re.compile(rf"^/api/v1/branches/(?P<id>{BRANCH_ID})/bookings$"), "booking", "/v1/branches/{id}/bookings",
     DESK_LOOKUP, ()),
    # B5: dead-letter queues (it_admin only) and reports (owner_admin; fleet status also fleet_admin)
    ("GET", re.compile(r"^/api/v1/admin/dlq$"), "notification", "/v1/admin/dlq", IT_ADMIN, ()),
    ("GET", re.compile(r"^/api/v1/admin/dlq/(?P<queue>[a-z.]{1,40})/messages$"), "notification",
     "/v1/admin/dlq/{queue}/messages", IT_ADMIN, ()),
    ("POST", re.compile(r"^/api/v1/admin/dlq/(?P<queue>[a-z.]{1,40})/replay$"), "notification",
     "/v1/admin/dlq/{queue}/replay", IT_ADMIN, ()),
    ("GET", re.compile(r"^/api/v1/admin/audit$"), "notification", "/v1/admin/audit", AUDIT_READERS, ()),
    # B6-6: staff user management (it_admin only; the customer service checks the role again)
    ("GET", re.compile(r"^/api/v1/admin/users$"), "customer", "/v1/admin/users", IT_ADMIN, ()),
    ("POST", re.compile(r"^/api/v1/admin/users$"), "customer", "/v1/admin/users", IT_ADMIN, ()),
    ("PATCH", re.compile(rf"^/api/v1/admin/users/(?P<id>{UUID})$"), "customer", "/v1/admin/users/{id}", IT_ADMIN, ()),
    ("POST", re.compile(rf"^/api/v1/admin/users/(?P<id>{UUID})/reset-password$"), "customer",
     "/v1/admin/users/{id}/reset-password", IT_ADMIN, ()),
    ("POST", re.compile(rf"^/api/v1/admin/users/(?P<id>{UUID})/reset-totp$"), "customer",
     "/v1/admin/users/{id}/reset-totp", IT_ADMIN, ()),
    ("GET", re.compile(r"^/api/v1/reports/dashboard$"), "reporting", "/v1/reports/dashboard", OWNER_ADMIN, ()),
    ("GET", re.compile(r"^/api/v1/reports/fleet-status$"), "reporting", "/v1/reports/fleet-status", OWNER_OR_FLEET, ()),
    ("GET", re.compile(r"^/api/v1/reports/export\.csv$"), "reporting", "/v1/reports/export.csv", OWNER_ADMIN, ()),
    # B1: customer service
    ("POST", re.compile(r"^/api/v1/auth/signup$"), "customer", "/v1/auth/signup", PUBLIC, ()),
    ("POST", re.compile(r"^/api/v1/auth/login$"), "customer", "/v1/auth/login", PUBLIC, ("set_cookies",)),
    ("POST", re.compile(r"^/api/v1/auth/refresh$"), "customer", "/v1/auth/refresh", PUBLIC,
     ("cookies", "set_cookies")),
    ("POST", re.compile(r"^/api/v1/auth/logout$"), "customer", "/v1/auth/logout", PUBLIC,
     ("cookies", "set_cookies")),
    ("POST", re.compile(r"^/api/v1/auth/password-reset/request$"), "customer", "/v1/auth/password-reset/request",
     PUBLIC, ()),
    ("POST", re.compile(r"^/api/v1/auth/password-reset/confirm$"), "customer", "/v1/auth/password-reset/confirm",
     PUBLIC, ()),
    ("POST", re.compile(r"^/api/v1/auth/mfa/enroll$"), "customer", "/v1/auth/mfa/enroll", PUBLIC, ("bearer",)),
    ("POST", re.compile(r"^/api/v1/auth/mfa/confirm$"), "customer", "/v1/auth/mfa/confirm", PUBLIC,
     ("bearer", "set_cookies")),
    ("GET", re.compile(r"^/api/v1/me$"), "customer", "/v1/me", ANY, ()),
    ("POST", re.compile(r"^/api/v1/me/data-export$"), "customer", "/v1/me/data-export", CUSTOMER, ()),   # B7-6a
    ("POST", re.compile(r"^/api/v1/me/deletion-request$"), "customer", "/v1/me/deletion-request", CUSTOMER,
     ("set_cookies",)),          # B7-6b: bearer auth only; the response clears the session cookies
    ("POST", re.compile(r"^/api/v1/uploads/presigned-url$"), "customer", "/v1/uploads/presigned-url", CUSTOMER, ()),
    ("POST", re.compile(r"^/api/v1/licences$"), "customer", "/v1/licences", CUSTOMER, ()),
    ("GET", re.compile(r"^/api/v1/licences$"), "customer", "/v1/licences", VEHICLE_READERS, ()),   # B6-9 queue
    ("GET", re.compile(rf"^/api/v1/licences/(?P<id>{UUID})$"), "customer", "/v1/licences/{id}", OWNER_OR_STAFF, ()),
    ("POST", re.compile(rf"^/api/v1/licences/(?P<id>{UUID})/verify$"), "customer", "/v1/licences/{id}/verify",
     DESK, ()),
]
SESSION_COOKIES = ("yb_refresh", "yb_csrf")
FORWARD_HEADERS = {"content-type", "accept", "idempotency-key", "x-signature", "x-timestamp"}
RETURN_HEADERS = {"content-type", "idempotent-replay", "location", "retry-after", "content-disposition"}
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


RESPONSE_HEADERS = security_headers(SECURITY_HEADERS, SITE_ORIGIN)

state: dict = {}


def _public_key() -> Ed25519PublicKey:
    v = os.environ["JWT_PUBLIC_KEY"]
    raw = base64.urlsafe_b64decode(v + "=" * (-len(v) % 4))
    if len(raw) != 32:
        raise RuntimeError("JWT_PUBLIC_KEY must be base64url of a raw 32-byte Ed25519 public key")
    return Ed25519PublicKey.from_public_bytes(raw)


JWT_KEY = _public_key()
# B6-1b (D-44): every upstream call carries the internal service key; no secret, no start.
INTERNAL_KEY = key_from_env()


class AuthUnavailable(Exception):
    """The revocation store (Redis) cannot be reached for a token: fail closed (503)."""


async def _claims(request: Request) -> dict | None:
    """Verified access-token claims, or None (missing, malformed, expired, wrong key/aud, or a token
    older than the account's token version, B6-6). Raises AuthUnavailable when a token cannot be checked."""
    auth = request.headers.get("authorization", "")
    if auth[:7].lower() != "bearer " or len(auth) > 4096:
        return None
    try:
        c = jwt.decode(auth[7:].strip(), JWT_KEY, algorithms=["EdDSA"], audience="yb-api",
                       issuer="yb-customer", options={"require": ["exp", "iat", "sub", "aud", "iss"]})
    except jwt.PyJWTError:
        return None
    if c.get("role") not in ROLES or not re.fullmatch(UUID, str(c["sub"])):
        return None
    if c["role"] == "branch_staff" and not isinstance(c.get("branch"), str):
        return None
    tv = c.get("tv", 0)
    if isinstance(tv, bool) or not isinstance(tv, int):
        return None
    try:
        if await token_version.is_revoked(state["redis"], c["sub"], tv):
            return None
    except Exception:           # noqa: BLE001 - Redis down or unreadable value: fail closed
        log.error("token version check failed")
        raise AuthUnavailable() from None
    return c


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
    resp.headers.update(RESPONSE_HEADERS)
    if trace:
        resp.headers["traceparent"] = trace["traceparent"]
        resp.headers["X-Request-ID"] = trace["request_id"]
    return resp


@asynccontextmanager
async def lifespan(app: FastAPI):
    state["upstreams"] = {"booking": os.environ["BOOKING_URL"], "billing": os.environ["BILLING_URL"],
                          "customer": os.environ["CUSTOMER_URL"], "fleet": os.environ["FLEET_URL"],
                          "rental": os.environ["RENTAL_URL"], "notification": os.environ["NOTIFICATION_URL"],
                          "reporting": os.environ["REPORTING_URL"]}
    state["http"] = httpx.AsyncClient(timeout=httpx.Timeout(10.0, connect=3.0), follow_redirects=False)
    state["redis"] = aioredis.from_url(os.environ["REDIS_URL"], socket_timeout=2, socket_connect_timeout=2)
    yield
    await state["http"].aclose()
    await state["redis"].aclose()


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
    route = next(((svc, tmpl, m, roles, opts) for meth, rx, svc, tmpl, roles, opts in ROUTES
                  if meth == request.method and (m := rx.match(raw_path))), None)
    if route is None:
        return problem(404, "Not found", trace)
    svc, tmpl, match, roles, opts = route

    declared = request.headers.get("content-length")
    if declared and (not declared.isdigit() or int(declared) > MAX_BODY):
        return problem(413, "Request body too large", trace)
    body = b""
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_BODY:
            return problem(413, "Request body too large", trace)

    claims = None
    if roles is not PUBLIC:
        try:
            claims = await _claims(request)
        except AuthUnavailable:
            return problem(503, "Service unavailable", trace)
        if claims is None:
            resp = problem(401, "Unauthorised", trace)
            resp.headers["WWW-Authenticate"] = "Bearer"
            return resp
        if claims["role"] not in roles:
            return problem(403, "Forbidden", trace)

    # B6: rate limits (Redis, fail closed). Counted per TCP peer, never from X-Forwarded-For.
    ip = request.client.host if request.client else "unknown"
    for name, scope in ratelimit.RULES.get((request.method, tmpl), ()):
        who = ip if scope == "ip" else (claims["sub"] if claims else None)
        if who is None:
            continue
        try:
            wait = await ratelimit.check(state["redis"], name, scope, who)
        except Exception:       # noqa: BLE001 - Redis down or unreadable: fail closed
            log.error("rate limit store unavailable")
            return problem(503, "Service unavailable", trace)
        if wait is not None:
            resp = problem(429, "Too many requests", trace)
            resp.headers["Retry-After"] = str(wait)
            return resp

    headers = {k: v for k, v in request.headers.items() if k.lower() in FORWARD_HEADERS}
    if claims is not None:      # identity set by the gateway only, from the verified token
        headers["X-User-Id"] = claims["sub"]
        headers["X-User-Role"] = claims["role"]
        if claims["role"] == "branch_staff":
            headers["X-User-Branch"] = claims["branch"]
    if svc == "customer":
        headers["X-Client-IP"] = request.client.host if request.client else "unknown"
    if "cookies" in opts:
        jar = "; ".join(f"{n}={request.cookies[n]}" for n in SESSION_COOKIES if request.cookies.get(n))
        if jar:
            headers["Cookie"] = jar
        if request.headers.get("x-csrf-token"):
            headers["X-CSRF-Token"] = request.headers["x-csrf-token"]
    if "bearer" in opts and request.headers.get("authorization"):
        headers["Authorization"] = request.headers["authorization"]
    headers["traceparent"] = trace["traceparent"]
    headers["X-Request-ID"] = trace["request_id"]
    headers[INTERNAL_KEY_HEADER] = INTERNAL_KEY     # never from the client: not in FORWARD_HEADERS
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
    if "set_cookies" in opts:
        for c in up.headers.get_list("set-cookie"):
            resp.raw_headers.append((b"set-cookie", c.encode("latin-1")))
    return _finish(resp, trace)


# Added last = outermost, so preflights are answered before routing.
app.add_middleware(
    CORSMiddleware,
    allow_origins=[SITE_ORIGIN],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "PUT"],
    allow_headers=["Content-Type", "Idempotency-Key", "Authorization", "X-CSRF-Token", "traceparent",
                   "X-Request-ID"],
    expose_headers=["traceparent", "X-Request-ID", "Idempotent-Replay", "Content-Disposition",
                    "Retry-After"],
    max_age=600,
)
