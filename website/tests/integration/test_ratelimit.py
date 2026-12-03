"""B1-6 rate limits through the gateway (:8080). Needs the compose stack up."""
import subprocess

import pytest

from auth_helpers import GW, PASSWORD, flush_rate_limits, login, signup, unique_email
from helpers import POC

import httpx

GENERIC = "Invalid email or password"


@pytest.fixture(autouse=True)
def _clean_counters():
    flush_rate_limits()
    yield
    flush_rate_limits()


def test_sixth_login_attempt_is_blocked():
    acct = signup()
    for _ in range(5):
        r = login(acct["email"], "Wrong-Password-1!")
        assert r.status_code == 401
        assert r.json()["title"] == GENERIC
    r = login(acct["email"], acct["password"])  # even the right password
    assert r.status_code == 429
    assert "retry-after" in r.headers


def test_other_account_same_ip_still_allowed():
    a, b = signup(), signup()
    for _ in range(5):
        assert login(a["email"], "Wrong-Password-1!").status_code == 401
    assert login(a["email"], a["password"]).status_code == 429
    assert login(b["email"], b["password"]).status_code == 200


def test_no_account_enumeration():
    known = signup()
    r_known = login(known["email"], "Wrong-Password-1!")
    r_unknown = login(unique_email("ghost"), "Wrong-Password-1!")
    assert r_known.status_code == r_unknown.status_code == 401
    assert r_known.json()["title"] == r_unknown.json()["title"] == GENERIC


def test_eleventh_signup_from_same_ip_is_blocked():
    for _ in range(10):
        signup()
    body = {"email": unique_email(), "password": PASSWORD, "name": "Test Customer",
            "mobile": "09171234567", "consent": True}
    r = httpx.post(f"{GW}/api/v1/auth/signup", json=body, timeout=15)
    assert r.status_code == 429, r.text


def test_redis_keys_do_not_contain_the_email():
    email = unique_email("keycheck")
    assert login(email, "Wrong-Password-1!").status_code == 401
    out = subprocess.run(
        ["docker", "compose", "exec", "-T", "redis", "redis-cli", "--scan", "--pattern", "rl:login:acct:*"],
        cwd=POC, capture_output=True, text=True, check=True)
    keys = out.stdout.split()
    assert keys, "expected a rl:login:acct:* key after a failed login"
    local = email.split("@")[0]
    for k in keys:
        assert local not in k and "@" not in k and "example.com" not in k
