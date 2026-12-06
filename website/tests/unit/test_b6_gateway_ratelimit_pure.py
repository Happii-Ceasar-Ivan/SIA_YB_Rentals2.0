"""B6: gateway rate limiter logic (fake Redis), customer limiter fail-closed, and the HSTS header rule."""
import asyncio
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "services"))
sys.path.insert(0, str(ROOT))

import pytest  # noqa: E402

from customer import ratelimit as cust_rl  # noqa: E402
from gateway import ratelimit as gw_rl  # noqa: E402
from gateway.headers import security_headers  # noqa: E402


class FakePipe:
    def __init__(self, r):
        self.r, self.ops = r, []

    def incr(self, k):
        self.ops.append(("incr", k))

    def expire(self, k, s, nx=False):
        self.ops.append(("expire", k, s, nx))

    def ttl(self, k):
        self.ops.append(("ttl", k))

    async def execute(self):
        if self.r.fail:
            raise OSError("down")
        out = []
        for op in self.ops:
            if op[0] == "incr":
                self.r.n[op[1]] = self.r.n.get(op[1], 0) + 1
                out.append(self.r.n[op[1]])
            elif op[0] == "expire":
                if op[1] not in self.r.ttl:
                    self.r.ttl[op[1]] = op[2]
                out.append(True)
            else:
                out.append(self.r.ttl.get(op[1], -1))
        return out


class FakeRedis:
    def __init__(self, fail=False):
        self.n, self.ttl, self.fail = {}, {}, fail

    def pipeline(self, transaction=True):
        return FakePipe(self)

    async def mget(self, *keys):
        if self.fail:
            raise OSError("down")
        return [self.n.get(k) for k in keys]


def run(c):
    return asyncio.run(c)


def test_window_allows_limit_then_gives_retry_after():
    r = FakeRedis()
    for _ in range(3):
        assert run(gw_rl.check(r, "quote", "ip", "1.2.3.4", limit=3)) is None
    wait = run(gw_rl.check(r, "quote", "ip", "1.2.3.4", limit=3))
    assert wait == gw_rl.WINDOW_S
    r.ttl[gw_rl.key("quote", "ip", "1.2.3.4")] = 17          # time passed in the window
    assert run(gw_rl.check(r, "quote", "ip", "1.2.3.4", limit=3)) == 17


def test_keys_are_per_ip_per_user_and_per_limit():
    r = FakeRedis()
    assert run(gw_rl.check(r, "booking_user", "user", "u1", limit=1)) is None
    assert run(gw_rl.check(r, "booking_user", "user", "u1", limit=1)) is not None
    assert run(gw_rl.check(r, "booking_user", "user", "u2", limit=1)) is None          # another user
    assert run(gw_rl.check(r, "booking_ip", "ip", "u1", limit=1)) is None              # another limit
    assert gw_rl.key("quote", "ip", "9.9.9.9").startswith("rl:")                       # flushed with rl:*


def test_redis_error_is_raised_not_swallowed():
    with pytest.raises(OSError):
        run(gw_rl.check(FakeRedis(fail=True), "quote", "ip", "1.2.3.4"))


def test_rules_and_defaults():
    assert gw_rl.RULES[("GET", "/v1/vehicles/availability")] == [("availability", "ip")]
    assert gw_rl.RULES[("POST", "/v1/quotes")] == [("quote", "ip")]
    assert ("booking_user", "user") in gw_rl.RULES[("POST", "/v1/reservations")]
    assert ("booking_ip", "ip") in gw_rl.RULES[("POST", "/v1/reservations")]
    assert gw_rl._limit("RL_NOT_SET_XYZ", 7) == 7
    os.environ["RL_BAD_XYZ"] = "abc"
    assert gw_rl._limit("RL_BAD_XYZ", 7) == 7


def test_customer_limiter_fails_closed():
    r = FakeRedis(fail=True)
    for call in (cust_rl.login_blocked(r, "1.1.1.1", "a@example.com"),
                 cust_rl.record_login_failure(r, "1.1.1.1", "a@example.com"),
                 cust_rl.allow_signup(r, "1.1.1.1"), cust_rl.allow_reset(r, "1.1.1.1"),
                 cust_rl.allow_admin(r, "u1")):
        with pytest.raises(cust_rl.StoreUnavailable):
            run(call)


def test_customer_limiter_still_counts_when_redis_is_up():
    r = FakeRedis()
    assert run(cust_rl.allow_signup(r, "1.1.1.1")) is True
    assert run(cust_rl.login_blocked(r, "1.1.1.1", "a@example.com")) is False


def test_hsts_only_for_https_origin():
    base = {"X-Frame-Options": "DENY"}
    assert "Strict-Transport-Security" not in security_headers(base, "http://localhost:3000")
    h = security_headers(base, "https://yb.example")
    assert h["Strict-Transport-Security"] == "max-age=31536000; includeSubDomains"
    assert h["X-Frame-Options"] == "DENY" and "Strict-Transport-Security" not in base
