"""B6-7b (D-43) pure checks: the RETURN_REMINDER email and the return_reminder job's decision per invoice
status (with a fake connection: no database, no broker), plus the outbox cleanup SQL."""
import asyncio
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "services"))
sys.path.insert(0, str(ROOT))

import pytest  # noqa: E402
from notification import templates  # noqa: E402
from rental import jobs  # noqa: E402
from shared import outbox  # noqa: E402

CUST = "11111111-1111-4111-8111-111111111111"
RES = "6c0e1f2a-0000-4000-8000-000000000001"
INV = "9d9d9d9d-0000-4000-8000-0000000000aa"
REMINDER = {"rental_id": "r-1", "reservation_id": RES, "customer_id": CUST, "return_invoice_id": INV,
            "amount": 1234.5, "returned_at": "2030-05-01T00:00:00+00:00"}


def test_return_reminder_email_has_invoice_amount_and_pay_link():
    mails = templates.render("rental.return.reminder", REMINDER, site="https://yb.example/")
    assert len(mails) == 1
    m = mails[0]
    assert (m.template, m.audience) == ("RETURN_REMINDER", "customer")
    assert INV in m.body and "PHP 1,234.50" in m.body and "Sign in at https://yb.example to pay it" in m.body
    assert "\n" not in m.subject and RES[:8].upper() in m.subject
    # subject avoids words other mails are searched by (pickup "Reminder", "overdue", receipts)
    assert all(w not in m.subject for w in ("Reminder", "overdue", "receipt", "received"))
    assert "our website" in templates.render("rental.return.reminder", REMINDER)[0].body


def test_return_reminder_email_needs_its_fields_and_is_one_line_sanitised():
    for k in ("customer_id", "reservation_id", "return_invoice_id", "amount"):
        assert templates.render("rental.return.reminder", {**REMINDER, k: None}) == []
    evil = templates.render("rental.return.reminder", {**REMINDER, "return_invoice_id": "x\r\nBcc: a@b.c"})[0]
    assert "\r" not in evil.body and "x Bcc: a@b.c" in evil.body
    assert templates.render("rental.return.reminder", {**REMINDER, "amount": "not-a-number"}) == []


class FakePool:
    """Answers the job's candidate SELECT with `rows`; records the per-row claims, stamps and outbox INSERTs.
    (Changed with B6 review M4: the job now takes a pool and uses one short transaction per rental.)"""
    def __init__(self, rows):
        self.rows, self.stamped, self.outbox, self.taken = rows, [], [], set()

    async def fetch(self, sql, *args):
        assert "return_reminder_sent_at IS NULL" in sql and "FOR UPDATE" not in sql   # no row locks while billing is called
        return self.rows

    def acquire(self):
        pool = self

        class Ctx:
            async def __aenter__(self_):
                return pool

            async def __aexit__(self_, *a):
                return False
        return Ctx()

    def transaction(self):
        return self.acquire()

    async def fetchval(self, sql, *args):
        assert "FOR UPDATE SKIP LOCKED" in sql and "return_reminder_sent_at IS NULL" in sql
        return None if args[0] in self.taken else args[0]

    async def execute(self, sql, *args):
        if sql.startswith("UPDATE rental.rentals"):
            self.stamped.append(args[0])
        elif "rental.outbox" in sql:
            self.outbox.append(args)
        else:
            raise AssertionError(sql)


def _row():
    return {"id": uuid.uuid4(), "reservation_id": uuid.uuid4(), "customer_id": CUST,
            "return_invoice_id": uuid.uuid4(), "returned_at": datetime(2030, 5, 1, tzinfo=timezone.utc)}


def _run(rows, answers):
    async def status(inv_id):
        a = answers[inv_id]
        if isinstance(a, Exception):
            raise a
        return a
    conn = FakePool(rows)
    res = asyncio.run(jobs.mark_return_reminders(conn, datetime(2030, 5, 3, tzinfo=timezone.utc), status))
    return conn, res


