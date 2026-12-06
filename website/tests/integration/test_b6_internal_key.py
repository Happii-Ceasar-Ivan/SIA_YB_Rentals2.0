"""B6-1b (D-44): every service refuses a request without a valid X-Internal-Key.

Calls the service ports the test override publishes on 127.0.0.1. `raw_send` bypasses the
helpers hook that fills the key, so these tests choose exactly what header is sent.
Expected refusal: 401 {"detail": "unauthorized"}, nothing else (no hint)."""
import subprocess
import time
import uuid

import httpx
import pytest

from helpers import INTERNAL_KEY, POC, drop_queue, raw_send, spy_messages, spy_queue

GW = "http://127.0.0.1:8080"
UNAUTHORIZED = {"detail": "unauthorized"}
PORTS = {"booking": 8001, "billing": 8002, "notification": 8004, "customer": 8005, "fleet": 8006,
         "rental": 8007, "reporting": 8008}
IDENT = {"X-User-Id": str(uuid.uuid4()), "X-User-Role": "owner_admin"}

# (service, method, path, expected status WITH the key): real routes, harmless to run.
ROUTES = [
    ("booking", "GET", "/v1/vehicles/availability", 422),          # no query params
    ("booking", "POST", "/internal/v1/holds/sweep", 200),
    ("billing", "GET", "/internal/v1/ping", 200),
    ("notification", "GET", "/v1/admin/dlq", 403),                  # no identity: refused by the route
    ("customer", "GET", f"/internal/v1/users/{uuid.uuid4()}/contact", 404),
    ("fleet", "GET", "/v1/branches", 200),
    ("fleet", "GET", "/internal/v1/vehicles/999999999", 404),
    ("rental", "GET", "/v1/rentals/not-a-uuid", 422),
    ("reporting", "GET", "/v1/reports/fleet-status", 403),          # no identity: refused by the route
]
ROUTE_IDS = [f"{s}:{m}:{p.split('/')[-1] or p}" for s, m, p, _ in ROUTES]


def url(svc: str, path: str) -> str:
    return f"http://127.0.0.1:{PORTS[svc]}{path}"


def assert_refused(r: httpx.Response) -> None:
    assert r.status_code == 401, r.status_code
    assert r.json() == UNAUTHORIZED


@pytest.mark.parametrize("svc", sorted(PORTS))
def test_health_answers_without_key(svc):
    r = raw_send("GET", url(svc, "/health"))
    assert r.status_code == 200, r.status_code


@pytest.mark.parametrize("svc", sorted(PORTS))
def test_health_prefix_is_not_exempt(svc):
    for path in ("/health/x", "/healthz", "/health/../internal/v1/ping"):
        assert_refused(raw_send("GET", url(svc, path)))


@pytest.mark.parametrize("svc,method,path,ok", ROUTES, ids=ROUTE_IDS)
def test_route_refused_without_or_with_wrong_key_and_works_with_key(svc, method, path, ok):
    assert_refused(raw_send(method, url(svc, path)))
    assert_refused(raw_send(method, url(svc, path), headers={"X-Internal-Key": ""}))
    assert_refused(raw_send(method, url(svc, path), headers={"X-Internal-Key": "0" * 64}))
    assert_refused(raw_send(method, url(svc, path), headers={"X-Internal-Key": INTERNAL_KEY[:-1]}))
    # identity headers do not replace the key
    assert_refused(raw_send(method, url(svc, path), headers=IDENT))
    r = raw_send(method, url(svc, path), headers={"X-Internal-Key": INTERNAL_KEY})
    assert r.status_code == ok, r.status_code


def test_notification_test_publish_refused_and_publishes_nothing():
    rk = "b6test.nokey." + uuid.uuid4().hex[:8]
    q = spy_queue(rk)
    try:
        body = {"routing_key": rk, "payload": {"x": 1}}
        assert_refused(raw_send("POST", url("notification", "/internal/v1/test/publish"), json=body))
        assert_refused(raw_send("POST", url("notification", "/internal/v1/test/publish"), json=body,
                                headers={"X-Internal-Key": "wrong"}))
        time.sleep(1.0)
        assert spy_messages(q) == []
        # control: with the key the same call does publish (the spy works)
        r = raw_send("POST", url("notification", "/internal/v1/test/publish"), json=body,
                     headers={"X-Internal-Key": INTERNAL_KEY})
        assert r.status_code == 200, r.status_code
        deadline = time.time() + 10
        got = []
        while time.time() < deadline and not got:
            got = spy_messages(q)
            time.sleep(0.3)
        assert len(got) == 1
    finally:
        drop_queue(q)


