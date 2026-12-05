"""B5-1 emails (FR-NOTIF-001/002): one email per event in Mailpit, deduplicated by message id; the customer can
find the RETURN invoice. Needs the stack up. Each test makes its own customer and vehicle."""
import json
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from auth_helpers import GW, flush_rate_limits
from b5_helpers import mail_text, mails, run_job, wait_mails
from helpers import GATEWAY, free_sim_base, new_key, psql, rabbit_publish
from test_b4_rental import do_return, fleet_admin, make_ready, release, wait_until


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield


def test_confirmed_and_payment_emails_arrive_once_even_if_the_event_is_redelivered():
    w = make_ready()
    email, res_id = w["cust"]["email"], w["res"]["reservation_id"]
    wait_mails(email, "is confirmed")
    wait_mails(email, "Payment received")
    body = mail_text(wait_mails(email, "is confirmed")[0]["ID"])
    assert "Hello Test," in body and "Pick-up" in body and "Quezon City" in body
    mid = f"booking.confirmed:{res_id}"
    stored = psql(f"SELECT payload::text FROM notification.deliveries WHERE message_id = '{mid}'")
    assert stored, "the confirmed event was recorded"
    rabbit_publish("booking.confirmed", json.loads(stored), mid)       # the broker delivers it a second time
    time.sleep(2.5)                                                    # proves "nothing more happens"
    assert len(mails(email, "is confirmed")) == 1 and len(mails(email, "Payment received")) == 1
    assert psql(f"SELECT count(*) || '|' || min(status) FROM notification.emails WHERE message_id = '{mid}'") == "1|SENT"
    # the audit of what was mailed holds no address: only the customer id
    assert psql(f"SELECT recipient_ref FROM notification.emails WHERE message_id = '{mid}'") == w["cust"]["user_id"]


def test_late_return_receipt_names_the_return_invoice_and_the_customer_can_find_and_pay_it():
    w = make_ready()
    email = w["cust"]["email"]
    assert release(w).status_code == 200
    psql(f"UPDATE rental.rentals SET end_at = now() - interval '3 hours 30 minutes' WHERE id = '{w['rental_id']}'")
    r = do_return(w)
    assert r.status_code == 200, r.text
    inv = r.json()["return_invoice"]
    assert inv and inv["amount"] > 0
    receipt = wait_mails(email, "return receipt")
    assert len(receipt) == 1
    text = mail_text(receipt[0]["ID"])
    assert f"PHP {inv['amount']:,.2f}" in text and inv["invoice_id"] in text and "Hours late: 4" in text
    # B5 point 3: the reservation shows the id, GET /invoices/{id} the amount, checkout pays it
    res_id = w["res"]["reservation_id"]
    got = wait_until(lambda: (g := httpx.get(f"{GW}/api/v1/reservations/{res_id}", headers=w["cust"]["headers"],
                                             timeout=15).json()).get("return_invoice_id") and g, "return_invoice_id")
    assert got["return_invoice_id"] == inv["invoice_id"]
    one = httpx.get(f"{GW}/api/v1/invoices/{inv['invoice_id']}", headers=w["cust"]["headers"], timeout=15).json()
    assert one["amount"] == inv["amount"] and one["status"] == "PENDING"
    paid = httpx.post(f"{GATEWAY}/simulate/pay", timeout=15, json={
        "invoice_id": inv["invoice_id"], "amount": inv["amount"], "gatewayRef": "GW-" + uuid.uuid4().hex,
        "mode": "valid"})
    assert paid.status_code == 200, paid.text
    wait_mails(email, "Return charges received")


def test_overdue_email_goes_out_once():
    w = make_ready()
    email = w["cust"]["email"]
    assert release(w).status_code == 200
    base = free_sim_base()
    psql(f"UPDATE rental.rentals SET end_at = '{(base - timedelta(minutes=90)).isoformat()}' WHERE id = '{w['rental_id']}'")
    run_job(base, "overdue")                                       # simulated clock, like the B4 scheduler tests
    assert psql(f"SELECT status FROM rental.rentals WHERE id = '{w['rental_id']}'") == "OVERDUE"
    wait_mails(email, "overdue")
    run_job(base + timedelta(hours=1), "overdue")      # the next hour: no second event
    time.sleep(1.5)
    assert len(mails(email, "overdue")) == 1
    assert do_return(w).status_code == 200


