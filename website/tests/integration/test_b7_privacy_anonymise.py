"""B7-6c: after a customer deletion, booking, billing, rental and notification replace the customer id by the
placeholder (event customer.deletion.requested). Amounts, statuses, lines, payments and refunds stay as they were.

Needs the test stack (powershell -File tools\\test-stack.ps1 -Build). One customer goes through the whole flow once
(module fixture); every check looks only at that customer's own row ids."""
import time

import httpx
import pytest

from auth_helpers import GW, customer, flush_rate_limits
from helpers import psql, queue_depth
import test_b4_rental as b4
from test_b7_privacy_deletion import delete
from test_b7_privacy_export import licensed_customer

PH = "00000000-0000-0000-0000-000000000000"
NOTIFY = "http://127.0.0.1:8004"
DLQS = ["booking.customer.q.dlq", "billing.customer.q.dlq", "rental.customer.q.dlq", "notification.customer.q.dlq"]
SCHEMAS = ["booking", "billing", "rental", "notification"]


def snapshot(w: dict, uid: str, email_ids: str) -> dict:
    """Everything that must NOT change, as text (the id columns are left out)."""
    rid, inv, rental = w["res"]["reservation_id"], w["res"]["invoice_id"], w["rental_id"]
    invs = f"SELECT id FROM billing.invoices WHERE reservation_id = '{rid}'"
    return {
        "reservation": psql(f"SELECT (to_jsonb(r) - 'customer_id')::text FROM booking.reservations r WHERE id = '{rid}'"),
        "invoices": psql(f"SELECT string_agg((to_jsonb(i) - 'customer_id')::text, '|' ORDER BY id) "
                         f"FROM billing.invoices i WHERE reservation_id = '{rid}'"),
        "lines": psql(f"SELECT string_agg(to_jsonb(l)::text, '|' ORDER BY id) FROM billing.invoice_lines l "
                      f"WHERE invoice_id IN ({invs})"),
        "payments": psql(f"SELECT string_agg(to_jsonb(p)::text, '|' ORDER BY id) FROM billing.payments p "
                         f"WHERE invoice_id IN ({invs})"),
        "refunds": psql(f"SELECT string_agg(to_jsonb(f)::text, '|' ORDER BY id) FROM billing.refunds f "
                        f"WHERE invoice_id IN ({invs})"),
        "rental": psql(f"SELECT (to_jsonb(r) - 'customer_id')::text FROM rental.rentals r WHERE id = '{rental}'"),
        "emails": psql(f"SELECT string_agg((to_jsonb(e) - 'recipient_ref')::text, '|' ORDER BY id) "
                       f"FROM notification.emails e WHERE id IN ({email_ids})"),
        "invoice_id": inv,
    }


def own_email_ids(uid: str) -> str:
    return psql(f"SELECT coalesce(string_agg(id::text, ','), '') FROM notification.emails WHERE recipient_ref = '{uid}'")


def anonymised(w: dict, uid: str, email_ids: str) -> bool:
    rid, rental = w["res"]["reservation_id"], w["rental_id"]
    return (psql(f"SELECT customer_id FROM booking.reservations WHERE id = '{rid}'") == PH
            and psql(f"SELECT string_agg(DISTINCT customer_id, ',') FROM billing.invoices WHERE reservation_id = '{rid}'") == PH
            and psql(f"SELECT customer_id FROM rental.rentals WHERE id = '{rental}'") == PH
            and psql(f"SELECT count(*) FROM notification.emails WHERE id IN ({email_ids}) "
                     f"AND recipient_ref <> '{PH}'") == "0")


@pytest.fixture(scope="module")
def deleted():
    flush_rate_limits()
    c = licensed_customer()
    uid = c["user_id"]
    w = b4.make_ready(cust=c)
    assert b4.release(w).status_code == 200
    assert b4.do_return(w).status_code == 200
    rid = w["res"]["reservation_id"]
    b4.wait_until(lambda: b4.reservation_state(rid) == "COMPLETED", "reservation COMPLETED")
    # the mails of this customer are all written and sent before the deletion, or a late one would keep the id
    b4.wait_until(lambda: psql(f"SELECT count(*) FROM notification.emails WHERE recipient_ref = '{uid}' "
                               f"AND template = 'RETURN_RECEIPT' AND status = 'SENT'") == "1", "return receipt sent")
    ids = own_email_ids(uid)
    before = snapshot(w, uid, ids)
    assert before["lines"] and before["payments"], before
    r = delete(c)
    assert r.status_code == 202, r.text
    b4.wait_until(lambda: anonymised(w, uid, ids), "placeholder in all four services", timeout=30, step=0.5)
    after = snapshot(w, uid, ids)
    flush_rate_limits()
    return {"c": c, "uid": uid, "w": w, "ids": ids, "before": before, "after": after}


