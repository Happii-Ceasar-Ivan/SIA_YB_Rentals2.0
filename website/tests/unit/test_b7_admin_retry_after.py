"""B7-9b: the admin limiter's 429 carries the real time left in its hourly window, not 60 s."""
import asyncio
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "services"))
sys.path.insert(0, str(ROOT))

import pytest  # noqa: E402

from customer import ratelimit as rl  # noqa: E402


class FakePipe:
    def __init__(self, r):
        self.r, self.ops = r, []

    def incr(self, k):
        self.ops.append(("incr", k))

    def expire(self, k, s, nx=False):
        self.ops.append(("expire", k, s))

    async def execute(self):
        out = []
        for op in self.ops:
            if op[0] == "incr":
                self.r.n[op[1]] = self.r.n.get(op[1], 0) + 1
                out.append(self.r.n[op[1]])
            else:
                self.r.ttls.setdefault(op[1], op[2])
                out.append(True)
        return out


class FakeRedis:
    def __init__(self, fail=False):
        self.n, self.ttls, self.fail = {}, {}, fail

    def pipeline(self, transaction=True):
        return FakePipe(self)

    async def ttl(self, key):
        if self.fail:
            raise OSError("down")
        return self.ttls.get(key, -2)


def run(c):
    return asyncio.run(c)


def test_admin_retry_after_is_the_window_time_left():
    r = FakeRedis()
    for _ in range(rl.ADMIN_CALLS_PER_ACTOR):
        assert run(rl.allow_admin(r, "u1")) is True
    assert run(rl.allow_admin(r, "u1")) is False                       # the 61st call
    wait = run(rl.admin_retry_after(r, "u1"))
    assert 60 < wait <= 3600
    r.ttls[rl._ip_key("admin", "u1")] = 1234                           # time passed in the window
    assert run(rl.admin_retry_after(r, "u1")) == 1234


def test_admin_retry_after_falls_back_to_the_window_when_key_has_no_ttl():
    assert run(rl.admin_retry_after(FakeRedis(), "nobody")) == rl.HOUR_S


def test_admin_retry_after_fails_closed():
    with pytest.raises(rl.StoreUnavailable):
        run(rl.admin_retry_after(FakeRedis(fail=True), "u1"))