@pytest.mark.parametrize("svc,path", [
    ("fleet", "/internal/v1/vehicles/resync"),
    ("fleet", "/internal/v1/pms/sweep"),
    ("booking", "/internal/v1/holds/sweep"),
    ("booking", "/internal/v1/bench/billing-call?n=1"),
    ("rental", "/internal/v1/jobs/run?now=2030-01-01T00:00:00%2B08:00&only=none"),
    ("billing", "/internal/v1/invoices"),
    ("billing", "/internal/v1/return-invoices"),
], ids=lambda v: v if v in PORTS else v.split("?")[0].rsplit("/", 1)[-1])
def test_dangerous_internal_routes_refused_without_key(svc, path):
    assert_refused(raw_send("POST", url(svc, path), json={}))
    assert_refused(raw_send("POST", url(svc, path), json={}, headers={"X-Internal-Key": "x" * 64}))


def test_booking_to_billing_call_carries_the_key():
    """bench/billing-call makes booking call billing /internal/v1/ping: 200 only if booking sends the key."""
    r = raw_send("POST", url("booking", "/internal/v1/bench/billing-call?n=3"),
                 headers={"X-Internal-Key": INTERNAL_KEY})
    assert r.status_code == 200, r.status_code
    assert r.json()["n"] == 3


@pytest.mark.parametrize("svc,method,path", [
    ("customer", "GET", f"/internal/v1/users/{uuid.uuid4()}/contact"),
    ("customer", "GET", f"/internal/v1/users/{uuid.uuid4()}/licence-status"),
    ("customer", "GET", "/internal/v1/staff-contacts?role=fleet_admin"),
    ("booking", "POST", f"/internal/v1/reservations/{uuid.uuid4()}/activate"),
    ("fleet", "GET", "/internal/v1/vehicles/1"),
    ("fleet", "POST", "/internal/v1/pms/sweep"),
], ids=lambda v: v if isinstance(v, str) and len(v) < 12 else None)
def test_internal_with_key_and_identity_headers_is_403(svc, method, path):
    """B5 rule kept: identity headers on an /internal route mean the call came via a user, refused."""
    r = raw_send(method, url(svc, path), headers={"X-Internal-Key": INTERNAL_KEY, **IDENT})
    assert r.status_code == 403, r.status_code


def test_gateway_public_route_works_and_internal_stays_404():
    r = httpx.get(f"{GW}/api/v1/branches", timeout=15)
    assert r.status_code == 200, r.status_code
    assert "x-internal-key" not in {k.lower() for k in r.headers}
    for path in ("/internal/v1/ping", "/api/v1/internal/v1/ping", "/internal/v1/holds/sweep"):
        # a client that somehow holds the key still cannot reach /internal through the gateway
        r = httpx.post(f"{GW}{path}", headers={"X-Internal-Key": INTERNAL_KEY}, timeout=15)
        assert r.status_code == 404, (path, r.status_code)


def test_mock_gateway_needs_no_internal_key():
    """mock-gateway plays an external provider: no internal-key middleware on it."""
    r = raw_send("GET", "http://127.0.0.1:8003/health")
    assert r.status_code == 200, r.status_code


def _compose_run_import(svc: str, module: str, secret: str | None) -> tuple[int, bool]:
    """Run `import <module>` in a throwaway container of `svc` (no deps, stack untouched)."""
    cmd = ["docker", "compose", "run", "--rm", "--no-deps", "-T"]
    if secret is not None:
        cmd += ["-e", f"INTERNAL_SERVICE_SECRET={secret}"]
    cmd += [svc, "python", "-c", f"import {module}"]
    r = subprocess.run(cmd, cwd=POC, capture_output=True, text=True, timeout=180)
    # stdout/stderr are never put into an assert message (compose may echo env on errors)
    return r.returncode, "INTERNAL_SERVICE_SECRET is missing or shorter than 16" in r.stderr


@pytest.mark.parametrize("svc,module", [("booking", "booking.main"), ("gateway", "gateway.main")])
def test_service_refuses_to_start_with_short_secret(svc, module):
    code, said_why = _compose_run_import(svc, module, "too-short")
    assert code != 0 and said_why
    code, said_why = _compose_run_import(svc, module, "")
    assert code != 0 and said_why
    code, _ = _compose_run_import(svc, module, None)      # control: the real secret imports fine
    assert code == 0
