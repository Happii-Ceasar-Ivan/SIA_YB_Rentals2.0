"""B7X-3 (D-65, D-67): the customer retention purge. Needs the test stack (powershell -File tools\\test-stack.ps1 -Build).

The host has no FastAPI/asyncpg, so the job is driven the way test_b7_privacy_deletion.py reads MinIO: a short
`python -c` runs INSIDE the customer container (real code, real customer_svc role). Rows are seeded and backdated
through the superuser psql; every test removes its rows and its job_runs/audit rows in a finally block.
The job clock is a random far-future day per test (own slot); the SQL clamp makes the reference the real now()."""
import json
import random
import re
import subprocess
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone

import pytest

from helpers import POC, psql

RUN = """
import asyncio, json, sys
from datetime import datetime
from shared.common import create_pool
from customer.purge import run_purge
async def main():
    now, dry, n, batch, mb = sys.argv[1], sys.argv[2] == '1', int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])
    pool = await create_pool()
    r = await asyncio.gather(*[run_purge(pool, datetime.fromisoformat(now), dry, batch, mb) for _ in range(n)])
    await pool.close()
    print('RESULT' + json.dumps(r))
asyncio.run(main())
"""
SQL_AS_SVC = """
import asyncio, json, os, sys
import asyncpg
async def main():
    c = await asyncpg.connect(os.environ['DATABASE_URL'])
    out = []
    for sql in json.loads(sys.argv[1]):
        try:
            out.append(await c.execute(sql))
        except Exception as e:
            out.append(type(e).__name__)
    print('RESULT' + json.dumps(out))
asyncio.run(main())
"""


def in_container(code: str, *args) -> list:
    out = subprocess.run(["docker", "compose", "exec", "-T", "customer", "python", "-c", code, *map(str, args)],
                         cwd=POC, capture_output=True, text=True)
    assert out.returncode == 0, out.stderr[-2000:]
    line = [ln for ln in out.stdout.splitlines() if ln.startswith("RESULT")][-1]
    return json.loads(line[len("RESULT"):])


def purge(now, dry=False, n=1, batch=500, max_batches=20) -> list[dict]:
    return in_container(RUN, now.isoformat(), 1 if dry else 0, n, batch, max_batches)


def as_svc(*sqls) -> list:
    return in_container(SQL_AS_SVC, json.dumps(list(sqls)))


def far_day() -> datetime:
    return datetime(2200, 1, 1, tzinfo=timezone.utc) + timedelta(days=random.randint(0, 60000), hours=13)


class Seed:
    def __init__(self):
        self.users: list[str] = []
        self.audit_marks: list[str] = []
        self.slots: list[datetime] = []

    def user(self, status="ACTIVE") -> str:
        uid = str(uuid.uuid4())
        psql(f"INSERT INTO customer.users (id, email, password_hash, status) "
             f"VALUES ('{uid}', 'b7x-{uid}@example.test', 'x', '{status}')")
        self.users.append(uid)
        return uid

    def token(self, uid, expired_days, used_days=None, revoked_days=None) -> str:
        tid = str(uuid.uuid4())
        col = lambda d: "NULL" if d is None else f"now() - interval '{d} days'"
        psql(f"INSERT INTO customer.refresh_tokens (id, family_id, user_id, token_hash, expires_at, used_at, revoked_at) "
             f"VALUES ('{tid}', gen_random_uuid(), '{uid}', decode(md5('{tid}'), 'hex'), "
             f"{col(expired_days)}, {col(used_days)}, {col(revoked_days)})")
        return tid

    def reset(self, uid, expired_days, used_days=None) -> str:
        h = uuid.uuid4().hex
        used = "NULL" if used_days is None else f"now() - interval '{used_days} days'"
        psql(f"INSERT INTO customer.password_resets (token_hash, user_id, expires_at, used_at) "
             f"VALUES (decode('{h}', 'hex'), '{uid}', now() - interval '{expired_days} days', {used})")
        return h

    def consent(self, uid) -> int:
        return int(psql(f"INSERT INTO customer.consents (user_id, purpose, notice_version, granted) "
                        f"VALUES ('{uid}', 'terms', 'v-test', true) RETURNING id").splitlines()[0])

    def deletion(self, uid, days_ago) -> None:
        psql(f"INSERT INTO customer.deletion_requests (user_id, requested_at, event_message_id) "
             f"VALUES ('{uid}', now() - interval '{days_ago} days', 'b7x-{uid}')")

    def audit(self, days_ago) -> int:
        mark = f"b7x-test-{uuid.uuid4().hex[:8]}"
        self.audit_marks.append(mark)
        return int(psql(f"INSERT INTO customer.audit_log (occurred_at, actor, action, entity, entity_id) "
                        f"VALUES (now() - interval '{days_ago} days', 'test', 'b7x.test', 'test', '{mark}') "
                        f"RETURNING id").splitlines()[0])

    def slot(self) -> datetime:
        now = far_day()
        self.slots.append(now.replace(hour=0, minute=0, second=0, microsecond=0))
        return now

    def cleanup(self) -> None:
        ids = ",".join(f"'{u}'" for u in self.users) or "NULL"
        psql(f"DELETE FROM customer.refresh_tokens WHERE user_id IN ({ids}); "
             f"DELETE FROM customer.password_resets WHERE user_id IN ({ids}); "
             f"DELETE FROM customer.consents WHERE user_id IN ({ids}); "
             f"DELETE FROM customer.deletion_requests WHERE user_id IN ({ids}); "
             f"DELETE FROM customer.users WHERE id IN ({ids}); "
             f"DELETE FROM customer.audit_log WHERE action = 'b7x.test'")
        for s in self.slots:
            psql(f"DELETE FROM customer.job_runs WHERE run_hour = '{s.isoformat()}'; "
                 f"DELETE FROM customer.audit_log WHERE action LIKE 'retention.purge%' "
                 f"AND entity_id = '{s.date().isoformat()}'")


