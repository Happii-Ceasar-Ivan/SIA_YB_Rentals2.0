"""B0-2 gateway (:8080): routing allowlist, /internal blocking, CORS, trace id, limits,
SQL-injection probes. Needs the website stack up (`docker compose up -d`)."""
import http.client
import json
import secrets
import uuid

import httpx
import pytest
from auth_helpers import customer, flush_rate_limits
from helpers import ENV, free_window, new_key, reservation_body, signed_headers, webhook_bytes

GW = "http://127.0.0.1:8080"
SITE = ENV["SITE_ORIGIN"]
AVAIL = "/api/v1/vehicles/availability?start=2031-03-01T08:00:00%2B08:00&end=2031-03-03T08:00:00%2B08:00"
RANGE = {"start": "2031-03-01T08:00:00+08:00", "end": "2031-03-03T08:00:00+08:00"}


def raw_get(path: str, method: str = "GET") -> int:
    """Send the path byte-for-byte (httpx would normalise `..` and percent-escapes)."""
    c = http.client.HTTPConnection("127.0.0.1", 8080, timeout=10)
    try:
        c.putrequest(method, path, skip_accept_encoding=True)
        c.endheaders()
        return c.getresponse().status
    finally:
        c.close()


def test_availability_200_through_gateway():
    r = httpx.get(GW + AVAIL)
    assert r.status_code == 200
    assert r.json()["count"] > 0
    assert r.headers["X-Content-Type-Options"] == "nosniff"
    assert "server" not in {k.lower() for k in r.headers}


def test_internal_ping_404_through_gateway():
    assert httpx.get(GW + "/internal/v1/ping").status_code == 404


@pytest.mark.parametrize("path", [
    "/internal/v1/ping",
    "/api/v1/../internal/v1/ping",
    "/api/v1/%2e%2e/internal/v1/ping",
    "/api/v1/..%2finternal/v1/ping",
    "/api/v1/vehicles/availability/../../../internal/v1/ping",
    "//internal/v1/ping",
    "/api/v1//vehicles/availability",
    "/api/v1/vehicles/availability%2f..%2f..%2finternal",
    "/internal/v1/invoices",
    "/internal/v1/bench/billing-call",
    "/internal/v1/test/publish",
    "/v1/vehicles/availability",          # service path without the public prefix
    "/v1/stats", "/api/v1/stats", "/api/v1/notifications", "/api/v1/failures",
    "/simulate/pay", "/api/v1/simulate/pay",
    "/docs", "/openapi.json", "/redoc",
    "/api/v1/reservations/1%20OR%201=1",
    "/api/v1/reservations/'%20OR%20'1'='1",
    "/api/v1/invoices/00000000-0000-0000-0000-00000000000g",
])
def test_non_public_paths_404(path):
    assert raw_get(path) == 404


@pytest.mark.parametrize("path", ["/internal/v1/invoices", "/internal/v1/test/publish",
                                  "/api/v1/vehicles/availability"])
def test_wrong_method_or_internal_post_404(path):
    assert httpx.post(GW + path, json={}).status_code == 404


def test_cors_allows_site_origin_only():
    ok = httpx.options(GW + "/api/v1/reservations", headers={
        "Origin": SITE, "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,idempotency-key"})
    assert ok.status_code == 200
    assert ok.headers["access-control-allow-origin"] == SITE
    bad = httpx.options(GW + "/api/v1/reservations", headers={
        "Origin": "https://evil.example", "Access-Control-Request-Method": "POST"})
    assert bad.headers.get("access-control-allow-origin") is None
    simple = httpx.get(GW + AVAIL, headers={"Origin": "https://evil.example"})
    assert simple.headers.get("access-control-allow-origin") is None


def test_cors_preflight_allows_put_from_site_origin():
    """B7-2: PUT /api/v1/rates is called from the admin page."""
    r = httpx.options(GW + "/api/v1/rates", headers={
        "Origin": SITE, "Access-Control-Request-Method": "PUT",
        "Access-Control-Request-Headers": "content-type,authorization"})
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == SITE
    assert "PUT" in r.headers["access-control-allow-methods"]


def test_cors_exposes_retry_after_on_a_real_request():
    """B7-9a: a browser may read Retry-After on a 429 only if the gateway exposes it."""
    r = httpx.get(GW + AVAIL, headers={"Origin": SITE})
    assert r.headers["access-control-allow-origin"] == SITE
    exposed = [h.strip() for h in r.headers["access-control-expose-headers"].lower().split(",")]
    assert "retry-after" in exposed


