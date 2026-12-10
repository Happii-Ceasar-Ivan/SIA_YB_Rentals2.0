"""B7-11 Retry-After of the hourly limiters, B7-13 all-or-nothing export, B7-14 failed export keeps its quota."""
import asyncio
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "services"))
sys.path.insert(0, str(ROOT))

import pytest  # noqa: E402

from customer import ratelimit as rl  # noqa: E402
from customer.export_gather import ExportUnavailable, gather_export  # noqa: E402
from test_b7_admin_retry_after import FakeRedis  # noqa: E402


class Store(FakeRedis):
    def pipeline(self, transaction=True):
        if self.fail:
            raise OSError("down")
        return super().pipeline(transaction)

    async def eval(self, script, numkeys, key):
        if self.fail:
            raise OSError("down")
        if self.n.get(key, 0) > 0:
            self.n[key] -= 1
        return self.n.get(key, 0)


def run(c):
    return asyncio.run(c)


@pytest.mark.parametrize("allow, retry, limit, key", [
    (rl.allow_signup, rl.signup_retry_after, rl.SIGNUPS_PER_IP, "signup"),
    (rl.allow_reset, rl.reset_retry_after, rl.RESETS_PER_IP, "reset")])
def test_hourly_limiters_retry_after_is_window_time_left(allow, retry, limit, key):
    r = Store()
    for _ in range(limit):
        assert run(allow(r, "1.2.3.4")) is True
    assert run(allow(r, "1.2.3.4")) is False
    assert 60 < run(retry(r, "1.2.3.4")) <= 3600
    r.ttls[rl._ip_key(key, "1.2.3.4")] = 1500
    assert run(retry(r, "1.2.3.4")) == 1500
    assert run(retry(Store(), "nobody")) == rl.HOUR_S
    with pytest.raises(rl.StoreUnavailable):
        run(retry(Store(fail=True), "1.2.3.4"))


PEERS = ["booking", "billing", "rental", "notification"]
PRIVATE = "SECRET-OWN-DATA"


async def own_ok(uid):
    return {"account": PRIVATE}


async def peer_ok(name, uid):
    return {name: ["row-of-" + name]}


def test_export_one_failing_peer_returns_nothing():
    async def peer(name, uid):
        if name == "rental":
            raise ExportUnavailable(name)
        return await peer_ok(name, uid)

    r = Store()
    run(rl.allow_export(r, "u1"))
    with pytest.raises(ExportUnavailable):
        run(gather_export(r, "u1", own_ok, peer, PEERS))     # raises: no tuple, so the caller has no partial data


def test_export_success_returns_all_parts_in_peer_order():
    own, parts = run(gather_export(Store(), "u1", own_ok, peer_ok, PEERS))
    assert own == {"account": PRIVATE} and [list(p)[0] for p in parts] == PEERS


def test_failed_exports_do_not_use_up_the_quota():
    async def down(name, uid):
        raise ExportUnavailable(name)

    r = Store()
    for _ in range(5):                                       # five failed exports in a row
        assert run(rl.allow_export(r, "u1")) is True
        with pytest.raises(ExportUnavailable):
            run(gather_export(r, "u1", own_ok, down, PEERS))
    for _ in range(rl.EXPORTS_PER_USER):                     # all 3 real exports are still available
        assert run(rl.allow_export(r, "u1")) is True
        run(gather_export(r, "u1", own_ok, peer_ok, PEERS))
    assert run(rl.allow_export(r, "u1")) is False            # the 4th successful-looking call is refused


def test_refund_never_goes_below_zero_or_creates_a_key():
    r = Store()
    run(rl.refund_export(r, "nobody"))
    assert rl._ip_key("export", "nobody") not in r.n


def test_export_quota_fails_closed_when_redis_is_down():
    with pytest.raises(rl.StoreUnavailable):
        run(rl.allow_export(Store(fail=True), "u1"))
    with pytest.raises(rl.StoreUnavailable):
        run(rl.refund_export(Store(fail=True), "u1"))
