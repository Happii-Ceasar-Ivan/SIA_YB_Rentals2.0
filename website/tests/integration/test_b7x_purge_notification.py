"""B7X-3 (D-65, D-67): the notification retention purge. Needs the test stack (powershell -File tools\\test-stack.ps1 -Build).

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
from notification.purge import run_purge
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
    out = subprocess.run(["docker", "compose", "exec", "-T", "notification", "python", "-c", code, *map(str, args)],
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



DELETED = "00000000-0000-0000-0000-000000000000"      # shared.privacy.DELETED_CUSTOMER_ID


class Seed:
    def __init__(self):
        self.marks: list[str] = []
        self.slots: list[datetime] = []

    def _mark(self) -> str:
        m = f"b7x-test-{uuid.uuid4().hex[:10]}"
        self.marks.append(m)
        return m

    def email(self, months_ago, ref="b7x-ref", sent_months_ago="same") -> int:
        m = self._mark()
        sent = months_ago if sent_months_ago == "same" else sent_months_ago
        sent_sql = "NULL" if sent is None else f"now() - interval '{sent} months'"
        status = "PENDING" if sent is None else "SENT"
        return int(psql(f"INSERT INTO notification.emails (message_id, template, recipient_ref, status, created_at, sent_at) "
                        f"VALUES ('{m}', 'BOOKING_CONFIRMED', '{ref}', '{status}', now() - interval '{months_ago} months', {sent_sql}) "
                        f"RETURNING id").splitlines()[0])

    def delivery(self, months_ago) -> int:
        m = self._mark()
        return int(psql(f"INSERT INTO notification.deliveries (message_id, routing_key, payload, delivered_at) "
                        f"VALUES ('{m}', 'b7x.test', '{{}}', now() - interval '{months_ago} months') RETURNING id").splitlines()[0])

    def audit(self, days_ago) -> int:
        m = self._mark()
        return int(psql(f"INSERT INTO notification.audit_log (occurred_at, actor, action, entity, entity_id) "
                        f"VALUES (now() - interval '{days_ago} days', 'test', 'b7x.test', 'test', '{m}') "
                        f"RETURNING id").splitlines()[0])

    def slot(self) -> datetime:
        now = far_day()
        self.slots.append(now.replace(hour=0, minute=0, second=0, microsecond=0))
        return now

    def cleanup(self) -> None:
        ms = ",".join(f"'{m}'" for m in self.marks) or "NULL"
        psql(f"DELETE FROM notification.emails WHERE message_id IN ({ms}); "
             f"DELETE FROM notification.deliveries WHERE message_id IN ({ms}); "
             f"DELETE FROM notification.audit_log WHERE action = 'b7x.test'")
        for s in self.slots:
            psql(f"DELETE FROM notification.job_runs WHERE run_hour = '{s.isoformat()}'; "
                 f"DELETE FROM notification.audit_log WHERE action LIKE 'retention.purge%' "
                 f"AND entity_id = '{s.date().isoformat()}'")


@pytest.fixture
def seed():
    s = Seed()
    try:
        yield s
    finally:
        s.cleanup()


def exists(table: str, rid) -> bool:
    return psql(f"SELECT count(*) FROM notification.{table} WHERE id = {rid}") == "1"


def test_emails_and_deliveries_1y(seed):
    e_old, e_pending_old, e_young = seed.email(13), seed.email(13, sent_months_ago=None), seed.email(11)
    e_mixed = seed.email(13, sent_months_ago=11)                       # sent recently: stays
    e_ph_young = seed.email(0, ref=DELETED)                            # placeholder recipient, young: stays
    d_old, d_young = seed.delivery(13), seed.delivery(11)
    [res] = purge(seed.slot())
    assert res["dry_run"] is False and res["counts"]["emails"] >= 2 and res["counts"]["deliveries"] >= 1
    assert not any(exists("emails", i) for i in (e_old, e_pending_old))
    assert all(exists("emails", i) for i in (e_young, e_mixed, e_ph_young))
    assert not exists("deliveries", d_old) and exists("deliveries", d_young)


def test_audit_2y(seed):
    old, young = seed.audit(2 * 365 + 2), seed.audit(2 * 365 - 5)
    [res] = purge(seed.slot())
    assert res["counts"]["audit_log"] >= 1
    assert not exists("audit_log", old) and exists("audit_log", young)


def test_future_clock_cannot_purge_young_rows(seed):
    e, d, a = seed.email(2), seed.delivery(2), seed.audit(1)
    old = seed.email(14)
    now = datetime(2100, 6, 1, 12, tzinfo=timezone.utc) + timedelta(days=random.randint(0, 20000))
    seed.slots.append(now.replace(hour=0))
    purge(now)
    assert exists("emails", e) and exists("deliveries", d) and exists("audit_log", a)
    assert not exists("emails", old)                                   # the clamp is the real now(): old rows still go


def test_dry_run_counts_deletes_nothing_claims_purge_dry_only(seed):
    e, d, a = seed.email(14), seed.delivery(14), seed.audit(800)
    now = seed.slot()
    [res] = purge(now, dry=True)
    assert res["dry_run"] is True and all(res["counts"][k] >= 1 for k in ("emails", "deliveries", "audit_log"))
    assert exists("emails", e) and exists("deliveries", d) and exists("audit_log", a)
    day = seed.slots[-1].isoformat()
    assert psql(f"SELECT string_agg(job, ',') FROM notification.job_runs WHERE run_hour = '{day}'") == "purge_dry"
    assert purge(now, dry=True) == [{"skipped": True}]
    [real] = purge(now)
    assert real["dry_run"] is False and not exists("emails", e)


def test_slot_runs_once_even_concurrently(seed):
    seed.email(14)
    res = purge(seed.slot(), n=2)
    assert sorted("skipped" in r for r in res) == [False, True]
    day = seed.slots[-1].isoformat()
    assert psql(f"SELECT count(*) FROM notification.job_runs WHERE run_hour = '{day}'") == "1"
    assert psql(f"SELECT count(*) FROM notification.audit_log WHERE action = 'retention.purge' "
                f"AND entity_id = '{day[:10]}'") == "1"


def test_audit_details_counts_only(seed):
    seed.email(14)
    purge(seed.slot())
    day = seed.slots[-1].isoformat()[:10]
    raw = psql(f"SELECT details::text FROM notification.audit_log WHERE action = 'retention.purge' AND entity_id = '{day}'")
    d = json.loads(raw)
    assert set(d) == {"dry_run", "as_of", "counts", "capped", "failed"}
    assert set(d["counts"]) == {"emails", "deliveries", "audit_log"}
    assert all(isinstance(v, int) for v in d["counts"].values()) and d["failed"] == [] and d["capped"] is False
    assert not re.search(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", raw)


def test_service_role_cannot_delete_young_rows_or_update(seed):
    e, d, a, old_a = seed.email(2), seed.delivery(2), seed.audit(5), seed.audit(800)
    out = as_svc(f"DELETE FROM notification.emails WHERE id = {e}",
                 f"DELETE FROM notification.deliveries WHERE id = {d}",
                 f"DELETE FROM notification.audit_log WHERE id = {a}",
                 f"UPDATE notification.deliveries SET routing_key = 'x' WHERE id = {d}",
                 f"UPDATE notification.audit_log SET actor = 'x' WHERE id = {a}",
                 "TRUNCATE notification.audit_log",
                 "DELETE FROM notification.failures WHERE id = -1",
                 f"DELETE FROM notification.audit_log WHERE id = {old_a}")
    assert out[:3] == ["DELETE 0"] * 3
    assert out[3:6] == ["InsufficientPrivilegeError"] * 3
    assert out[6] == "InsufficientPrivilegeError"                      # failures: no DELETE grant
    assert out[7] == "DELETE 1"
    assert exists("emails", e) and exists("deliveries", d) and exists("audit_log", a)
