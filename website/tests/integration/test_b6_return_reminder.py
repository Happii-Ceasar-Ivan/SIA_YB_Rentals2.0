"""B6-7b (D-43): one reminder email per unpaid RETURN invoice, 24 h after the return, through the rental job
`return_reminder` (simulated clock: POST rental /internal/v1/jobs/run?only=return_reminder).

Timing: the return happens now (the desk endpoint stamps the real clock), then the test moves the rental's
`returned_at` to a free far-future instant (helpers.free_sim_base) so the hours are deterministic and the real
scheduler never sees it. Note: the first simulated run also handles every older unpaid test return still
waiting (their real 2026 returns are "more than 24 h ago" for a 2036 clock); that is expected and harmless.
Needs the test stack up."""
import json
import threading
import time
import uuid
from datetime import timedelta
from decimal import Decimal

import httpx
import pytest

from auth_helpers import GW, flush_rate_limits
from b5_helpers import mail_text, mails, run_job, wait_mails
from helpers import ENV, GATEWAY, free_sim_base, psql
from test_b4_rental import do_return, make_ready, owner, release, wait_until
from test_b5_reporting import dash_numbers

SUBJECT = "Payment due"
JOB = "return_reminder"


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield


def returned_unpaid(late="3 hours 30 minutes") -> tuple[dict, dict]:
    """A rental returned late (so billing issues a RETURN invoice), moved to a free simulated instant."""
    w = make_ready()
    assert release(w).status_code == 200
    psql(f"UPDATE rental.rentals SET end_at = now() - interval '{late}' WHERE id = '{w['rental_id']}'")
    r = do_return(w)
    assert r.status_code == 200, r.text
    inv = r.json()["return_invoice"]
    assert inv and inv["amount"] > 0 and inv["status"] == "PENDING"
    base = free_sim_base()
    psql(f"UPDATE rental.rentals SET returned_at = '{base.isoformat()}' WHERE id = '{w['rental_id']}'")
    w["base"] = base
    return w, inv


def stamped(w) -> bool:
    return psql(f"SELECT return_reminder_sent_at IS NOT NULL FROM rental.rentals WHERE id = '{w['rental_id']}'") == "t"


def outbox_rows(inv) -> int:
    return int(psql(f"SELECT count(*) FROM rental.outbox WHERE message_id = 'return-reminder:{inv['invoice_id']}'"))


def test_one_reminder_24h_after_the_return_with_invoice_amount_and_pay_link_and_reports_unchanged():
    w, inv = returned_unpaid()
    email, base = w["cust"]["email"], w["base"]
    # (6) the dashboard counts it as an outstanding return charge (reporting is filled from events)
    wait_until(lambda: psql(f"SELECT status FROM reporting.return_invoices WHERE invoice_id = '{inv['invoice_id']}'")
               == "OPEN", "reporting has the open RETURN invoice", timeout=30)
    # (1) 23 h after the return: nothing yet
    run_job(base + timedelta(hours=23, minutes=10), JOB)
    assert not stamped(w) and outbox_rows(inv) == 0
    before = dash_numbers()
    # 25 h after the return: exactly one
    run_job(base + timedelta(hours=25, minutes=5), JOB)
    assert stamped(w) and outbox_rows(inv) == 1
    got = wait_mails(email, SUBJECT)
    # (2) the same instant from two simulated schedulers at once, then later hours: still one
    t = [threading.Thread(target=run_job, args=(base + timedelta(hours=26, minutes=1), JOB)) for _ in range(2)]
    [x.start() for x in t]
    [x.join() for x in t]
    run_job(base + timedelta(hours=26, minutes=1), JOB)
    run_job(base + timedelta(hours=30), JOB)
    time.sleep(2.5)
    assert len(mails(email, SUBJECT)) == 1 and outbox_rows(inv) == 1 and len(got) == 1
    assert psql(f"SELECT count(*) || '|' || min(status) FROM notification.emails "
                f"WHERE message_id = 'return-reminder:{inv['invoice_id']}'") == "1|SENT"
    # (5) the mail names the invoice, the amount and where to pay; no licence, mobile or address
    text = mail_text(got[0]["ID"])
    assert inv["invoice_id"] in text and f"PHP {inv['amount']:,.2f}" in text
    assert f"Sign in at {ENV['SITE_ORIGIN'].rstrip('/')} to pay it" in text
    assert "09171234567" not in text and "N01-" not in text and "licence" not in text.lower()
    payload = json.loads(psql(f"SELECT payload::text FROM rental.outbox "
                              f"WHERE message_id = 'return-reminder:{inv['invoice_id']}'"))
    assert set(payload) == {"rental_id", "reservation_id", "customer_id", "return_invoice_id", "amount", "returned_at"}
    assert payload["amount"] == inv["amount"] and payload["return_invoice_id"] == inv["invoice_id"]
    # (6) the reminder changes no report number; the invoice stays outstanding until it is paid
    assert dash_numbers()["outstanding_n"] == before["outstanding_n"]
    assert psql(f"SELECT status FROM reporting.return_invoices WHERE invoice_id = '{inv['invoice_id']}'") == "OPEN"
    paid = httpx.post(f"{GATEWAY}/simulate/pay", timeout=15, json={
        "invoice_id": inv["invoice_id"], "amount": inv["amount"], "gatewayRef": "GW-" + uuid.uuid4().hex,
        "mode": "valid"})
    assert paid.status_code == 200, paid.text
    wait_until(lambda: dash_numbers()["outstanding_n"] == before["outstanding_n"] - 1, "outstanding drops once paid",
               timeout=30)
    assert Decimal(str(dash_numbers()["outstanding_amt"])) == before["outstanding_amt"] - Decimal(str(inv["amount"]))


