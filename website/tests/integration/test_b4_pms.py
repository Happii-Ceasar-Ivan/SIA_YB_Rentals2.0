"""B4 preventive maintenance and rental events in fleet (FR-MAINT-001/002, BR3). Needs the stack up.

Each test makes its own fresh vehicle (unique plate, branch QC) so seeded vehicles stay untouched.
Events from rental are simulated by publishing to exchange yb.events through the RabbitMQ API."""
import time
import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from auth_helpers import GW, flush_rate_limits, staff
from helpers import free_window, psql, rabbit_publish

FLEET = "http://127.0.0.1:8006"


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield


@pytest.fixture(scope="module")
def admin():
    flush_rate_limits()
    return staff("fleet_admin")


@pytest.fixture(scope="module")
def desk():
    flush_rate_limits()
    return staff("branch_staff", "QC")


def new_vehicle(admin, odometer=0, status="AVAILABLE", branch="QC") -> int:
    plate = "T" + uuid.uuid4().hex[:8].upper()
    r = httpx.post(f"{GW}/api/v1/vehicles", headers=admin["headers"], timeout=15, json={
        "plate": plate, "vehicle_class": "ECONOMY_SEDAN", "branch": branch,
        "odometer_km": odometer, "status": status})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def maint(admin, vid, method="GET", **body):
    return httpx.request(method, f"{GW}/api/v1/vehicles/{vid}/maintenance", headers=admin["headers"],
                         json=body if method == "POST" else None, timeout=15)