@pytest.fixture
def seed():
    s = Seed()
    try:
        yield s
    finally:
        s.cleanup()


def exists(table: str, col: str, val) -> bool:
    v = f"decode('{val}', 'hex')" if col == "token_hash" else f"'{val}'"
    return psql(f"SELECT count(*) FROM customer.{table} WHERE {col} = {v}") == "1"


def test_tokens_purged_30d_after_expiry_or_use(seed):
    u = seed.user()
    gone = [seed.token(u, 31), seed.token(u, 100, used_days=40), seed.token(u, 100, revoked_days=40)]
    kept = [seed.token(u, 29), seed.token(u, 100, used_days=29), seed.token(u, 100, revoked_days=29),
            seed.token(u, -2)]                                     # not expired yet
    rgone, rkept = [seed.reset(u, 31), seed.reset(u, 100, used_days=40)], [seed.reset(u, 29), seed.reset(u, 100, used_days=29)]
    [res] = purge(seed.slot())
    assert res["dry_run"] is False and res["counts"]["refresh_tokens"] >= 3 and res["counts"]["password_resets"] >= 2
    assert not any(exists("refresh_tokens", "id", t) for t in gone)
    assert all(exists("refresh_tokens", "id", t) for t in kept)
    assert not any(exists("password_resets", "token_hash", h) for h in rgone)
    assert all(exists("password_resets", "token_hash", h) for h in rkept)


def test_consents_kept_until_3y_after_deletion(seed):
    old, recent, active, no_req = seed.user("DELETED"), seed.user("DELETED"), seed.user(), seed.user("DELETED")
    seed.deletion(old, 3 * 365 + 2)          # > 3 calendar years even across a leap day
    seed.deletion(recent, 2 * 365)
    c = {k: seed.consent(u) for k, u in {"old": old, "recent": recent, "active": active, "no_req": no_req}.items()}
    psql(f"UPDATE customer.consents SET recorded_at = now() - interval '5 years' WHERE id = {c['active']}")
    [res] = purge(seed.slot())
    assert res["counts"]["consents"] >= 1
    assert not exists("consents", "id", c["old"])
    for k in ("recent", "active", "no_req"):
        assert exists("consents", "id", c[k]), k


def test_audit_2y(seed):
    old, young = seed.audit(2 * 365 + 2), seed.audit(2 * 365 - 5)
    [res] = purge(seed.slot())
    assert res["counts"]["audit_log"] >= 1
    assert not exists("audit_log", "id", old)
    assert exists("audit_log", "id", young)


def test_future_clock_cannot_purge_young_rows(seed):
    u, d = seed.user(), seed.user("DELETED")
    seed.deletion(d, 1)
    young_t, young_r, young_c, young_a = seed.token(u, 5), seed.reset(u, 5), seed.consent(d), seed.audit(1)
    old_t = seed.token(u, 40)
    now = datetime(2100, 6, 1, 12, tzinfo=timezone.utc) + timedelta(days=random.randint(0, 20000))
    seed.slots.append(now.replace(hour=0))
    purge(now)
    assert exists("refresh_tokens", "id", young_t) and exists("password_resets", "token_hash", young_r)
    assert exists("consents", "id", young_c) and exists("audit_log", "id", young_a)
    assert not exists("refresh_tokens", "id", old_t)          # the clamp is the real now(): old rows still go


