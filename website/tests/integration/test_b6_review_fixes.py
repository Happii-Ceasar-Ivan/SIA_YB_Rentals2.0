"""B6 Opus review fixes: M2 (refresh tokens carry token_version, race with a reset), M3 (token-version publish:
retry, 503, raise-only, republish, Redis down at the gateway), M4 (return_reminder: one bad invoice does not block
the others). Needs the test stack up."""
import hashlib
import random
import secrets
import subprocess
import threading
import time
import uuid
from datetime import timedelta

import httpx
import pytest

from auth_helpers import GW, PASSWORD, flush_rate_limits, login, session_from, signup, staff
from b5_helpers import mails, run_job, wait_mails
from helpers import POC, psql
from shared import token_version
from test_b4_rental import wait_until
from test_b6_return_reminder import JOB, outbox_rows, returned_unpaid, stamped
from test_b6_users import create, onboard, patch, post_action, refresh


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield
    flush_rate_limits()


def redis_cli(*args: str) -> str:
    out = subprocess.run(["docker", "compose", "exec", "-T", "redis", "redis-cli", *args], cwd=POC,
                         capture_output=True, text=True, check=True)
    return out.stdout.strip()


def confirm(token: str, new_password: str) -> httpx.Response:
    return httpx.post(f"{GW}/api/v1/auth/password-reset/confirm",
                      json={"token": token, "new_password": new_password}, timeout=30)


def add_reset_token(user_id: str) -> str:
    token = secrets.token_urlsafe(32)
    digest = hashlib.sha256(token.encode()).hexdigest()
    psql(f"INSERT INTO customer.password_resets (token_hash, user_id, expires_at) "
         f"VALUES (decode('{digest}', 'hex'), '{user_id}', now() + interval '10 minutes')")
    return token


def live_refresh_tokens(user_id: str) -> int:
    return int(psql(f"SELECT count(*) FROM customer.refresh_tokens WHERE user_id = '{user_id}' "
                    "AND revoked_at IS NULL AND used_at IS NULL AND expires_at > now()"))


# ---- M2 ----------------------------------------------------------------------------------------
def test_refresh_token_from_an_older_token_version_is_refused_and_the_family_revoked():
    acct = signup()
    s = session_from(login(acct["email"], acct["password"]))
    assert psql(f"SELECT token_version FROM customer.refresh_tokens WHERE user_id = '{acct['user_id']}'") == "0"
    psql(f"UPDATE customer.users SET token_version = token_version + 1 WHERE id = '{acct['user_id']}'")
    r = refresh(s)
    assert r.status_code == 401 and r.json()["title"] == "Unauthorised"         # generic
    assert live_refresh_tokens(acct["user_id"]) == 0
    # a fresh login works and carries the new version
    s2 = session_from(login(acct["email"], acct["password"]))
    assert psql(f"SELECT max(token_version) FROM customer.refresh_tokens WHERE user_id = '{acct['user_id']}'") == "1"
    assert refresh(s2).status_code == 200


def test_existing_tokens_keep_working_until_the_next_bump():
    acct = signup()
    s = session_from(login(acct["email"], acct["password"]))
    psql(f"UPDATE customer.refresh_tokens SET token_version = NULL WHERE user_id = '{acct['user_id']}'")
    # the migration stamps old tokens with the user's current version: emulate that backfill
    psql("UPDATE customer.refresh_tokens r SET token_version = u.token_version FROM customer.users u "
         f"WHERE u.id = r.user_id AND r.token_version IS NULL AND r.user_id = '{acct['user_id']}'")
    assert refresh(s).status_code == 200


@pytest.mark.parametrize("racer", ["login", "refresh"])
def test_login_or_refresh_racing_a_reset_leaves_no_usable_refresh_token(racer):
    acct = signup()
    uid, email, password = acct["user_id"], acct["email"], acct["password"]
    rng = random.Random(7)
    for i in range(20):
        flush_rate_limits()
        s = session_from(login(email, password)) if racer == "refresh" else None
        new_password = f"Race-Password-{i}-{uuid.uuid4().hex[:6]}"
        token = add_reset_token(uid)
        results, gate = {}, threading.Barrier(2)
        delay = rng.uniform(0.0, 0.25)

        def racing():
            gate.wait()
            results["r"] = login(email, password) if racer == "login" else refresh(s)

        def resetting():
            gate.wait()
            time.sleep(delay)
            results["c"] = confirm(token, new_password)

        t = [threading.Thread(target=racing), threading.Thread(target=resetting)]
        [x.start() for x in t]
        [x.join() for x in t]
        assert results["c"].status_code == 204, results["c"].text
        # whatever the race did, the account has no usable session after the reset...
        assert live_refresh_tokens(uid) == 0, (racer, i, results["r"].status_code)
        if results["r"].status_code == 200:
            cookie = session_from(results["r"])
            assert refresh(cookie).status_code == 401                          # ...and the cookie it got is dead
        password = new_password


# ---- M3 ----------------------------------------------------------------------------------------
def test_raise_only_write_never_lowers_the_stored_version():
    key = f"authz:tv:test-{uuid.uuid4().hex}"
    try:
        def put(v):
            return redis_cli("EVAL", token_version.RAISE_LUA, "1", key, str(v), "120")
        assert put(5) == "1" and redis_cli("GET", key) == "5"
        assert put(3) == "0" and redis_cli("GET", key) == "5"        # an older publish arrives late: ignored
        assert put(5) == "1" and put(7) == "1" and redis_cli("GET", key) == "7"
        assert 0 < int(redis_cli("TTL", key)) <= 120
    finally:
        redis_cli("DEL", key)


