"""B7X-3 (D-65, D-67): the audit_log retention purge of booking, fleet and reporting. Needs the test stack (powershell -File tools\\test-stack.ps1 -Build).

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

RUN = '''
import asyncio, json, sys
from datetime import datetime
from shared.common import create_pool
from {svc}.purge import run_purge
async def main():
    now, dry, n, batch, mb = sys.argv[1], sys.argv[2] == '1', int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])
    pool = await create_pool()
    r = await asyncio.gather(*[run_purge(pool, datetime.fromisoformat(now), dry, batch, mb) for _ in range(n)])
    await pool.close()
    print('RESULT' + json.dumps(r))
asyncio.run(main())
'''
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


def in_container(svc: str, code: str, *args) -> list:
    out = subprocess.run(["docker", "compose", "exec", "-T", svc, "python", "-c", code.replace("{svc}", svc), *map(str, args)],
                         cwd=POC, capture_output=True, text=True)
    assert out.returncode == 0, out.stderr[-2000:]
    line = [ln for ln in out.stdout.splitlines() if ln.startswith("RESULT")][-1]
    return json.loads(line[len("RESULT"):])


def purge(svc, now, dry=False, n=1, batch=500, max_batches=20) -> list[dict]:
    return in_container(svc, RUN, now.isoformat(), 1 if dry else 0, n, batch, max_batches)


def as_svc(svc, *sqls) -> list:
    return in_container(svc, SQL_AS_SVC, json.dumps(list(sqls)))


def far_day() -> datetime:
    return datetime(2200, 1, 1, tzinfo=timezone.utc) + timedelta(days=random.randint(0, 60000), hours=13)



SCHEMAS = ["booking", "fleet", "reporting"]


class Seed:
    def __init__(self, s: str):
        self.s = s
        self.slots: list[datetime] = []

    def audit(self, days_ago) -> int:
        return int(psql(f"INSERT INTO {self.s}.audit_log (occurred_at, actor, action, entity, entity_id) "
                        f"VALUES (now() - interval '{days_ago} days', 'test', 'b7x.test', 'test', 'b7x-{uuid.uuid4().hex[:8]}') "
                        f"RETURNING id").splitlines()[0])

    def slot(self) -> datetime:
        now = far_day()
        self.slots.append(now.replace(hour=0, minute=0, second=0, microsecond=0))
        return now

    def exists(self, rid) -> bool:
        return psql(f"SELECT count(*) FROM {self.s}.audit_log WHERE id = {rid}") == "1"

    def cleanup(self) -> None:
        psql(f"DELETE FROM {self.s}.audit_log WHERE action = 'b7x.test'")
        for sl in self.slots:
            psql(f"DELETE FROM {self.s}.job_runs WHERE run_hour = '{sl.isoformat()}'; "
                 f"DELETE FROM {self.s}.audit_log WHERE action LIKE 'retention.purge%' "
                 f"AND entity_id = '{sl.date().isoformat()}'")


@pytest.fixture(params=SCHEMAS)
def seed(request):
    s = Seed(request.param)
    try:
        yield s
    finally:
        s.cleanup()


def test_audit_2y(seed):
    old, young = seed.audit(3 * 365), seed.audit(23 * 30)
    [res] = purge(seed.s, seed.slot())
    assert res["dry_run"] is False and res["counts"]["audit_log"] >= 1
    assert not seed.exists(old) and seed.exists(young)


def test_dry_run_counts_deletes_nothing(seed):
    a = seed.audit(800)
    now = seed.slot()
    [res] = purge(seed.s, now, dry=True)
    assert res["dry_run"] is True and res["counts"]["audit_log"] >= 1 and seed.exists(a)
    day = seed.slots[-1].isoformat()
    assert psql(f"SELECT string_agg(job, ',') FROM {seed.s}.job_runs WHERE run_hour = '{day}'") == "purge_dry"
    assert purge(seed.s, now, dry=True) == [{"skipped": True}]
    [real] = purge(seed.s, now)
    assert real["dry_run"] is False and not seed.exists(a)


def test_future_clock_cannot_purge_young_row(seed):
    young, old = seed.audit(1), seed.audit(800)
    now = datetime(2100, 6, 1, 12, tzinfo=timezone.utc) + timedelta(days=random.randint(0, 20000))
    seed.slots.append(now.replace(hour=0))
    purge(seed.s, now)
    assert seed.exists(young) and not seed.exists(old)


def test_audit_details_counts_only(seed):
    seed.audit(800)
    purge(seed.s, seed.slot())
    day = seed.slots[-1].isoformat()[:10]
    raw = psql(f"SELECT details::text FROM {seed.s}.audit_log WHERE action = 'retention.purge' AND entity_id = '{day}'")
    d = json.loads(raw)
    assert set(d) == {"dry_run", "as_of", "counts", "capped", "failed"} and set(d["counts"]) == {"audit_log"}
    assert isinstance(d["counts"]["audit_log"], int) and d["failed"] == [] and d["capped"] is False
    assert not re.search(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", raw)


def test_slot_runs_once_even_concurrently(seed):
    seed.audit(800)
    res = purge(seed.s, seed.slot(), n=2)
    assert sorted("skipped" in r for r in res) == [False, True]
    day = seed.slots[-1].isoformat()
    assert psql(f"SELECT count(*) FROM {seed.s}.job_runs WHERE run_hour = '{day}'") == "1"
    assert psql(f"SELECT count(*) FROM {seed.s}.audit_log WHERE action = 'retention.purge' "
                f"AND entity_id = '{day[:10]}'") == "1"


def test_service_role_cannot_delete_young_rows_or_update(seed):
    young, old = seed.audit(5), seed.audit(800)
    out = as_svc(seed.s, f"DELETE FROM {seed.s}.audit_log WHERE id = {young}",
                 f"UPDATE {seed.s}.audit_log SET actor = 'x' WHERE id = {young}",
                 f"TRUNCATE {seed.s}.audit_log",
                 f"DELETE FROM {seed.s}.audit_log WHERE id = {old}")
    assert out == ["DELETE 0", "InsufficientPrivilegeError", "InsufficientPrivilegeError", "DELETE 1"]
    assert seed.exists(young)