def wait_until(pred, what, timeout=10.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if pred():
            return
        time.sleep(0.2)
    raise AssertionError(f"timed out: {what}")


def fleet_row(vid) -> dict:
    status, odo, branch = psql(
        f"SELECT status, odometer_km, branch FROM fleet.vehicles WHERE id = {vid}").split("|")
    return {"status": status, "odometer_km": int(odo), "branch": branch}


def copy_status(vid) -> str:
    return psql(f"SELECT status FROM booking.vehicles WHERE id = {vid}")


def available_ids() -> set[int]:
    _, s, e = free_window()
    r = httpx.get(f"{GW}/api/v1/vehicles/availability",
                  params={"start": s.isoformat(), "end": e.isoformat(), "branch": "QC"}, timeout=15)
    assert r.status_code == 200, r.text
    return {x["id"] for x in r.json()["vehicles"]}


def due_events(vid) -> int:
    return int(psql(f"SELECT count(*) FROM fleet.outbox WHERE routing_key = 'fleet.maintenance.due' "
                    f"AND message_id LIKE 'fleet.maintenance.due:{vid}:%'"))


# ---- maintenance endpoints ----
def test_get_maintenance_shape(admin):
    vid = new_vehicle(admin, odometer=29000)
    r = maint(admin, vid)
    assert r.status_code == 200, r.text
    b = r.json()
    assert b == {"vehicle_id": vid, "odometer_km": 29000, "odometer_at_last_pms": 0, "since_pms_km": 29000,
                 "pms_status": "WARNING", "next_pms_due_at_km": 30000, "records": []}
    assert maint(admin, 999_999_999).status_code == 404


def test_vehicle_dict_has_pms_fields(admin):
    vid = new_vehicle(admin, odometer=100)
    rows = httpx.get(f"{GW}/api/v1/vehicles", headers=admin["headers"], timeout=15).json()["items"]
    v = next(x for x in rows if x["id"] == vid)
    assert v["odometer_at_last_pms"] == 0 and v["since_pms_km"] == 100 and v["pms_status"] == "OK"


def test_branch_staff_can_read_but_not_record(admin, desk):
    vid = new_vehicle(admin, odometer=500)
    assert maint(desk, vid).status_code == 200
    r = maint(desk, vid, "POST", notes="nope")
    assert r.status_code == 403
    assert maint(admin, vid).json()["records"] == []


def test_post_resets_since_pms_and_returns_vehicle_to_available(admin):
    vid = new_vehicle(admin, odometer=29000, status="MAINTENANCE")
    r = maint(admin, vid, "POST", notes="oil and filters")
    assert r.status_code == 201, r.text
    b = r.json()
    assert b["since_pms_km"] == 0 and b["pms_status"] == "OK" and b["odometer_at_last_pms"] == 29000
    assert b["next_pms_due_at_km"] == 59000
    assert len(b["records"]) == 1 and b["records"][0]["notes"] == "oil and filters"
    assert b["records"][0]["kind"] == "PMS" and b["records"][0]["odometer_km"] == 29000
    assert fleet_row(vid)["status"] == "AVAILABLE"
    wait_until(lambda: copy_status(vid) == "AVAILABLE", "booking copy AVAILABLE")
    # a later record with a higher odometer raises the odometer and comes first
    r2 = maint(admin, vid, "POST", odometer_km=29500)
    assert r2.status_code == 201, r2.text
    b2 = r2.json()
    assert b2["odometer_km"] == 29500 and b2["odometer_at_last_pms"] == 29500
    assert [x["odometer_km"] for x in b2["records"]] == [29500, 29000]


def test_post_does_not_change_a_rented_vehicle(admin):
    vid = new_vehicle(admin, odometer=1000, status="RENTED")
    r = maint(admin, vid, "POST")
    assert r.status_code == 201, r.text
    assert fleet_row(vid)["status"] == "RENTED"


def test_post_odometer_below_current_is_422(admin):
    vid = new_vehicle(admin, odometer=1000)
    r = maint(admin, vid, "POST", odometer_km=500)
    assert r.status_code == 422, r.text
    assert maint(admin, vid).json()["records"] == []


# ---- PMS blocking ----
def test_odometer_at_30000_blocks_vehicle_and_sends_due_event_once(admin):
    vid = new_vehicle(admin)
    wait_until(lambda: vid in available_ids(), "new vehicle offered")
    r = httpx.patch(f"{GW}/api/v1/vehicles/{vid}", headers=admin["headers"], json={"odometer_km": 30000}, timeout=15)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "MAINTENANCE" and r.json()["pms_status"] == "DUE"
    wait_until(lambda: copy_status(vid) == "MAINTENANCE", "booking copy MAINTENANCE")
    assert vid not in available_ids()
    assert due_events(vid) == 1
    # more kilometres while blocked do not send the event again
    httpx.patch(f"{GW}/api/v1/vehicles/{vid}", headers=admin["headers"], json={"odometer_km": 30100}, timeout=15)
    assert due_events(vid) == 1
    # putting it back in service before the PMS is recorded is refused
    r = httpx.patch(f"{GW}/api/v1/vehicles/{vid}", headers=admin["headers"], json={"status": "AVAILABLE"}, timeout=15)
    assert r.status_code == 409, r.text
    assert fleet_row(vid)["status"] == "MAINTENANCE"
    # recording the PMS releases it
    assert maint(admin, vid, "POST").status_code == 201
    wait_until(lambda: vid in available_ids(), "vehicle offered again")


def test_sweep_blocks_due_vehicle_and_is_idempotent(admin):
    vid = new_vehicle(admin, odometer=30500)   # create does not block; the sweep does
    assert fleet_row(vid)["status"] == "AVAILABLE"
    first = httpx.post(f"{FLEET}/internal/v1/pms/sweep", timeout=30)
    assert first.status_code == 200, first.text
    assert first.json()["blocked"] >= 1 and isinstance(first.json()["warning"], int)
    assert fleet_row(vid)["status"] == "MAINTENANCE"
    assert due_events(vid) == 1
    second = httpx.post(f"{FLEET}/internal/v1/pms/sweep", timeout=30)
    assert second.json()["blocked"] == 0
    assert due_events(vid) == 1


def test_internal_vehicle_read(admin):
    vid = new_vehicle(admin, odometer=29500)
    r = httpx.get(f"{FLEET}/internal/v1/vehicles/{vid}", timeout=10)
    assert r.status_code == 200 and r.json()["pms_status"] == "WARNING" and r.json()["since_pms_km"] == 29500
    assert httpx.get(f"{FLEET}/internal/v1/vehicles/999999999", timeout=10).status_code == 404
    with_identity = httpx.get(f"{FLEET}/internal/v1/vehicles/{vid}", timeout=10, headers={
        "X-User-Id": str(uuid.uuid4()), "X-User-Role": "fleet_admin"})
    assert with_identity.status_code == 403


# ---- rental events ----
def stamp(base, seconds) -> str:
    return (base + timedelta(seconds=seconds)).isoformat()


def publish(kind, vid, payload):
    rabbit_publish(f"rental.{kind}", {"rental_id": str(uuid.uuid4()), "reservation_id": str(uuid.uuid4()),
                                      "vehicle_id": vid, "customer_id": str(uuid.uuid4()), **payload},
                   message_id=f"test-{kind}-{vid}-{uuid.uuid4().hex}")


def test_rental_events_move_vehicle_and_old_duplicates_are_ignored(admin):
    vid = new_vehicle(admin, odometer=1000)
    base = datetime.now(timezone.utc)
    publish("released", vid, {"odometer_km": 1000, "released_at": stamp(base, 10), "branch": "QC"})
    wait_until(lambda: fleet_row(vid)["status"] == "RENTED", "RENTED")
    wait_until(lambda: copy_status(vid) == "RENTED", "booking copy RENTED")

    publish("overdue", vid, {"end_at": stamp(base, 5), "detected_at": stamp(base, 20)})
    wait_until(lambda: fleet_row(vid)["status"] == "OVERDUE", "OVERDUE")

    # an older released event (replayed or reordered) changes nothing
    publish("released", vid, {"odometer_km": 5000, "released_at": stamp(base, 10), "branch": "QC"})
    time.sleep(2)
    row = fleet_row(vid)
    assert row["status"] == "OVERDUE" and row["odometer_km"] == 1000

    publish("returned", vid, {"return_branch": "MKT", "odometer_km": 1200, "returned_at": stamp(base, 30),
                              "hours_late": 2, "damage_severity": None})
    wait_until(lambda: fleet_row(vid)["status"] == "AVAILABLE", "AVAILABLE after return")
    row = fleet_row(vid)
    assert row["odometer_km"] == 1200 and row["branch"] == "MKT"
    # the same return again is a harmless duplicate
    publish("returned", vid, {"return_branch": "NAIA", "odometer_km": 1300, "returned_at": stamp(base, 30),
                              "hours_late": 2, "damage_severity": None})
    time.sleep(2)
    assert fleet_row(vid) == row


def test_return_at_30010_blocks_vehicle_for_pms(admin):
    vid = new_vehicle(admin, odometer=29900)
    base = datetime.now(timezone.utc)
    publish("released", vid, {"odometer_km": 29900, "released_at": stamp(base, 1), "branch": "QC"})
    wait_until(lambda: fleet_row(vid)["status"] == "RENTED", "RENTED")
    publish("returned", vid, {"return_branch": "QC", "odometer_km": 30010, "returned_at": stamp(base, 2),
                              "hours_late": 0, "damage_severity": None})
    wait_until(lambda: fleet_row(vid)["status"] == "MAINTENANCE", "MAINTENANCE after return")
    assert fleet_row(vid)["odometer_km"] == 30010
    wait_until(lambda: due_events(vid) == 1, "due event in outbox")
    wait_until(lambda: copy_status(vid) == "MAINTENANCE", "booking copy MAINTENANCE")


def test_overdue_event_ignored_unless_rented(admin):
    vid = new_vehicle(admin, odometer=100)
    base = datetime.now(timezone.utc)
    publish("overdue", vid, {"end_at": stamp(base, 0), "detected_at": stamp(base, 1)})
    time.sleep(2)
    assert fleet_row(vid)["status"] == "AVAILABLE"