def test_publish_failure_gives_503_and_a_repeat_restores_the_cut_off():
    it = staff("it_admin")
    victim = onboard(it, "fleet_admin")
    key = f"authz:tv:{victim['user_id']}"
    old = redis_cli("GET", key)                                      # the setup link's own reset published 1
    redis_cli("ACL", "SETUSER", "default", "-@scripting")           # the customer service can no longer write the key
    try:
        r = patch(it, victim["user_id"], disabled=True)
        assert r.status_code == 503 and r.json()["title"] == "Session cut-off not confirmed"
        assert "saved" in r.json()["detail"] and "Repeat" in r.json()["detail"]
        assert psql(f"SELECT status FROM customer.users WHERE id = '{victim['user_id']}'") == "DISABLED"
        assert redis_cli("GET", key) == old                                   # not raised: the cut-off is missing
        assert int(psql(f"SELECT token_version FROM customer.users WHERE id = '{victim['user_id']}'")) > int(old)
        again = post_action(it, victim["user_id"], "reset-password")        # disabled: 409, nothing to publish
        assert again.status_code == 409
    finally:
        redis_cli("ACL", "SETUSER", "default", "+@scripting")
    done = patch(it, victim["user_id"], disabled=True)                          # the same call, repeated
    assert done.status_code == 200 and done.json()["disabled"] is True
    tv = psql(f"SELECT token_version FROM customer.users WHERE id = '{victim['user_id']}'")
    assert redis_cli("GET", key) == tv
    wait_until(lambda: httpx.get(f"{GW}/api/v1/vehicles", headers=victim["headers"], timeout=15).status_code == 401,
               "old staff token refused")


def test_lost_redis_value_is_republished_within_a_minute():
    it = staff("it_admin")
    victim = onboard(it, "fleet_admin")
    assert patch(it, victim["user_id"], disabled=True).status_code == 200
    key = f"authz:tv:{victim['user_id']}"
    tv = psql(f"SELECT token_version FROM customer.users WHERE id = '{victim['user_id']}'")
    assert redis_cli("GET", key) == tv
    redis_cli("DEL", key)                                                        # what a Redis restart does
    wait_until(lambda: redis_cli("GET", key) == tv, "republished", timeout=90, step=2)


def _wait_redis_healthy(timeout=40):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        out = subprocess.run(["docker", "compose", "exec", "-T", "redis", "redis-cli", "ping"], cwd=POC,
                             capture_output=True, text=True)
        if out.stdout.strip() == "PONG":
            return
        time.sleep(1)
    raise AssertionError("redis did not come back")


def test_redis_down_staff_gets_503_customer_still_200():
    it = staff("it_admin")
    cust = signup()
    c = session_from(login(cust["email"], cust["password"]))
    assert httpx.get(f"{GW}/api/v1/me", headers=c["headers"], timeout=15).status_code == 200
    try:
        subprocess.run(["docker", "compose", "stop", "redis"], cwd=POC, capture_output=True, check=True)
        staff_r = httpx.get(f"{GW}/api/v1/admin/users", headers=it["headers"], timeout=30)
        cust_r = httpx.get(f"{GW}/api/v1/me", headers=c["headers"], timeout=30)
        assert staff_r.status_code == 503, staff_r.status_code
        assert cust_r.status_code == 200, cust_r.status_code
    finally:
        subprocess.run(["docker", "compose", "start", "redis"], cwd=POC, capture_output=True)
        _wait_redis_healthy()
    wait_until(lambda: httpx.get(f"{GW}/api/v1/admin/users", headers=it["headers"], timeout=15).status_code == 200,
               "staff request works again")


# ---- M4 ----------------------------------------------------------------------------------------
def test_one_failing_invoice_does_not_block_the_other_reminders_and_is_retried_once():
    w_bad, inv_bad = returned_unpaid()
    w_ok, inv_ok = returned_unpaid()
    base = w_bad["base"]
    psql(f"UPDATE rental.rentals SET returned_at = '{(base + timedelta(minutes=1)).isoformat()}' "
         f"WHERE id = '{w_ok['rental_id']}'")
    psql(f"UPDATE billing.invoices SET amount = 'NaN' WHERE id = '{inv_bad['invoice_id']}'")   # billing answers 500
    try:
        run_job(base + timedelta(hours=25, minutes=5), JOB)
    finally:
        psql(f"UPDATE billing.invoices SET amount = {inv_bad['amount']} WHERE id = '{inv_bad['invoice_id']}'")
    assert not stamped(w_bad) and outbox_rows(inv_bad) == 0                    # left alone, retried next hour
    assert stamped(w_ok) and outbox_rows(inv_ok) == 1                           # the others went ahead
    wait_mails(w_ok["cust"]["email"], "Payment due")
    hour = (base + timedelta(hours=25)).isoformat()
    result = psql(f"SELECT result::text FROM rental.job_runs WHERE job = 'return_reminder' AND run_hour = '{hour}'")
    assert '"failed": 1' in result or '"failed":1' in result
    run_job(base + timedelta(hours=26, minutes=5), JOB)                         # next hour: billing fine again
    assert stamped(w_bad) and outbox_rows(inv_bad) == 1
    run_job(base + timedelta(hours=27, minutes=5), JOB)
    wait_mails(w_bad["cust"]["email"], "Payment due")
    time.sleep(2.5)
    assert len(mails(w_bad["cust"]["email"], "Payment due")) == 1 and outbox_rows(inv_bad) == 1
    assert len(mails(w_ok["cust"]["email"], "Payment due")) == 1
