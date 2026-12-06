"""B6: gateway rate limits (per user / per IP) and fail-closed behaviour when Redis is down.
Needs the test stack (tools/test-stack.ps1). The test stack lifts the per-IP limits but keeps the
per-user booking limit at the production default of 10 per minute."""
import subprocess
import time

import httpx
import pytest

from auth_helpers import GW, customer, flush_rate_limits, login, signup
from helpers import POC, new_key


@pytest.fixture(autouse=True)
def _clean_counters():
    flush_rate_limits()
    yield
    flush_rate_limits()


def _book(c):
    # An empty body: the limiter runs before booking validates it, so no reservation is created.
    return httpx.post(f"{GW}/api/v1/reservations", headers={**c["headers"], "Idempotency-Key": new_key()},
                      json={}, timeout=15)


def test_eleventh_booking_attempt_in_a_minute_is_429_and_another_customer_is_unaffected():
    a, b = customer(), customer()
    first = [_book(a).status_code for _ in range(10)]
    assert 429 not in first, first
    r = _book(a)
    assert r.status_code == 429, r.text
    assert r.headers["content-type"].startswith("application/problem+json")
    assert 1 <= int(r.headers["retry-after"]) <= 60
    assert r.json()["title"] == "Too many requests"
    assert _book(b).status_code != 429


def _wait_redis_healthy(timeout=40):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        out = subprocess.run(["docker", "compose", "exec", "-T", "redis", "redis-cli", "ping"], cwd=POC,
                             capture_output=True, text=True)
        if out.stdout.strip() == "PONG":
            return
        time.sleep(1)
    raise AssertionError("redis did not come back")


def test_redis_down_login_and_limited_routes_answer_503_public_reads_work_and_recovery():
    acct = signup()
    try:
        subprocess.run(["docker", "compose", "stop", "redis"], cwd=POC, capture_output=True, check=True)
        r = login(acct["email"], acct["password"])
        avail = httpx.get(f"{GW}/api/v1/vehicles/availability", timeout=30)
        rates = httpx.get(f"{GW}/api/v1/rates", timeout=30)
        assert r.status_code == 503, r.status_code
        assert r.headers["content-type"].startswith("application/problem+json")
        assert avail.status_code == 503, avail.status_code
        assert rates.status_code == 200, rates.status_code      # no limiter on this route
    finally:
        subprocess.run(["docker", "compose", "start", "redis"], cwd=POC, capture_output=True)
        _wait_redis_healthy()
    deadline = time.monotonic() + 30
    while True:
        if login(acct["email"], acct["password"]).status_code == 200:
            break
        assert time.monotonic() < deadline, "login did not recover"
        time.sleep(1)