def test_cross_service_placeholder(deleted):
    d = deleted
    assert d["ids"], "the customer had no email rows"
    assert anonymised(d["w"], d["uid"], d["ids"])
    # nothing of this customer is left under the real id in these rows
    assert psql(f"SELECT count(*) FROM booking.reservations WHERE id = '{d['w']['res']['reservation_id']}' "
                f"AND customer_id = '{d['uid']}'") == "0"
    assert d["before"] == d["after"], {k: (d["before"][k], d["after"][k]) for k in d["before"]
                                        if d["before"][k] != d["after"][k]}


def test_audit_row_once_per_service_and_no_scope_trap(deleted):
    """The handlers never set app.customer_id, so the RESTRICTIVE scope policies let the placeholder UPDATE through
    (a failure would have ended in the DLQ and no row would carry the placeholder); each service logs one audit row."""
    uid = deleted["uid"]
    for s in SCHEMAS:
        n = psql(f"SELECT count(*) FROM {s}.audit_log WHERE action = 'privacy.anonymise' AND entity_id = '{uid}'")
        assert n == "1", (s, n)
        row = psql(f"SELECT actor || '|' || (details->>'rows') || '|' || (details->>'message_id') FROM {s}.audit_log "
                   f"WHERE action = 'privacy.anonymise' AND entity_id = '{uid}'").split("|")
        assert row[0] == "system" and int(row[1]) >= 1 and row[2] == f"customer-deletion:{uid}", (s, row)


def test_anonymise_replay_idempotent(deleted):
    d = deleted
    payload = {"event_id": f"customer-deletion:{d['uid']}", "customer_id": d["uid"], "placeholder": PH,
               "requested_at": "2030-01-01T00:00:00+00:00"}
    for _ in range(2):
        r = httpx.post(f"{NOTIFY}/internal/v1/test/publish", timeout=15, json={
            "routing_key": "customer.deletion.requested", "payload": payload,
            "message_id": f"customer-deletion:{d['uid']}"})
        assert r.status_code == 200, r.text
    b4.wait_until(lambda: all(queue_depth(f"{s}.customer.q") == 0 for s in SCHEMAS), "queues drained", timeout=15)
    time.sleep(2)                                       # let the handlers finish after the queues emptied
    assert snapshot(d["w"], d["uid"], d["ids"]) == d["before"]
    assert anonymised(d["w"], d["uid"], d["ids"])
    for s in SCHEMAS:
        assert psql(f"SELECT count(*) FROM {s}.audit_log WHERE action = 'privacy.anonymise' "
                    f"AND entity_id = '{d['uid']}'") == "1", s
    assert [queue_depth(q) for q in DLQS] == [0, 0, 0, 0]


def test_staff_views_tolerate_placeholder(deleted):
    d = deleted
    w, rid, inv = d["w"], d["w"]["res"]["reservation_id"], d["w"]["res"]["invoice_id"]
    desk = b4.desk("QC")
    plate = psql(f"SELECT plate FROM booking.vehicles WHERE id = {w['vid']}")
    r = httpx.get(f"{GW}/api/v1/branches/QC/bookings", params={"q": plate}, headers=desk["headers"], timeout=20)
    assert r.status_code == 200, r.text
    items = [i for i in r.json()["items"] if i["id"] == rid]
    assert len(items) == 1 and items[0]["customer_name"] is None
    assert httpx.get(f"{GW}/api/v1/reservations/{rid}", headers=desk["headers"], timeout=15).status_code == 200
    assert httpx.get(f"{GW}/api/v1/invoices/{inv}", headers=desk["headers"], timeout=15).status_code == 200
    r = httpx.get(f"{GW}/api/v1/rentals/{w['rental_id']}", headers=desk["headers"], timeout=15)
    assert r.status_code == 200, r.text
    r = httpx.get(f"{GW}/api/v1/rentals", params={"reservation_id": rid}, headers=desk["headers"], timeout=15)
    assert r.status_code == 200 and len(r.json()["items"]) == 1


def test_placeholder_never_owner(deleted):
    d = deleted
    other = customer()
    rid, inv = d["w"]["res"]["reservation_id"], d["w"]["res"]["invoice_id"]
    for path in (f"/api/v1/reservations/{rid}", f"/api/v1/invoices/{inv}"):
        r = httpx.get(f"{GW}{path}", headers=other["headers"], timeout=15)
        assert r.status_code in (403, 404), (path, r.status_code)
    listing = httpx.get(f"{GW}/api/v1/reservations", params={"mine": "true"}, headers=other["headers"], timeout=15)
    assert listing.status_code == 200 and rid not in listing.text


def test_dlq_queues_exist():
    for q in DLQS:
        assert queue_depth(q) == 0, q
