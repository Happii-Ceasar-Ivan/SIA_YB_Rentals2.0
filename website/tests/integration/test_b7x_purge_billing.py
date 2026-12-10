"""B7X-3 (D-65, D-67): the billing retention purge of MONEY records. Needs the test stack (tools\\test-stack.ps1 -Build).

The job is driven by a short `python -c` INSIDE the billing container (real code, real billing_svc role), like
test_b7x_purge_notification.py. Invoice trees are seeded and backdated as superuser; the finally block removes
EVERYTHING created (invoices, lines, payments, refunds, job_runs, purge audit rows). A DELETE blocked by RLS removes
0 rows silently, so the tests assert counts and the exact rows that survive."""
import json
import random
import re
import subprocess
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from helpers import POC, psql

RUN = """
import asyncio, json, sys
from datetime import datetime
from shared.common import create_pool
from billing.purge import run_purge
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
            async with c.transaction():
                out.append(await c.execute(sql))
        except Exception as e:
            out.append(type(e).__name__)
    print('RESULT' + json.dumps(out))
asyncio.run(main())
"""
DELETED = "00000000-0000-0000-0000-000000000000"      # shared.privacy.DELETED_CUSTOMER_ID


def in_container(code: str, *args) -> list:
    out = subprocess.run(["docker", "compose", "exec", "-T", "billing", "python", "-c", code, *map(str, args)],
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


def ago(months):
    return f"now() - interval '{months} months'"


class Seed:
    def __init__(self):
        self.invoices: list[str] = []
        self.slots: list[datetime] = []

    def tree(self, months, status="PAID", payment=None, refund=None, customer=None, lines=True) -> str:
        """An invoice created `months` ago. payment: months ago of its payment. refund: (status, requested, completed)."""
        inv, tag = str(uuid.uuid4()), uuid.uuid4().hex[:10]
        self.invoices.append(inv)
        paid = ago(months) if status in ("PAID", "REFUNDED") else "NULL"
        sql = (f"INSERT INTO billing.invoices (id, reservation_id, amount, status, created_at, paid_at, customer_id) "
               f"VALUES ('{inv}', '{uuid.uuid4()}', 100, '{status}', {ago(months)}, {paid}, '{customer or 'b7x-test'}');")
        if lines:
            sql += (f"INSERT INTO billing.invoice_lines (invoice_id, code, unit_amount, amount, created_at) "
                    f"VALUES ('{inv}', 'RENTAL', 100, 100, {ago(months)});"
                    f"INSERT INTO billing.invoice_lines (invoice_id, code, amount, waives_line_id, created_at) "
                    f"SELECT '{inv}', 'WAIVER', -10, id, {ago(months)} FROM billing.invoice_lines "
                    f"WHERE invoice_id = '{inv}' AND code = 'RENTAL';")
        if payment is not None or refund:
            sql += (f"INSERT INTO billing.payments (invoice_id, gateway_ref, amount, provider, received_at) "
                    f"VALUES ('{inv}', 'b7x-{tag}', 100, 'test', {ago(payment if payment is not None else months)});")
        if refund:
            st, req, done = refund
            sql += (f"INSERT INTO billing.refunds (invoice_id, payment_gateway_ref, amount, reason, status, refund_ref, "
                    f"requested_at, completed_at) VALUES ('{inv}', 'b7x-{tag}', 100, 'CANCELLED', '{st}', "
                    f"{'NULL' if st == 'PENDING' else repr('rf-' + tag)}, {ago(req)}, {ago(done) if done else 'NULL'});")
        psql(sql)
        return inv

    def slot(self) -> datetime:
        now = far_day()
        self.slots.append(now.replace(hour=0, minute=0, second=0, microsecond=0))
        return now

    def cleanup(self) -> None:
        if self.invoices:
            ids = ",".join(f"'{i}'" for i in self.invoices)
            psql(f"DELETE FROM billing.refunds WHERE invoice_id IN ({ids}); "
                 f"DELETE FROM billing.payments WHERE invoice_id IN ({ids}); "
                 f"DELETE FROM billing.invoice_lines WHERE invoice_id IN ({ids}); "
                 f"DELETE FROM billing.invoices WHERE id IN ({ids})")
        for s in self.slots:
            psql(f"DELETE FROM billing.job_runs WHERE run_hour = '{s.isoformat()}'; "
                 f"DELETE FROM billing.audit_log WHERE action LIKE 'retention.purge%' "
                 f"AND entity_id = '{s.date().isoformat()}'")
        psql("DELETE FROM billing.audit_log WHERE action = 'b7x.test'")


@pytest.fixture
def seed():
    s = Seed()
    try:
        yield s
    finally:
        s.cleanup()


def n(table: str, inv: str) -> int:
    col = "id" if table == "invoices" else "invoice_id"
    return int(psql(f"SELECT count(*) FROM billing.{table} WHERE {col} = '{inv}'"))


def tree_counts(inv: str) -> tuple:
    return tuple(n(t, inv) for t in ("invoices", "invoice_lines", "payments", "refunds"))


FULL = (1, 2, 1, 1)


def test_old_invoice_tree_purged_in_fk_order(seed):
    inv = seed.tree(48, payment=48, refund=("REFUNDED", 47, 47))
    assert tree_counts(inv) == FULL
    [res] = purge(seed.slot())
    assert res["dry_run"] is False and res["failed"] == []
    assert tree_counts(inv) == (0, 0, 0, 0)
    c = res["counts"]
    assert c["invoices"] >= 1 and c["invoice_lines"] >= 2 and c["payments"] >= 1 and c["refunds"] >= 1


def test_invoice_4y_with_refund_2y_kept(seed):
    inv = seed.tree(48, payment=48, refund=("REFUNDED", 24, 24))
    purge(seed.slot())
    assert tree_counts(inv) == FULL


def test_placeholder_customer_invoice_under_3y_kept(seed):
    young, old = seed.tree(30, customer=DELETED), seed.tree(40, customer=DELETED)
    purge(seed.slot())
    assert tree_counts(young) == (1, 2, 0, 0)
    assert tree_counts(old) == (0, 0, 0, 0)               # no special case: 3 years like every invoice


def test_pending_invoice_and_pending_refund_kept(seed):
    pend = seed.tree(48, status="PENDING")
    pend_refund = seed.tree(48, payment=48, refund=("PENDING", 48, None))
    purge(seed.slot())
    assert tree_counts(pend) == (1, 2, 0, 0)
    assert tree_counts(pend_refund) == FULL


def test_run_succeeds_when_some_invoices_blocked(seed):
    old1, old2 = seed.tree(45, payment=45), seed.tree(50, status="VOID")
    young = seed.tree(10, payment=10)
    blocked = seed.tree(48, payment=2)                    # old invoice, young payment: blocked
    [res] = purge(seed.slot())
    assert res["failed"] == [] and res["capped"] is False
    assert tree_counts(old1) == (0, 0, 0, 0) and tree_counts(old2) == (0, 0, 0, 0)
    assert tree_counts(young) == (1, 2, 1, 0)
    assert tree_counts(blocked) == (1, 2, 1, 0)


def test_small_batches_cap(seed):
    a, b, c = seed.tree(48), seed.tree(48), seed.tree(48)
    [res] = purge(seed.slot(), batch=1, max_batches=1)
    assert res["failed"] == [] and res["capped"] is True and res["counts"]["invoices"] == 1


def test_dry_run_counts_deletes_nothing_claims_purge_dry_only(seed):
    inv = seed.tree(48, payment=48, refund=("REFUNDED", 47, 47))
    old_audit = psql("INSERT INTO billing.audit_log (occurred_at, actor, action, entity, entity_id) "
                     "VALUES (now() - interval '800 days', 'test', 'b7x.test', 'test', 'x') RETURNING id")
    now = seed.slot()
    [res] = purge(now, dry=True)
    c = res["counts"]
    assert res["dry_run"] is True
    assert c["invoices"] >= 1 and c["invoice_lines"] >= 2 and c["payments"] >= 1 and c["refunds"] >= 1 and c["audit_log"] >= 1
    assert tree_counts(inv) == FULL
    assert psql(f"SELECT count(*) FROM billing.audit_log WHERE id = {old_audit.splitlines()[0]}") == "1"
    day = seed.slots[-1].isoformat()
    assert psql(f"SELECT string_agg(job, ',') FROM billing.job_runs WHERE run_hour = '{day}'") == "purge_dry"
    assert purge(now, dry=True) == [{"skipped": True}]
    [real] = purge(now)
    assert real["dry_run"] is False and tree_counts(inv) == (0, 0, 0, 0)
    assert psql(f"SELECT count(*) FROM billing.audit_log WHERE action = 'b7x.test'") == "0"   # 2y audit rule


def test_future_clock_cannot_purge_young_rows(seed):
    young, old = seed.tree(10, payment=10), seed.tree(48)
    now = datetime(2100, 6, 1, 12, tzinfo=timezone.utc) + timedelta(days=random.randint(0, 20000))
    seed.slots.append(now.replace(hour=0))
    purge(now)
    assert tree_counts(young) == (1, 2, 1, 0)
    assert tree_counts(old) == (0, 0, 0, 0)               # the clamp is the real now(): old rows still go


def test_audit_details_counts_only(seed):
    seed.tree(48, payment=48)
    purge(seed.slot())
    day = seed.slots[-1].isoformat()[:10]
    raw = psql(f"SELECT details::text FROM billing.audit_log WHERE action = 'retention.purge' AND entity_id = '{day}'")
    d = json.loads(raw)
    assert set(d) == {"dry_run", "as_of", "counts", "capped", "failed"}
    assert set(d["counts"]) == {"invoice_lines", "refunds", "payments", "invoices", "audit_log"}
    assert all(isinstance(v, int) for v in d["counts"].values()) and d["failed"] == [] and d["capped"] is False
    assert not re.search(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", raw)
    assert "amount" not in raw and "customer" not in raw


def test_slot_runs_once_even_concurrently(seed):
    seed.tree(48)
    res = purge(seed.slot(), n=2)
    assert sorted("skipped" in r for r in res) == [False, True]


def test_billing_svc_delete_of_young_rows_removes_zero_and_update_denied(seed):
    inv = seed.tree(10, payment=10, refund=("REFUNDED", 9, 9))
    old = seed.tree(48, payment=48)
    young_audit = psql("INSERT INTO billing.audit_log (actor, action, entity, entity_id) "
                       "VALUES ('test', 'b7x.test', 'test', 'y') RETURNING id").splitlines()[0]
    out = as_svc(f"DELETE FROM billing.invoice_lines WHERE invoice_id = '{inv}'",
                 f"DELETE FROM billing.refunds WHERE invoice_id = '{inv}'",
                 f"DELETE FROM billing.payments WHERE invoice_id = '{inv}'",
                 f"DELETE FROM billing.invoices WHERE id = '{inv}'",
                 f"DELETE FROM billing.audit_log WHERE id = {young_audit}",
                 f"UPDATE billing.payments SET amount = 1 WHERE invoice_id = '{inv}'",
                 f"UPDATE billing.invoice_lines SET amount = 1 WHERE invoice_id = '{inv}'",
                 "TRUNCATE billing.payments",
                 "DELETE FROM billing.outbox WHERE published_at IS NULL",
                 # an old PAID invoice with children: blocked by the FK, not by RLS (children first)
                 f"DELETE FROM billing.payments WHERE invoice_id = '{old}'")
    assert out[:5] == ["DELETE 0"] * 5
    assert out[5] == "InsufficientPrivilegeError" and out[6] == "InsufficientPrivilegeError"   # payments, lines
    assert out[7] == "InsufficientPrivilegeError"         # TRUNCATE
    assert out[8] == "DELETE 0"                           # outbox: unpublished rows stay (B6-7b rule unchanged)
    assert out[9] == "DELETE 1"
    assert tree_counts(inv) == FULL
