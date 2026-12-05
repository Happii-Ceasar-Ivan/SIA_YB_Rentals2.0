"""B4 booking: desk (branch_staff) cancel/extend, rental.released/returned consumer and the
enriched booking.confirmed event. Through the gateway :8080. Needs the stack up."""
import json
import time
import uuid
from datetime import timedelta

import httpx
import pytest

from auth_helpers import GW, customer, flush_rate_limits, staff
from helpers import GATEWAY, free_window, new_key, psql, rabbit_publish

BRANCHES = ("QC", "MKT", "NAIA")
_desks: dict = {}


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield


@pytest.fixture(scope="module")
def cust():
    flush_rate_limits()
    return customer()


def desk_of(branch):
    if branch not in _desks:
        flush_rate_limits()
        _desks[branch] = staff("branch_staff", branch)
    return _desks[branch]


def wait_for(pred, timeout=20.0, step=0.1):
    t0 = time.monotonic()
    while time.monotonic() - t0 < timeout:
        if pred():
            return True
        time.sleep(step)
    return False


def reserve(c, vehicle=None, start=None, end=None):
    if vehicle is None:
        vehicle, start, end = free_window()
    r = httpx.post(f"{GW}/api/v1/reservations", headers={**c["headers"], "Idempotency-Key": new_key()},
                   json={"vehicle_id": vehicle, "start": start.isoformat(), "end": end.isoformat()}, timeout=15)
    assert r.status_code == 201, r.text
    return r.json() | {"_end": end}


def pay(res):
    g = httpx.post(f"{GATEWAY}/simulate/pay", timeout=15, json={
        "invoice_id": res["invoice_id"], "amount": res["amount"],
        "gatewayRef": "GW-" + uuid.uuid4().hex, "mode": "valid"})
    assert g.status_code == 200, g.text


def status_of(rid):
    return psql(f"SELECT status FROM booking.reservations WHERE id = '{rid}'")


def set_status(rid, status):
    psql(f"UPDATE booking.reservations SET status = '{status}' WHERE id = '{rid}'")


def branch_of(res):
    return psql(f"SELECT branch FROM booking.vehicles WHERE id = {res['vehicle_id']}")


def other_branch(branch):
    return next(b for b in BRANCHES if b != branch)


def act(who, rid, action, **json_body):
    return httpx.post(f"{GW}/api/v1/reservations/{rid}/{action}", headers=who["headers"],
                      json=json_body or None, timeout=15)


def outbox_count(key, rid):
    return int(psql(f"SELECT count(*) FROM booking.outbox WHERE routing_key = '{key}' "
                    f"AND payload->>'reservation_id' = '{rid}'"))


def release(res, mid=None):
    rabbit_publish("rental.released", {
        "rental_id": str(uuid.uuid4()), "reservation_id": res["reservation_id"], "vehicle_id": res["vehicle_id"],
        "customer_id": "x", "odometer_km": 100, "released_at": "2030-01-01T00:00:00+00:00", "branch": "QC"},
        mid or "rental.released:" + uuid.uuid4().hex)


def give_back(res, mid=None):
    rabbit_publish("rental.returned", {
        "rental_id": str(uuid.uuid4()), "reservation_id": res["reservation_id"], "vehicle_id": res["vehicle_id"],
        "customer_id": "x", "return_branch": "QC", "odometer_km": 200,
        "returned_at": "2030-01-02T00:00:00+00:00", "hours_late": 0, "damage_severity": None},
        mid or "rental.returned:" + uuid.uuid4().hex)