def test_traceparent_kept_and_request_id_echoed():
    trace_id = secrets.token_hex(16)
    r = httpx.get(GW + AVAIL, headers={"traceparent": f"00-{trace_id}-{secrets.token_hex(8)}-01",
                                       "X-Request-ID": "req-123"})
    assert r.headers["traceparent"].split("-")[1] == trace_id
    assert r.headers["X-Request-ID"] == "req-123"


def test_trace_created_when_missing_or_invalid():
    r = httpx.get(GW + AVAIL, headers={"traceparent": "garbage", "X-Request-ID": "bad id; x=" + "y" * 80})
    parts = r.headers["traceparent"].split("-")
    assert len(parts) == 4 and len(parts[1]) == 32 and parts[1] != "0" * 32
    assert r.headers["X-Request-ID"] == parts[1]   # unsafe id replaced by the trace id


def test_body_too_large_413():
    r = httpx.post(GW + "/api/v1/reservations", content=b"x" * 70_000,
                   headers={"Content-Type": "application/json", "Idempotency-Key": new_key()})
    assert r.status_code == 413


@pytest.fixture(scope="module")
def cust():
    """B1: reservation/invoice routes need a signed-in customer (arrange step only)."""
    flush_rate_limits()
    return customer()


def test_reservation_and_invoice_through_gateway(cust):
    v, s, e = free_window()
    key = new_key()
    auth = cust["headers"]
    r = httpx.post(GW + "/api/v1/reservations", json=reservation_body(v, s, e),
                   headers={**auth, "Idempotency-Key": key}, timeout=15)
    assert r.status_code == 201, r.text
    data = r.json()
    assert "x-billing-latency-ms" not in {k.lower() for k in r.headers}  # internal timing not leaked
    again = httpx.post(GW + "/api/v1/reservations", json=reservation_body(v, s, e),
                       headers={**auth, "Idempotency-Key": key}, timeout=15)
    assert again.status_code == 201 and again.headers.get("Idempotent-Replay") == "true"
    assert httpx.get(f"{GW}/api/v1/reservations/{data['reservation_id']}", headers=auth).status_code == 200
    inv = httpx.get(f"{GW}/api/v1/invoices/{data['invoice_id']}", headers=auth)
    assert inv.status_code == 200 and inv.json()["status"] == "PENDING"


def test_webhook_through_gateway_needs_valid_hmac():
    body = webhook_bytes(str(uuid.uuid4()), 100.0, "GW-" + uuid.uuid4().hex)
    bad = httpx.post(GW + "/api/v1/webhooks/payments", content=body,
                     headers={**signed_headers(body), "X-Signature": "00" * 32})
    assert bad.status_code == 401
    good = httpx.post(GW + "/api/v1/webhooks/payments", content=body,
                      headers=signed_headers(body))
    assert good.status_code == 404   # valid signature, unknown invoice


@pytest.mark.parametrize("payload", ["' OR 1=1--", "Makati'; DROP TABLE booking.vehicles;--",
                                     "x\" OR \"\"=\"", "%' OR '%'='"])
def test_sql_injection_in_filters_is_inert(payload):
    path = "/api/v1/vehicles/availability"
    r = httpx.get(GW + path, params={**RANGE, "branch": payload})
    assert r.status_code == 200 and r.json()["count"] == 0
    r = httpx.get(GW + path, params={**RANGE, "vehicle_class": payload})
    assert r.status_code == 200 and r.json()["count"] == 0
    assert httpx.get(GW + AVAIL).json()["count"] > 0    # table still there


def test_sql_injection_in_reservation_body_is_rejected_or_stored_literally(cust):
    v, s, e = free_window()
    auth = cust["headers"]
    body = reservation_body(v, s, e, customer="x'); DELETE FROM booking.reservations;--")
    r = httpx.post(GW + "/api/v1/reservations", json=body, headers={**auth, "Idempotency-Key": new_key()},
                   timeout=15)
    assert r.status_code == 201
    got = httpx.get(f"{GW}/api/v1/reservations/{r.json()['reservation_id']}", headers=auth).json()
    # B1 contract change: the owner is the signed-in customer; the body value is ignored.
    assert got["customer_id"] == cust["user_id"]
    assert httpx.get(GW + AVAIL).json()["count"] > 0
    bad = httpx.post(GW + "/api/v1/reservations", headers={**auth, "Idempotency-Key": new_key()},
                     json={**body, "vehicle_id": "1 OR 1=1"})
    assert bad.status_code == 422