def test_pickup_reminder_once_per_rental_with_a_simulated_clock():
    w = make_ready(start=free_sim_base(8))
    email = w["cust"]["email"]
    rid = w["rental_id"]
    now_sim = w["start"] - timedelta(hours=23, minutes=30)
    cancelled = make_ready(start=free_sim_base(8))
    assert httpx.post(f"{GW}/api/v1/reservations/{cancelled['res']['reservation_id']}/cancel",
                      headers={**cancelled["cust"]["headers"], "Idempotency-Key": new_key()}, timeout=20).status_code == 200
    wait_until(lambda: psql(f"SELECT status FROM rental.rentals WHERE id = '{cancelled['rental_id']}'") == "CANCELLED",
               "rental cancelled")
    run_job(now_sim, "reminder")
    assert psql(f"SELECT reminder_sent_at IS NOT NULL FROM rental.rentals WHERE id = '{rid}'") == "t"
    wait_mails(email, "Reminder")
    run_job(now_sim + timedelta(minutes=45), "reminder")                      # later hours: already reminded
    run_job(now_sim + timedelta(hours=5), "reminder")
    time.sleep(1.5)
    assert len(mails(email, "Reminder")) == 1
    assert psql(f"SELECT count(*) FROM rental.outbox WHERE routing_key = 'rental.pickup.reminder' "
                f"AND payload->>'rental_id' = '{rid}'") == "1"
    # a rental that is not READY (cancelled) is never reminded, even when its start falls in the window
    run_job(cancelled["start"] - timedelta(hours=23, minutes=30), "reminder")
    assert psql(f"SELECT reminder_sent_at IS NULL FROM rental.rentals WHERE id = '{cancelled['rental_id']}'") == "t"
    assert mails(cancelled["cust"]["email"], "Reminder") == []


def _new_vehicle(admin, odometer):
    plate = "N" + uuid.uuid4().hex[:8].upper()
    r = httpx.post(f"{GW}/api/v1/vehicles", headers=admin["headers"], timeout=15, json={
        "plate": plate, "vehicle_class": "ECONOMY_SEDAN", "branch": "QC", "odometer_km": odometer})
    assert r.status_code == 201, r.text
    return r.json()["id"], plate


def test_fleet_admin_gets_pms_warning_once_then_due_and_damage_alerts():
    admin = fleet_admin()
    email = admin["email"]
    vid, plate = _new_vehicle(admin, 100)
    for odo in (28500, 29000):                       # WARNING twice in the same service interval: one event
        assert httpx.patch(f"{GW}/api/v1/vehicles/{vid}", headers=admin["headers"], json={"odometer_km": odo},
                           timeout=15).status_code == 200
    wait_mails(email, f"PMS warning: {plate}")
    assert httpx.patch(f"{GW}/api/v1/vehicles/{vid}", headers=admin["headers"], json={"odometer_km": 30500},
                       timeout=15).status_code == 200
    wait_mails(email, f"PMS DUE: {plate}")
    time.sleep(1.0)
    assert len(mails(email, f"PMS warning: {plate}")) == 1
    pid = uuid.uuid4().hex[:8].upper()
    rabbit_publish("fleet.damage.reported", {"damage_report_id": str(uuid.uuid4()), "rental_id": str(uuid.uuid4()),
                                             "vehicle_id": vid, "plate": "D" + pid, "severity": "SEVERE",
                                             "return_branch": "QC"}, f"fleet.damage.reported:{uuid.uuid4()}")
    got = wait_mails(email, f"Damage reported (SEVERE): D{pid}")
    assert "Inspect it before the next rental" in mail_text(got[0]["ID"])


def test_a_malformed_event_sends_nothing_and_does_not_loop():
    """Missing customer id: recorded as a delivery, no mail, no retry storm, nothing in the DLQ."""
    mid = f"booking.confirmed:{uuid.uuid4()}"
    rabbit_publish("booking.confirmed", {"reservation_id": str(uuid.uuid4())}, mid)
    wait_until(lambda: psql(f"SELECT 1 FROM notification.deliveries WHERE message_id = '{mid}'"), "delivery recorded")
    assert psql(f"SELECT count(*) FROM notification.emails WHERE message_id = '{mid}'") == "0"
    assert psql(f"SELECT count(*) FROM notification.failures WHERE message_id = '{mid}'") == "0"


def test_two_simultaneous_deliveries_of_one_event_send_one_email():
    w = make_ready()
    email = w["cust"]["email"]
    wait_mails(email, "is confirmed")
    mid = f"booking.confirmed:{uuid.uuid4()}"
    payload = {"reservation_id": str(uuid.uuid4()), "customer_id": w["cust"]["user_id"], "vehicle_id": 1,
               "start": "2030-03-01T08:00:00+08:00", "end": "2030-03-02T08:00:00+08:00", "pickup_branch": "QC",
               "return_branch": "QC", "vehicle_class": "ECONOMY_SEDAN", "plate": "RACE01"}
    threads = [threading.Thread(target=rabbit_publish, args=("booking.confirmed", payload, mid)) for _ in range(6)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    wait_until(lambda: psql(f"SELECT status FROM notification.emails WHERE message_id = '{mid}'") == "SENT", "sent")
    time.sleep(2.0)
    assert psql(f"SELECT count(*) FROM notification.emails WHERE message_id = '{mid}'") == "1"
    assert len([m for m in mails(email, "is confirmed")]) == 2          # the real booking's mail + this one, never 7