# ---- desk cancel ----
def test_desk_cancels_a_paid_booking_of_its_branch(cust):
    res = reserve(cust)
    pay(res)
    rid = res["reservation_id"]
    assert wait_for(lambda: status_of(rid) == "CONFIRMED")
    desk = desk_of(branch_of(res))
    r = act(desk, rid, "cancel")
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "CANCELLED" and r.json()["cancel_reason"] == "STAFF"
    assert r.json()["previous_status"] == "CONFIRMED"
    assert psql(f"SELECT cancel_reason FROM booking.reservations WHERE id = '{rid}'") == "STAFF"
    assert outbox_count("booking.cancelled", rid) == 1
    payload = json.loads(psql(f"SELECT payload::text FROM booking.outbox WHERE routing_key = 'booking.cancelled' "
                              f"AND payload->>'reservation_id' = '{rid}'"))
    assert payload["reason"] == "STAFF" and payload["cancelled_by"] == desk["user_id"]
    assert psql(f"SELECT actor FROM booking.audit_log WHERE entity_id = '{rid}' "
                f"AND action = 'reservation.cancel'") == desk["user_id"]
    assert psql(f"SELECT details->>'on_behalf_of' FROM booking.audit_log WHERE entity_id = '{rid}' "
                f"AND action = 'reservation.cancel'") == payload["customer_id"]


def test_desk_cancels_an_unpaid_booking(cust):
    res = reserve(cust)
    desk = desk_of(branch_of(res))
    r = act(desk, res["reservation_id"], "cancel")
    assert r.status_code == 200 and r.json()["previous_status"] == "PENDING_PAYMENT"
    assert outbox_count("booking.cancelled", res["reservation_id"]) == 1


def test_desk_of_another_branch_gets_404(cust):
    res = reserve(cust)
    desk = desk_of(other_branch(branch_of(res)))
    for action, body in (("cancel", {}), ("extend", {"new_end": (res["_end"] + timedelta(days=1)).isoformat()})):
        assert act(desk, res["reservation_id"], action, **body).status_code == 404
    assert status_of(res["reservation_id"]) == "PENDING_PAYMENT"


@pytest.mark.parametrize("final", ["CANCELLED", "ACTIVE", "COMPLETED"])
def test_desk_cancel_of_a_closed_or_active_booking_is_409(cust, final):
    res = reserve(cust)
    rid = res["reservation_id"]
    desk = desk_of(branch_of(res))
    if final == "CANCELLED":
        assert act(desk, rid, "cancel").status_code == 200
    else:
        set_status(rid, final)
    r = act(desk, rid, "cancel")
    assert r.status_code == 409 and r.json()["reservation_status"] == final


def test_other_roles_stay_forbidden(cust):
    res = reserve(cust)
    flush_rate_limits()
    owner = staff("owner_admin")
    assert act(owner, res["reservation_id"], "cancel").status_code in (401, 403)


# ---- desk extend ----
def test_desk_extends_an_active_reservation(cust):
    res = reserve(cust)
    rid = res["reservation_id"]
    set_status(rid, "ACTIVE")
    desk = desk_of(branch_of(res))
    new_end = res["_end"] + timedelta(days=1)
    r = act(desk, rid, "extend", new_end=new_end.isoformat())
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "ACTIVE" and r.json()["extension_charge"] == 0
    assert psql(f"SELECT actor FROM booking.audit_log WHERE entity_id = '{rid}' "
                f"AND action = 'reservation.extend'") == desk["user_id"]
    assert outbox_count("booking.extended", rid) == 1


def test_desk_extend_overlap_is_409(cust):
    v, s, e = free_window()
    first = reserve(cust, v, s, e)
    reserve(cust, v, e + timedelta(days=1), e + timedelta(days=2))
    desk = desk_of(branch_of(first))
    r = act(desk, first["reservation_id"], "extend", new_end=(e + timedelta(days=1, hours=12)).isoformat())
    assert r.status_code == 409


def test_desk_extend_of_a_cancelled_booking_is_409(cust):
    res = reserve(cust)
    desk = desk_of(branch_of(res))
    assert act(desk, res["reservation_id"], "cancel").status_code == 200
    r = act(desk, res["reservation_id"], "extend", new_end=(res["_end"] + timedelta(days=1)).isoformat())
    assert r.status_code == 409