def test_paid_and_void_return_invoices_get_no_reminder_but_are_marked_handled():
    def pay(w, inv):
        g = httpx.post(f"{GATEWAY}/simulate/pay", timeout=15, json={
            "invoice_id": inv["invoice_id"], "amount": inv["amount"], "gatewayRef": "GW-" + uuid.uuid4().hex,
            "mode": "valid"})
        assert g.status_code == 200, g.text
        wait_until(lambda: psql(f"SELECT status FROM billing.invoices WHERE id = '{inv['invoice_id']}'") == "PAID",
                   "return invoice PAID")

    def waive(w, inv):                                                   # one PENALTY line, fully waived -> VOID
        wv = httpx.post(f"{GW}/api/v1/invoices/{inv['invoice_id']}/waivers", headers=owner()["headers"], timeout=15,
                        json={"line_id": inv["lines"][0]["id"], "reason": "Road closed by flooding"})
        assert wv.status_code == 200 and wv.json()["status"] == "VOID", wv.text

    done = []
    for late, settle in (("3 hours 30 minutes", pay), ("30 minutes", waive)):
        w, inv = returned_unpaid(late=late)
        settle(w, inv)
        run_job(w["base"] + timedelta(hours=25, minutes=5), JOB)       # each case right after its free window
        assert stamped(w), "handled: never asked again"
        assert outbox_rows(inv) == 0
        done.append(w)
    time.sleep(2.5)
    for w in done:
        assert mails(w["cust"]["email"], SUBJECT) == []


def test_scheduler_stopped_for_days_catches_up_with_one_reminder():
    w, inv = returned_unpaid()
    base = w["base"]
    run_job(base + timedelta(hours=1, minutes=5), JOB)                     # alive just after the return
    assert not stamped(w)
    # ... then "down" for five days: the next run does every missed hour once, and reminds once
    later = base + timedelta(days=5, minutes=5)
    done = run_job(later, JOB)
    assert done == {JOB: 119}, done                                        # hours base+2h .. base+120h
    lo, hi = base + timedelta(hours=1), base + timedelta(days=5)
    assert psql(f"SELECT count(*) || '|' || count(DISTINCT run_hour) FROM rental.job_runs WHERE job = '{JOB}' "
                f"AND run_hour > '{lo.isoformat()}' AND run_hour <= '{hi.isoformat()}'") == "119|119"
    assert outbox_rows(inv) == 1
    wait_mails(w["cust"]["email"], SUBJECT)
    assert run_job(later, JOB) == {JOB: 0}
    time.sleep(2.5)
    assert len(mails(w["cust"]["email"], SUBJECT)) == 1