def test_dry_run_counts_deletes_nothing_claims_purge_dry_only(seed):
    u = seed.user()
    t, a = seed.token(u, 40), seed.audit(800)
    now = seed.slot()
    [res] = purge(now, dry=True)
    assert res["dry_run"] is True and res["counts"]["refresh_tokens"] >= 1 and res["counts"]["audit_log"] >= 1
    assert exists("refresh_tokens", "id", t) and exists("audit_log", "id", a)
    day = seed.slots[-1].isoformat()
    assert psql(f"SELECT string_agg(job, ',') FROM customer.job_runs WHERE run_hour = '{day}'") == "purge_dry"
    assert psql(f"SELECT action FROM customer.audit_log WHERE action LIKE 'retention.purge%' "
                f"AND entity_id = '{day[:10]}'") == "retention.purge.dry_run"
    assert purge(now, dry=True) == [{"skipped": True}]         # the dry slot runs once too
    [real] = purge(now)                                        # a real run of the same day is still free
    assert real["dry_run"] is False and not exists("refresh_tokens", "id", t)


def test_slot_runs_once_even_concurrently(seed):
    u = seed.user()
    seed.token(u, 40)
    res = purge(seed.slot(), n=2)
    assert sorted("skipped" in r for r in res) == [False, True]
    day = seed.slots[-1].isoformat()
    assert psql(f"SELECT count(*) FROM customer.job_runs WHERE run_hour = '{day}'") == "1"
    assert psql(f"SELECT count(*) FROM customer.audit_log WHERE action = 'retention.purge' "
                f"AND entity_id = '{day[:10]}'") == "1"


def test_audit_details_counts_only(seed):
    u = seed.user()
    seed.token(u, 40)
    purge(seed.slot())
    day = seed.slots[-1].isoformat()[:10]
    raw = psql(f"SELECT details::text FROM customer.audit_log WHERE action = 'retention.purge' AND entity_id = '{day}'")
    d = json.loads(raw)
    assert set(d) == {"dry_run", "as_of", "counts", "capped", "failed"}
    assert set(d["counts"]) == {"refresh_tokens", "password_resets", "consents", "audit_log"}
    assert all(isinstance(v, int) for v in d["counts"].values()) and d["failed"] == [] and d["capped"] is False
    assert not re.search(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", raw)
    assert psql(f"SELECT actor || '|' || entity FROM customer.audit_log WHERE action = 'retention.purge' "
                f"AND entity_id = '{day}'") == "system|retention"


def test_cap_sets_capped(seed):
    u = seed.user()
    ids = [seed.token(u, 40 + i) for i in range(5)]
    [res] = purge(seed.slot(), batch=2, max_batches=1)
    assert res["capped"] is True and res["counts"]["refresh_tokens"] == 2
    assert sum(exists("refresh_tokens", "id", t) for t in ids) == 3


def test_service_role_cannot_delete_young_rows_or_update(seed):
    u, d = seed.user(), seed.user("DELETED")
    seed.deletion(d, 10)
    young_c, young_dc, young_a, old_a = seed.consent(u), seed.consent(d), seed.audit(5), seed.audit(800)
    young_t = seed.token(u, 5)
    out = as_svc(f"DELETE FROM customer.consents WHERE id = {young_c}",
                 f"DELETE FROM customer.consents WHERE id = {young_dc}",
                 f"DELETE FROM customer.audit_log WHERE id = {young_a}",
                 f"DELETE FROM customer.refresh_tokens WHERE id = '{young_t}'",
                 f"UPDATE customer.consents SET purpose = 'x' WHERE id = {young_c}",
                 f"UPDATE customer.audit_log SET actor = 'x' WHERE id = {young_a}",
                 "TRUNCATE customer.audit_log",
                 f"DELETE FROM customer.audit_log WHERE id = {old_a}")
    assert out[:4] == ["DELETE 0"] * 4
    assert out[4:7] == ["InsufficientPrivilegeError"] * 3
    assert out[7] == "DELETE 1"                                # the age rule lets an old row go
    assert exists("consents", "id", young_c) and exists("consents", "id", young_dc)
    assert exists("audit_log", "id", young_a) and exists("refresh_tokens", "id", young_t)