def test_customer_paths_unchanged(cust):
    res = reserve(cust)
    rid = res["reservation_id"]
    assert act(cust, rid, "extend", new_end=(res["_end"] + timedelta(days=1)).isoformat()).status_code == 200
    set_status(rid, "ACTIVE")
    assert act(cust, rid, "cancel").status_code == 409          # customers still cannot touch ACTIVE
    set_status(rid, "CONFIRMED")
    r = act(cust, rid, "cancel")
    assert r.status_code == 200 and r.json()["cancel_reason"] == "CUSTOMER"


# ---- rental.released / rental.returned consumer ----
def test_released_then_returned_moves_confirmed_to_active_to_completed(cust):
    res = reserve(cust)
    rid = res["reservation_id"]
    pay(res)
    assert wait_for(lambda: status_of(rid) == "CONFIRMED")
    mid = "rental.released:" + uuid.uuid4().hex
    release(res, mid)
    assert wait_for(lambda: status_of(rid) == "ACTIVE")
    release(res, mid)                      # duplicate delivery is harmless
    time.sleep(1.5)
    assert status_of(rid) == "ACTIVE"
    assert psql(f"SELECT count(*) FROM booking.audit_log WHERE entity_id = '{rid}' "
                f"AND action = 'reservation.activate'") == "1"
    give_back(res)
    assert wait_for(lambda: status_of(rid) == "COMPLETED")
    give_back(res)
    time.sleep(1.5)
    assert status_of(rid) == "COMPLETED"
    assert psql(f"SELECT count(*) FROM booking.audit_log WHERE entity_id = '{rid}' "
                f"AND action = 'reservation.complete'") == "1"
    assert psql(f"SELECT DISTINCT actor FROM booking.audit_log WHERE entity_id = '{rid}' "
                f"AND action IN ('reservation.activate','reservation.complete')") == "system"
    # the consumer emits no events of its own
    assert outbox_count("booking.activated", rid) == 0 and outbox_count("booking.completed", rid) == 0


def test_return_before_release_ends_completed(cust):
    res = reserve(cust)
    rid = res["reservation_id"]
    pay(res)
    assert wait_for(lambda: status_of(rid) == "CONFIRMED")
    give_back(res)
    assert wait_for(lambda: status_of(rid) == "COMPLETED")
    release(res)                           # the late release finds COMPLETED and does nothing
    time.sleep(1.5)
    assert status_of(rid) == "COMPLETED"


def test_released_does_not_touch_a_cancelled_booking(cust):
    res = reserve(cust)
    assert act(cust, res["reservation_id"], "cancel").status_code == 200
    release(res)
    time.sleep(1.5)
    assert status_of(res["reservation_id"]) == "CANCELLED"


# ---- enriched booking.confirmed ----
def test_booking_confirmed_carries_the_rental_fields(cust):
    res = reserve(cust)
    rid = res["reservation_id"]
    pay(res)
    assert wait_for(lambda: outbox_count("booking.confirmed", rid) == 1)
    p = json.loads(psql(f"SELECT payload::text FROM booking.outbox WHERE routing_key = 'booking.confirmed' "
                        f"AND payload->>'reservation_id' = '{rid}'"))
    assert {"reservation_id", "vehicle_id", "customer_id", "gatewayRef", "start", "end", "pickup_branch",
            "return_branch", "vehicle_class", "plate", "invoice_id", "dropoff_fee_pending"} <= set(p)
    assert p["invoice_id"] == res["invoice_id"]
    assert p["pickup_branch"] == branch_of(res) and p["return_branch"] == res["return_branch"]
    assert p["plate"] == psql(f"SELECT plate FROM booking.vehicles WHERE id = {res['vehicle_id']}")
    assert p["vehicle_class"] and p["dropoff_fee_pending"] is False
    assert p["start"] and p["end"]
