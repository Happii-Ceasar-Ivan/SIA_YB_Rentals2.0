"""B2 through the gateway: rate card and branches (fleet service), server quote with
return_branch (BR8, D-27), BR7 status filter, reservation lifecycle (list, cancel,
extend, hold expiry, D-28) and fleet_admin vehicle endpoints. Needs the stack up."""
import time
import uuid
from datetime import timedelta

import httpx
import pytest

from auth_helpers import GW, customer, flush_rate_limits, staff
from helpers import BOOKING, free_window, new_key, psql


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield


@pytest.fixture(scope="module")
def cust():
    flush_rate_limits()
    return customer()


@pytest.fixture(scope="module")
def fleet_admin():
    flush_rate_limits()
    return staff("fleet_admin")


def reserve(c, v, s, e, **extra):
    return httpx.post(f"{GW}/api/v1/reservations", headers={**c["headers"], "Idempotency-Key": new_key()},
                      json={"vehicle_id": v, "start": s.isoformat(), "end": e.isoformat(), **extra}, timeout=15)


def wait_copy(vid: int, status: str, timeout: float = 10.0) -> None:
    """D-26: booking's read copy follows fleet through fleet.vehicle.upserted (async)."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if psql(f"SELECT status FROM booking.vehicles WHERE id = {vid}") == status:
            return
        time.sleep(0.1)
    raise AssertionError(f"booking copy of vehicle {vid} never reached {status}")


def window_body(v, s, e, **extra):
    return {"vehicle_id": v, "start": s.isoformat(), "end": e.isoformat(), **extra}


# ---- fleet service: public reads ----
def test_rates_shape_and_br2_ladder():
    r = httpx.get(f"{GW}/api/v1/rates")
    assert r.status_code == 200
    body = r.json()
    assert body["currency"] == "PHP"
    rates = {c["vehicle_class"]: c for c in body["classes"]}
    assert {k: (v["daily_rate"], v["overdue_hourly_rate"]) for k, v in rates.items()} == {
        "ECONOMY_SEDAN": (1500, 150), "FAMILY_SUV": (2500, 300), "PREMIUM_VAN": (3500, 450)}
    for c in body["classes"]:
        assert c["rates"]                                                # B7: a rate per branch
        assert c["overdue_ladder"] == [{"hours": h, "total": h * c["overdue_hourly_rate"]} for h in range(1, 7)]
        assert c["model"] and c["seats"] > 0 and c["transmissions"]
    pairs = {frozenset((f["from"], f["to"])) for f in body["dropoff_fees"]}
    assert pairs == {frozenset(p) for p in (("QC", "MKT"), ("QC", "NAIA"), ("MKT", "NAIA"))}
    assert all(f["fee"] is None for f in body["dropoff_fees"])          # D-23: amounts OPEN


def test_branches_are_codes_with_details():
    r = httpx.get(f"{GW}/api/v1/branches")
    assert r.status_code == 200
    assert [b["code"] for b in r.json()] == ["QC", "MKT", "NAIA"]
    for b in r.json():
        assert set(b) == {"code", "name", "address", "district", "hours", "phone", "lat", "lng"}


def test_availability_filters_by_branch_code():
    v, s, e = free_window()
    r = httpx.get(f"{GW}/api/v1/vehicles/availability",
                  params={"start": s.isoformat(), "end": e.isoformat(), "branch": "MKT"})
    assert r.status_code == 200 and r.json()["count"] > 0
    assert {x["branch"] for x in r.json()["vehicles"]} == {"MKT"}


# ---- quotes (BR8) ----
def test_quote_same_branch_and_cross_branch():
    v, s, e = free_window(days=2)
    branch = psql(f"SELECT branch FROM booking.vehicles WHERE id = {v}")
    other = next(b for b in ("QC", "MKT", "NAIA") if b != branch)
    same = httpx.post(f"{GW}/api/v1/quotes", json=window_body(v, s, e))
    assert same.status_code == 200, same.text
    q = same.json()
    assert q["return_branch"] == branch and len(q["lines"]) == 1 and q["dropoff_fee_pending"] is False
    cross = httpx.post(f"{GW}/api/v1/quotes", json=window_body(v, s, e, return_branch=other)).json()
    assert cross["lines"][1] == {"code": "DROPOFF", "from": branch, "to": other, "amount": None}
    assert cross["amount"] == q["amount"] and cross["dropoff_fee_pending"] is True


@pytest.mark.parametrize("bad", ["Makati", "qc", "PASIG", ""])
def test_quote_and_reservation_refuse_unknown_return_branch(cust, bad):
    v, s, e = free_window()
    assert httpx.post(f"{GW}/api/v1/quotes", json=window_body(v, s, e, return_branch=bad)).status_code == 422
    assert reserve(cust, v, s, e, return_branch=bad).status_code == 422


def test_reservation_amount_equals_quote_and_stores_return_branch(cust):
    v, s, e = free_window(days=2)
    branch = psql(f"SELECT branch FROM booking.vehicles WHERE id = {v}")
    other = next(b for b in ("QC", "MKT", "NAIA") if b != branch)
    q = httpx.post(f"{GW}/api/v1/quotes", json=window_body(v, s, e, return_branch=other)).json()
    r = reserve(cust, v, s, e, return_branch=other)
    assert r.status_code == 201, r.text
    res = r.json()
    assert res["amount"] == q["amount"] and res["lines"] == q["lines"]
    assert res["return_branch"] == other and res["pickup_branch"] == branch and res["dropoff_fee_pending"] is True
    assert res["hold_expires_at"]
    d = httpx.get(f"{GW}/api/v1/reservations/{res['reservation_id']}", headers=cust["headers"]).json()
    assert d["return_branch"] == other and d["branch"] == branch and d["dropoff_fee_pending"] is True
    assert d["hold_expires_at"] and d["cancel_reason"] is None and "invoice_id" in d


def test_reservation_default_return_branch_is_pickup(cust):
    v, s, e = free_window()
    res = reserve(cust, v, s, e).json()
    assert res["return_branch"] == res["pickup_branch"] and res["dropoff_fee_pending"] is False


# ---- BR7 ----
@pytest.mark.parametrize("status", ["MAINTENANCE", "OVERDUE", "RETIRED"])
def test_vehicle_not_offered_quoted_or_booked_when_out_of_service(cust, fleet_admin, status):
    v, s, e = free_window()
    rng = {"start": s.isoformat(), "end": e.isoformat()}
    try:
        p = httpx.patch(f"{GW}/api/v1/vehicles/{v}", headers=fleet_admin["headers"], json={"status": status})
        assert p.status_code == 200 and p.json()["status"] == status, p.text
        wait_copy(v, status)
        ids = [x["id"] for x in httpx.get(f"{GW}/api/v1/vehicles/availability", params=rng).json()["vehicles"]]
        assert v not in ids
        assert httpx.post(f"{GW}/api/v1/quotes", json=window_body(v, s, e)).status_code == 409
        assert reserve(cust, v, s, e).status_code == 409
    finally:
        r = httpx.patch(f"{GW}/api/v1/vehicles/{v}", headers=fleet_admin["headers"], json={"status": "AVAILABLE"})
        assert r.status_code == 200, r.text
        wait_copy(v, "AVAILABLE")
    ids = [x["id"] for x in httpx.get(f"{GW}/api/v1/vehicles/availability", params=rng).json()["vehicles"]]
    assert v in ids


# ---- lifecycle ----
def test_my_reservations_lists_only_mine(cust):
    other = customer()
    v, s, e = free_window()
    mine = reserve(cust, v, s, e).json()["reservation_id"]
    v2, s2, e2 = free_window()
    theirs = reserve(other, v2, s2, e2).json()["reservation_id"]
    r = httpx.get(f"{GW}/api/v1/reservations", params={"mine": "true"}, headers=cust["headers"])
    assert r.status_code == 200
    ids = {x["id"] for x in r.json()["items"]}
    assert mine in ids and theirs not in ids
    assert all(x["customer_id"] == cust["user_id"] for x in r.json()["items"])


def test_cancel_frees_the_vehicle_and_second_cancel_409(cust):
    v, s, e = free_window()
    rid = reserve(cust, v, s, e).json()["reservation_id"]
    r = httpx.post(f"{GW}/api/v1/reservations/{rid}/cancel", headers=cust["headers"])
    assert r.status_code == 200, r.text
    assert r.json() | {} == {"reservation_id": rid, "status": "CANCELLED", "cancel_reason": "CUSTOMER",
                             "previous_status": "PENDING_PAYMENT", "cancellation_fee": 0,
                             "cancellation_fee_status": "OPEN"}
    again = httpx.post(f"{GW}/api/v1/reservations/{rid}/cancel", headers=cust["headers"])
    assert again.status_code == 409
    assert reserve(cust, v, s, e).status_code == 201          # same window is free again
    assert psql(f"SELECT count(*) FROM booking.audit_log WHERE action = 'reservation.cancel' "
                f"AND entity_id = '{rid}'") == "1"


def test_cancel_or_extend_someone_elses_reservation_404(cust):
    other = customer()
    v, s, e = free_window()
    rid = reserve(other, v, s, e).json()["reservation_id"]
    assert httpx.post(f"{GW}/api/v1/reservations/{rid}/cancel", headers=cust["headers"]).status_code == 404
    assert httpx.post(f"{GW}/api/v1/reservations/{rid}/extend", headers=cust["headers"],
                      json={"new_end": (e + timedelta(days=1)).isoformat()}).status_code == 404
    assert psql(f"SELECT status FROM booking.reservations WHERE id = '{rid}'") == "PENDING_PAYMENT"


def test_cancel_unknown_id_404_and_other_staff_roles_403(cust):
    """B4: a desk agent (branch_staff) may now cancel for a customer of their branch, so an unknown id is 404
    for them too (no existence leak); the roles that still may not cancel (fleet_admin) get 403."""
    assert httpx.post(f"{GW}/api/v1/reservations/{uuid.uuid4()}/cancel",
                      headers=cust["headers"]).status_code == 404
    desk = staff("branch_staff")
    assert httpx.post(f"{GW}/api/v1/reservations/{uuid.uuid4()}/cancel",
                      headers=desk["headers"]).status_code == 404
    admin = staff("fleet_admin")
    assert httpx.post(f"{GW}/api/v1/reservations/{uuid.uuid4()}/cancel",
                      headers=admin["headers"]).status_code == 403


def test_extend_ok_then_into_overlap_409(cust):
    v, s, e = free_window(days=2)
    rid = reserve(cust, v, s, e).json()["reservation_id"]
    # A second booking right after the first: [e+2d, e+4d)
    assert reserve(cust, v, e + timedelta(days=2), e + timedelta(days=4)).status_code == 201
    ok = httpx.post(f"{GW}/api/v1/reservations/{rid}/extend", headers=cust["headers"],
                    json={"new_end": (e + timedelta(days=1)).isoformat()})
    assert ok.status_code == 200, ok.text
    assert ok.json()["extension_charge"] == 0 and ok.json()["extension_charge_status"] == "OPEN"
    clash = httpx.post(f"{GW}/api/v1/reservations/{rid}/extend", headers=cust["headers"],
                       json={"new_end": (e + timedelta(days=3)).isoformat()})
    assert clash.status_code == 409, clash.text
    stored = psql(f"SELECT end_at = '{(e + timedelta(days=1)).isoformat()}'::timestamptz "
                  f"FROM booking.reservations WHERE id = '{rid}'")
    assert stored == "t"                                    # the failed extend changed nothing
    earlier = httpx.post(f"{GW}/api/v1/reservations/{rid}/extend", headers=cust["headers"],
                         json={"new_end": s.isoformat()})
    assert earlier.status_code == 422


def test_extend_cancelled_reservation_409(cust):
    v, s, e = free_window()
    rid = reserve(cust, v, s, e).json()["reservation_id"]
    httpx.post(f"{GW}/api/v1/reservations/{rid}/cancel", headers=cust["headers"])
    r = httpx.post(f"{GW}/api/v1/reservations/{rid}/extend", headers=cust["headers"],
                   json={"new_end": (e + timedelta(days=1)).isoformat()})
    assert r.status_code == 409


def test_expired_hold_frees_the_vehicle(cust):
    v, s, e = free_window()
    rid = reserve(cust, v, s, e).json()["reservation_id"]
    assert reserve(cust, v, s, e).status_code == 409                 # held
    psql(f"UPDATE booking.reservations SET created_at = now() - interval '16 minutes' WHERE id = '{rid}'")
    r = httpx.post(f"{BOOKING}/internal/v1/holds/sweep")
    assert r.status_code == 200 and r.json()["expired"] >= 1
    assert psql(f"SELECT status || '/' || cancel_reason FROM booking.reservations WHERE id = '{rid}'") == \
        "CANCELLED/HOLD_EXPIRED"
    assert reserve(cust, v, s, e).status_code == 201                 # vehicle free again


def test_fresh_hold_is_not_expired(cust):
    v, s, e = free_window()
    rid = reserve(cust, v, s, e).json()["reservation_id"]
    httpx.post(f"{BOOKING}/internal/v1/holds/sweep")
    assert psql(f"SELECT status FROM booking.reservations WHERE id = '{rid}'") == "PENDING_PAYMENT"


def test_hold_sweep_not_reachable_through_gateway():
    assert httpx.post(f"{GW}/internal/v1/holds/sweep").status_code == 404
    assert httpx.post(f"{GW}/api/v1/internal/v1/holds/sweep").status_code == 404


# ---- vehicles (FR-FLEET-001/002) ----
def test_vehicle_roles(cust, fleet_admin):
    assert httpx.get(f"{GW}/api/v1/vehicles", headers=cust["headers"]).status_code == 403
    assert httpx.get(f"{GW}/api/v1/vehicles").status_code == 401
    it = staff("it_admin")
    assert httpx.get(f"{GW}/api/v1/vehicles", headers=it["headers"]).status_code == 403
    desk = staff("branch_staff")
    r = httpx.get(f"{GW}/api/v1/vehicles", params={"branch": "QC"}, headers=desk["headers"])
    assert r.status_code == 200 and {v["branch"] for v in r.json()["items"]} == {"QC"}
    body = {"plate": "T-" + uuid.uuid4().hex[:8].upper(), "vehicle_class": "FAMILY_SUV", "branch": "MKT"}
    assert httpx.post(f"{GW}/api/v1/vehicles", headers=desk["headers"], json=body).status_code == 403
    assert httpx.patch(f"{GW}/api/v1/vehicles/1", headers=desk["headers"], json={"status": "MAINTENANCE"}
                       ).status_code == 403
    assert httpx.patch(f"{GW}/api/v1/vehicles/1", headers=cust["headers"], json={"status": "MAINTENANCE"}
                       ).status_code == 403


def test_fleet_admin_creates_moves_and_retires_a_vehicle(fleet_admin):
    h = fleet_admin["headers"]
    body = {"plate": "T-" + uuid.uuid4().hex[:8].upper(), "vehicle_class": "FAMILY_SUV", "branch": "MKT",
            "odometer_km": 1000}
    r = httpx.post(f"{GW}/api/v1/vehicles", headers=h, json=body)
    assert r.status_code == 201, r.text
    vid = r.json()["id"]
    try:
        assert httpx.post(f"{GW}/api/v1/vehicles", headers=h, json=body).status_code == 409   # same plate
        moved = httpx.patch(f"{GW}/api/v1/vehicles/{vid}", headers=h, json={"branch": "NAIA", "odometer_km": 1200})
        assert moved.status_code == 200 and moved.json()["branch"] == "NAIA"
        back = httpx.patch(f"{GW}/api/v1/vehicles/{vid}", headers=h, json={"odometer_km": 900})
        assert back.status_code == 422                                                       # backwards
        assert httpx.patch(f"{GW}/api/v1/vehicles/{vid}", headers=h, json={"branch": "Makati"}).status_code == 422
        assert httpx.patch(f"{GW}/api/v1/vehicles/{vid}", headers=h, json={}).status_code == 422
        assert httpx.patch(f"{GW}/api/v1/vehicles/999999", headers=h, json={"status": "RETIRED"}).status_code == 404
        assert psql(f"SELECT count(*) FROM fleet.audit_log WHERE entity = 'vehicle' "
                    f"AND entity_id = '{vid}'") == "2"
    finally:
        # Retire it (FR-FLEET-002) so the test vehicle is never offered.
        r = httpx.patch(f"{GW}/api/v1/vehicles/{vid}", headers=h, json={"status": "RETIRED"})
        assert r.status_code == 200 and r.json()["status"] == "RETIRED"


@pytest.mark.parametrize("path", ["/api/v1/vehicles/abc", "/api/v1/vehicles/1%2F..", "/api/v1/vehicles/-1"])
def test_bad_vehicle_paths_404(fleet_admin, path):
    assert httpx.patch(GW + path, headers=fleet_admin["headers"], json={"status": "RETIRED"}).status_code == 404


def test_new_fleet_vehicle_reaches_booking_copy_and_is_bookable(cust, fleet_admin):
    """D-26: fleet is the master; the event creates booking's copy with the same id."""
    h = fleet_admin["headers"]
    plate = "S-" + uuid.uuid4().hex[:8].upper()
    r = httpx.post(f"{GW}/api/v1/vehicles", headers=h,
                   json={"plate": plate, "vehicle_class": "PREMIUM_VAN", "branch": "NAIA"})
    assert r.status_code == 201, r.text
    vid = r.json()["id"]
    try:
        wait_copy(vid, "AVAILABLE")
        assert psql(f"SELECT plate || '/' || branch FROM booking.vehicles WHERE id = {vid}") == f"{plate}/NAIA"
        _, s, e = free_window()
        q = httpx.post(f"{GW}/api/v1/quotes", json=window_body(vid, s, e))
        assert q.status_code == 200 and q.json()["lines"][0]["unit_amount"] == 4200.0
        assert reserve(cust, vid, s, e).status_code == 201
    finally:
        assert httpx.patch(f"{GW}/api/v1/vehicles/{vid}", headers=h, json={"status": "RETIRED"}).status_code == 200
        wait_copy(vid, "RETIRED")


def test_older_vehicle_event_never_overwrites_newer_copy():
    """Out-of-order or replayed events: the version check keeps the newest state."""
    from helpers import rabbit_publish
    row = psql("SELECT id || '|' || plate || '|' || vehicle_class || '|' || branch || '|' || odometer_km "
               "|| '|' || status || '|' || version FROM booking.vehicles WHERE id = 1").split("|")
    stale = {"id": 1, "plate": row[1], "vehicle_class": row[2], "branch": row[3], "odometer_km": int(row[4]),
             "status": "MAINTENANCE", "version": int(row[6]) - 1}
    rabbit_publish("fleet.vehicle.upserted", stale, message_id=f"test-stale-{uuid.uuid4().hex}")
    time.sleep(1.0)
    assert psql("SELECT status || '/' || version FROM booking.vehicles WHERE id = 1") == f"{row[5]}/{row[6]}"