def test_only_a_pending_return_invoice_is_reminded_with_billings_current_amount():
    rows = [_row() for _ in range(6)]
    ans = {str(rows[0]["return_invoice_id"]): {"status": "PENDING", "kind": "RETURN", "amount": 300.0},
           str(rows[1]["return_invoice_id"]): {"status": "PAID", "kind": "RETURN", "amount": 300.0},
           str(rows[2]["return_invoice_id"]): {"status": "VOID", "kind": "RETURN", "amount": 0.0},
           str(rows[3]["return_invoice_id"]): {"status": "REFUNDED", "kind": "RETURN", "amount": 300.0},
           str(rows[4]["return_invoice_id"]): None,                                         # 404 in billing
           str(rows[5]["return_invoice_id"]): {"status": "PENDING", "kind": "RESERVATION", "amount": 9.0}}
    conn, res = _run(rows, ans)
    assert res == {"reminded": 1, "skipped": 5, "failed": 0}
    assert sorted(map(str, conn.stamped)) == sorted(str(r["id"]) for r in rows)   # every one handled once
    assert len(conn.outbox) == 1
    rk, payload, _headers, mid = conn.outbox[0]
    assert rk == "rental.return.reminder" and mid == f"return-reminder:{rows[0]['return_invoice_id']}"
    import json
    p = json.loads(payload)
    assert set(p) == {"rental_id", "reservation_id", "customer_id", "return_invoice_id", "amount", "returned_at"}
    assert p["amount"] == 300.0


def test_one_billing_failure_does_not_block_the_others_and_is_left_unstamped():
    rows = [_row() for _ in range(3)]
    ok = {"status": "PENDING", "kind": "RETURN", "amount": 300.0}
    conn, res = _run(rows, {str(rows[0]["return_invoice_id"]): ok,
                            str(rows[1]["return_invoice_id"]): RuntimeError("billing 500"),
                            str(rows[2]["return_invoice_id"]): ok})
    assert res == {"reminded": 2, "skipped": 0, "failed": 1}
    assert sorted(map(str, conn.stamped)) == sorted(str(rows[i]["id"]) for i in (0, 2))   # the failed one retried later
    assert len(conn.outbox) == 2


def test_billing_down_ends_the_hour_early_after_five_failures_in_a_row():
    rows = [_row() for _ in range(9)]
    conn, res = _run(rows, {str(r["return_invoice_id"]): RuntimeError("down") for r in rows})
    assert res == {"reminded": 0, "skipped": 0, "failed": jobs.RETURN_REMINDER_STOP_AFTER}
    assert conn.stamped == [] and conn.outbox == []


def test_a_rental_stamped_by_someone_else_meanwhile_is_not_sent_twice():
    rows = [_row()]
    conn = FakePool(rows)
    conn.taken.add(rows[0]["id"])
    async def status(_):
        return {"status": "PENDING", "kind": "RETURN", "amount": 300.0}
    res = asyncio.run(jobs.mark_return_reminders(conn, datetime(2030, 5, 3, tzinfo=timezone.utc), status))
    assert res == {"reminded": 0, "skipped": 0, "failed": 0} and conn.outbox == [] and conn.stamped == []


def test_return_reminder_is_a_job_and_runs_last():
    assert jobs.JOBS[-1] == "return_reminder" and set(jobs.JOBS) == {"overdue", "pms", "reminder", "return_reminder"}


def test_outbox_cleanup_sql_only_touches_published_rows_and_known_schemas():
    sql = outbox.cleanup_sql("booking")
    assert "published_at IS NOT NULL" in sql and "LIMIT $2" in sql and sql.lstrip().startswith("DELETE FROM booking.outbox")
    with pytest.raises(ValueError):
        outbox.cleanup_sql("notification")      # no relay, no cleanup (nothing is written there; customer got a relay in B6)
    assert outbox.retention_seconds() == 7 * 86400 or "OUTBOX_RETENTION_DAYS" in __import__("os").environ
    assert sorted(outbox.LOCK_IDS.values()) == sorted(set(outbox.LOCK_IDS.values()))
