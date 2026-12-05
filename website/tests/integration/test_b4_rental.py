"""B4 rentals: release and return rules, penalty and drop-off money path, photos, damage, desk board,
overdue scheduler catch-up (FR-RENT-001..004, FR-PAY-004, FR-DMG-001, NFR-REL-002). Needs the stack up.

Every test works on its own fresh vehicle (unique plate), so the seeded vehicles stay untouched and the
scheduler's hourly runs never meet a test rental (all test rentals end in 2030+ unless a test moves them)."""
import json
import subprocess
import threading
import time
import uuid
from datetime import date, datetime, timedelta, timezone

import httpx
import pytest

from auth_helpers import GW, customer, flush_rate_limits, staff
from helpers import POC, GATEWAY, free_sim_base, new_key, psql

RENTAL = "http://127.0.0.1:8007"
FLEET = "http://127.0.0.1:8006"
MINIO_PNG = b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + b"\x00" * 17
PH = timezone(timedelta(hours=8))
ANGLES = ["FRONT", "REAR", "LEFT", "RIGHT"]


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield


_cache: dict = {}


TOKEN_MAX_AGE_S = 600      # access tokens live 15 min; the full run is 28 min and B5 modules reuse these accounts


def cached(name, make):
    hit = _cache.get(name)
    if hit is None or time.monotonic() - hit[0] > TOKEN_MAX_AGE_S:
        flush_rate_limits()
        _cache[name] = (time.monotonic(), make())
    return _cache[name][1]


def owner():
    return cached("owner", lambda: staff("owner_admin"))


def fleet_admin():
    return cached("fleet_admin", lambda: staff("fleet_admin"))


def desk(branch="QC"):
    return cached(f"desk-{branch}", lambda: staff("branch_staff", branch))


def wait_until(pred, what, timeout=20.0, step=0.25):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        val = pred()
        if val:
            return val
        time.sleep(step)
    raise AssertionError(f"timed out: {what}")


def upload_png(p: dict) -> None:
    fields = dict(p["fields"])
    fields["Content-Type"] = "image/png"
    r = httpx.post(p["url"], data=fields, files={"file": ("x", MINIO_PNG + uuid.uuid4().bytes, "image/png")},
                   timeout=15)
    assert r.status_code in (200, 204), r.text


def verified_customer() -> dict:
    """A customer whose licence the QC desk has VERIFIED (expiry 2040, so it covers 2030 rentals)."""
    def make():
        c = customer()
        p = httpx.post(f"{GW}/api/v1/uploads/presigned-url", json={"kind": "licence", "content_type": "image/png"},
                       headers=c["headers"], timeout=15).json()
        upload_png(p)
        number = f"N01-{uuid.uuid4().int % 100:02d}-{uuid.uuid4().int % 1000000:06d}"
        lic = httpx.post(f"{GW}/api/v1/licences", headers=c["headers"], timeout=15,
                         json={"number": number, "expiry": "2040-01-01", "image_key": p["key"]})
        assert lic.status_code == 201, lic.text
        v = httpx.post(f"{GW}/api/v1/licences/{lic.json()['id']}/verify", headers=desk("QC")["headers"],
                       json={"decision": "VERIFIED"}, timeout=15)
        assert v.status_code == 200, v.text
        return c
    return make()


def fresh_vehicle(branch="QC", klass="ECONOMY_SEDAN", odometer=1000) -> int:
    admin = fleet_admin()
    r = httpx.post(f"{GW}/api/v1/vehicles", headers=admin["headers"], timeout=15, json={
        "plate": "R" + uuid.uuid4().hex[:8].upper(), "vehicle_class": klass, "branch": branch,
        "odometer_km": odometer})
    assert r.status_code == 201, r.text
    vid = r.json()["id"]
    wait_until(lambda: psql(f"SELECT 1 FROM booking.vehicles WHERE id = {vid}"), "booking vehicle copy")
    return vid


def fleet_state(vid) -> dict:
    return httpx.get(f"{FLEET}/internal/v1/vehicles/{vid}", timeout=10).json()


def reservation_state(res_id) -> str:
    return psql(f"SELECT status FROM booking.reservations WHERE id = '{res_id}'")


def make_ready(branch="QC", return_branch=None, klass="ECONOMY_SEDAN", cust=None, days=3, paid=True,
               start=None) -> dict:
    """A paid booking and its READY rental (created by the booking.confirmed event)."""
    cust = cust or verified_customer()
    vid = fresh_vehicle(branch, klass)
    start = start or datetime(2030, 1, 1, 8, tzinfo=PH) + timedelta(days=int(uuid.uuid4().int % 700) * 4)
    body = {"vehicle_id": vid, "start": start.isoformat(), "end": (start + timedelta(days=days)).isoformat()}
    if return_branch:
        body["return_branch"] = return_branch
    r = httpx.post(f"{GW}/api/v1/reservations", headers={**cust["headers"], "Idempotency-Key": new_key()},
                   json=body, timeout=20)
    assert r.status_code == 201, r.text
    res = r.json()
    if paid:
        g = httpx.post(f"{GATEWAY}/simulate/pay", timeout=15, json={
            "invoice_id": res["invoice_id"], "amount": res["amount"], "gatewayRef": "GW-" + uuid.uuid4().hex,
            "mode": "valid"})
        assert g.status_code == 200, g.text
        rid = wait_until(lambda: psql(f"SELECT id FROM rental.rentals WHERE reservation_id = '{res['reservation_id']}'"),
                         "rental created from booking.confirmed")
    else:
        rid = None
    return {"cust": cust, "vid": vid, "res": res, "rental_id": rid, "branch": branch,
            "start": start, "end": start + timedelta(days=days)}


def photos_for(w, who, angles=ANGLES) -> list[dict]:
    out = []
    for a in angles:
        p = httpx.post(f"{GW}/api/v1/rentals/{w['rental_id']}/photos/presigned-url",
                       json={"content_type": "image/png"}, headers=who["headers"], timeout=15)
        assert p.status_code == 200, p.text
        p = p.json()
        upload_png(p)
        out.append({"angle": a, "key": p["key"]})
    return out


def release(w, who=None, body=None, key=None, photos=None):
    who = who or desk(w["branch"])
    body = body or {"odometer_km": 1000, "fuel": "FULL", "photos": photos if photos is not None else photos_for(w, who)}
    headers = dict(who["headers"])
    if key is not False:
        headers["Idempotency-Key"] = key or new_key()
    return httpx.post(f"{GW}/api/v1/rentals/{w['rental_id']}/release", headers=headers, json=body, timeout=30)


def do_return(w, who=None, body=None, key=None, **kw):
    branch = kw.pop("return_branch", w["branch"])
    who = who or desk(branch)
    body = body or {"odometer_km": kw.pop("odometer_km", 1250), "fuel": kw.pop("fuel", "HALF"),
                    "return_branch": branch, "photos": kw.pop("photos", None) or photos_for(w, who), **kw}
    headers = dict(who["headers"])
    if key is not False:
        headers["Idempotency-Key"] = key or new_key()
    return httpx.post(f"{GW}/api/v1/rentals/{w['rental_id']}/return", headers=headers, json=body, timeout=30)


def outbox_count(routing_key, rental_id) -> int:
    return int(psql(f"SELECT count(*) FROM rental.outbox WHERE routing_key = '{routing_key}' "
                    f"AND payload->>'rental_id' = '{rental_id}'"))


def codes(resp) -> list[str]:
    return [e["code"] for e in resp.json()["errors"]]


# ---- FR-RENT-001: release ---------------------------------------------------------------------
def test_rental_is_created_when_the_booking_is_paid():
    w = make_ready()
    r = psql(f"SELECT status || '|' || pickup_branch || '|' || planned_return_branch FROM rental.rentals "
             f"WHERE id = '{w['rental_id']}'")
    assert r == "READY|QC|QC"
    detail = httpx.get(f"{GW}/api/v1/rentals/{w['rental_id']}", headers=desk("QC")["headers"], timeout=15).json()
    assert detail["status"] == "READY" and detail["plate"] and detail["invoice_id"] == w["res"]["invoice_id"]


def test_release_happy_path_effects_and_idempotency():
    w = make_ready()
    who = desk("QC")
    body = {"odometer_km": 1000, "fuel": "FULL", "photos": photos_for(w, who)}
    key = new_key()
    r = release(w, who, body, key)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "RELEASED" and r.json()["photos"] == 4
    # same key + same body: the stored response, flagged as a replay; no second event
    again = release(w, who, body, key)
    assert again.status_code == 200 and again.headers.get("Idempotent-Replay") == "true"
    assert again.json() == r.json()
    assert outbox_count("rental.released", w["rental_id"]) == 1
    # same key, different body
    other = dict(body, odometer_km=1001)
    assert release(w, who, other, key).status_code == 422
    # another key: the rental is out already
    second = release(w, who, body, new_key())
    assert second.status_code == 409 and second.json()["rental_status"] == "RELEASED"
    # events: reservation ACTIVE (booking), vehicle RENTED (fleet)
    wait_until(lambda: reservation_state(w["res"]["reservation_id"]) == "ACTIVE", "reservation ACTIVE")
    wait_until(lambda: fleet_state(w["vid"])["status"] == "RENTED", "vehicle RENTED")
    assert psql(f"SELECT count(*) FROM rental.photos WHERE rental_id = '{w['rental_id']}' AND phase = 'PICKUP'") == "4"
    assert psql(f"SELECT count(*) FROM rental.audit_log WHERE entity_id = '{w['rental_id']}' "
                f"AND action = 'rental.release' AND actor = '{who['user_id']}'") == "1"
    assert do_return(w).status_code == 200


def test_release_needs_idempotency_key_and_a_desk_role():
    w = make_ready()
    who = desk("QC")
    body = {"odometer_km": 1000, "fuel": "FULL", "photos": []}
    assert release(w, who, body, key=False).status_code == 400
    assert httpx.post(f"{GW}/api/v1/rentals/{w['rental_id']}/release", json=body,
                      headers={**w["cust"]["headers"], "Idempotency-Key": new_key()}, timeout=15).status_code == 403
    assert httpx.post(f"{GW}/api/v1/rentals/{w['rental_id']}/release", json=body, timeout=15).status_code == 401
    fa = fleet_admin()
    assert httpx.post(f"{GW}/api/v1/rentals/{w['rental_id']}/release", json=body,
                      headers={**fa["headers"], "Idempotency-Key": new_key()}, timeout=15).status_code == 403
    # a READY rental is invisible to another branch's desk
    other = httpx.post(f"{GW}/api/v1/rentals/{w['rental_id']}/release", json=body,
                       headers={**desk("MKT")["headers"], "Idempotency-Key": new_key()}, timeout=15)
    assert other.status_code == 404
    assert httpx.get(f"{GW}/api/v1/rentals/{w['rental_id']}", headers=desk("MKT")["headers"],
                     timeout=15).status_code == 404


@pytest.fixture(scope="module")
def ready():
    """One READY rental that the 422 tests only read (nothing here releases it)."""
    return make_ready()


def test_422_missing_photos_one_by_one(ready):
    who = desk("QC")
    full = photos_for(ready, who)
    for missing in range(4):
        subset = [p for i, p in enumerate(full) if i != missing]
        r = release(ready, who, photos=subset)
        assert r.status_code == 422, r.text
        err = next(e for e in r.json()["errors"] if e["code"] == "PICKUP_PHOTOS_MISSING")
        assert err["missing_angles"] == [ANGLES[missing]]
    r = release(ready, who, photos=[])
    assert r.status_code == 422 and next(e for e in r.json()["errors"] if e["code"] == "PICKUP_PHOTOS_MISSING")[
        "missing_angles"] == sorted(ANGLES)


def test_422_invalid_photos(ready):
    who = desk("QC")
    full = photos_for(ready, who)
    # a key that was never uploaded
    ghost = [dict(p) for p in full]
    ghost[0]["key"] = f"rentals/{ready['rental_id']}/{uuid.uuid4().hex}.png"
    r = release(ready, who, photos=ghost)
    assert r.status_code == 422 and "PHOTO_INVALID" in codes(r)
    # a key under another rental
    elsewhere = [dict(p) for p in full]
    elsewhere[1]["key"] = f"rentals/{uuid.uuid4()}/{uuid.uuid4().hex}.png"
    assert "PHOTO_INVALID" in codes(release(ready, who, photos=elsewhere))
    # the same photo twice
    twice = [dict(p) for p in full]
    twice[2]["key"] = twice[3]["key"]
    assert "PHOTO_INVALID" in codes(release(ready, who, photos=twice))
    # an object that is not an image (wrong magic number) is refused and deleted
    p = httpx.post(f"{GW}/api/v1/rentals/{ready['rental_id']}/photos/presigned-url",
                   json={"content_type": "image/png"}, headers=who["headers"], timeout=15).json()
    fields = dict(p["fields"], **{"Content-Type": "image/png"})
    assert httpx.post(p["url"], data=fields, files={"file": ("x", b"%PDF-1.4 no image", "image/png")},
                      timeout=15).status_code in (200, 204)
    bad = [dict(x) for x in full]
    bad[0]["key"] = p["key"]
    assert "PHOTO_INVALID" in codes(release(ready, who, photos=bad))


def test_422_licence_not_verified():
    c = customer()   # signed up, no licence on file
    w = make_ready(cust=c)
    r = release(w)
    assert r.status_code == 422 and "LICENCE_NOT_VERIFIED" in codes(r)


def test_422_licence_expires_before_return_date(ready):
    c = customer()
    p = httpx.post(f"{GW}/api/v1/uploads/presigned-url", json={"kind": "licence", "content_type": "image/png"},
                   headers=c["headers"], timeout=15).json()
    upload_png(p)
    soon = (date.today() + timedelta(days=30)).isoformat()
    lic = httpx.post(f"{GW}/api/v1/licences", headers=c["headers"], timeout=15, json={
        "number": f"N02-{uuid.uuid4().int % 100:02d}-{uuid.uuid4().int % 1000000:06d}", "expiry": soon,
        "image_key": p["key"]}).json()
    assert httpx.post(f"{GW}/api/v1/licences/{lic['id']}/verify", headers=desk("QC")["headers"],
                      json={"decision": "VERIFIED"}, timeout=15).status_code == 200
    w = make_ready(cust=c)        # the booking ends in 2030, the licence in a month
    r = release(w)
    assert r.status_code == 422 and any(e["code"] == "LICENCE_NOT_VERIFIED" and e.get("expiry") == soon
                                        for e in r.json()["errors"])


def test_422_invoice_not_paid(ready):
    psql(f"UPDATE billing.invoices SET status = 'PENDING' WHERE id = '{ready['res']['invoice_id']}'")
    try:
        r = release(ready, photos=photos_for(ready, desk("QC")))
        assert r.status_code == 422, r.text
        err = next(e for e in r.json()["errors"] if e["code"] == "INVOICE_NOT_PAID")
        assert err["invoice_status"] == "PENDING"
    finally:
        psql(f"UPDATE billing.invoices SET status = 'PAID' WHERE id = '{ready['res']['invoice_id']}'")


def test_422_vehicle_not_releasable_and_odometer(ready):
    who, ph = desk("QC"), photos_for(ready, desk("QC"))
    vid = ready["vid"]
    try:
        psql(f"UPDATE fleet.vehicles SET status = 'MAINTENANCE' WHERE id = {vid}")
        r = release(ready, who, photos=ph)
        assert r.status_code == 422 and any(e["code"] == "VEHICLE_NOT_RELEASABLE" and e["vehicle_status"] == "MAINTENANCE"
                                            for e in r.json()["errors"])
        psql(f"UPDATE fleet.vehicles SET status = 'AVAILABLE', odometer_km = 5000 WHERE id = {vid}")
        r = release(ready, who, photos=ph)       # the form says 1000, the record says 5000
        assert r.status_code == 422 and any(e["code"] == "ODOMETER_BELOW_RECORD" and e["recorded_odometer_km"] == 5000
                                            for e in r.json()["errors"])
        # PMS due blocks release even for an AVAILABLE vehicle
        psql(f"UPDATE fleet.vehicles SET status = 'AVAILABLE', odometer_km = 30500 WHERE id = {vid}")
        r = httpx.post(f"{GW}/api/v1/rentals/{ready['rental_id']}/release", headers={**who["headers"], "Idempotency-Key": new_key()},
                       json={"odometer_km": 30500, "fuel": "FULL", "photos": ph}, timeout=15)
        assert r.status_code == 422 and any(e.get("pms_status") == "DUE" for e in r.json()["errors"])
    finally:
        psql(f"UPDATE fleet.vehicles SET status = 'AVAILABLE', odometer_km = 1000 WHERE id = {vid}")


def test_422_lists_every_unmet_item_together():
    c = customer()
    w = make_ready(cust=c)
    psql(f"UPDATE billing.invoices SET status = 'PENDING' WHERE id = '{w['res']['invoice_id']}'")
    r = release(w, photos=[])
    assert r.status_code == 422
    assert set(codes(r)) == {"LICENCE_NOT_VERIFIED", "INVOICE_NOT_PAID", "PICKUP_PHOTOS_MISSING"}


def test_release_409_when_the_booking_was_cancelled_by_the_desk():
    w = make_ready()
    c = httpx.post(f"{GW}/api/v1/reservations/{w['res']['reservation_id']}/cancel", headers=desk("QC")["headers"],
                   timeout=15)
    assert c.status_code == 200, c.text
    wait_until(lambda: psql(f"SELECT status FROM rental.rentals WHERE id = '{w['rental_id']}'") == "CANCELLED",
               "rental CANCELLED from booking.cancelled")
    r = release(w, photos=[])
    assert r.status_code == 409


# ---- FR-RENT-002 / FR-PAY-004: return and the money ---------------------------------------------
def rate(vehicle_class="ECONOMY_SEDAN") -> float:
    cls = httpx.get(f"{GW}/api/v1/rates", timeout=15).json()["classes"]
    return next(c["overdue_hourly_rate"] for c in cls if c["vehicle_class"] == vehicle_class)


def test_return_on_time_no_charge_and_downstream_effects():
    w = make_ready()
    assert release(w).status_code == 200
    r = do_return(w, odometer_km=1300, fuel="QUARTER")
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["status"] == "RETURNED" and b["hours_late"] == 0 and b["return_invoice"] is None
    assert b["dropoff_pending"] is False and b["return_branch"] == "QC"
    assert psql(f"SELECT return_odometer_km || '|' || return_fuel FROM rental.rentals WHERE id = '{w['rental_id']}'") \
        == "1300|QUARTER"
    wait_until(lambda: reservation_state(w["res"]["reservation_id"]) == "COMPLETED", "reservation COMPLETED")
    wait_until(lambda: fleet_state(w["vid"])["status"] == "AVAILABLE" and fleet_state(w["vid"])["odometer_km"] == 1300,
               "fleet applied the return")
    assert outbox_count("rental.returned", w["rental_id"]) == 1
    assert psql(f"SELECT count(*) FROM billing.invoices WHERE reservation_id = '{w['res']['reservation_id']}'") == "1"


def test_return_idempotent_and_state_errors():
    w = make_ready()
    who = desk("QC")
    # not out yet
    early = do_return(w, who, photos=photos_for(w, who))
    assert early.status_code == 409 and early.json()["rental_status"] == "READY"
    assert release(w).status_code == 200
    ph = photos_for(w, who)
    body = {"odometer_km": 1100, "fuel": "HALF", "return_branch": "QC", "photos": ph}
    assert do_return(w, who, body, key=False).status_code == 400
    key = new_key()
    r1 = do_return(w, who, body, key)
    assert r1.status_code == 200
    r2 = do_return(w, who, body, key)
    assert r2.status_code == 200 and r2.headers.get("Idempotent-Replay") == "true" and r2.json() == r1.json()
    assert outbox_count("rental.returned", w["rental_id"]) == 1
    again = do_return(w, who, body, new_key())
    assert again.status_code == 409 and again.json()["rental_status"] == "RETURNED"


def test_return_422_cases():
    w = make_ready()
    who = desk("QC")
    assert release(w).status_code == 200
    ph = photos_for(w, who)
    low = do_return(w, who, {"odometer_km": 900, "fuel": "HALF", "return_branch": "QC", "photos": ph})
    assert low.status_code == 422 and "ODOMETER_BELOW_RELEASE" in codes(low)
    few = do_return(w, who, {"odometer_km": 1100, "fuel": "HALF", "return_branch": "QC", "photos": ph[:3]})
    assert few.status_code == 422 and next(e for e in few.json()["errors"] if e["code"] == "RETURN_PHOTOS_MISSING")[
        "missing_angles"] == ["RIGHT"]
    wrong_branch = do_return(w, who, {"odometer_km": 1100, "fuel": "HALF", "return_branch": "MKT", "photos": ph})
    assert wrong_branch.status_code == 403        # a QC desk cannot record a return at MKT
    bad_fuel = do_return(w, who, {"odometer_km": 1100, "fuel": "OVERFLOWING", "return_branch": "QC", "photos": ph})
    assert bad_fuel.status_code == 422
    assert do_return(w, who, {"odometer_km": 1100, "fuel": "HALF", "return_branch": "QC", "photos": ph}).status_code == 200


def test_late_return_penalty_goes_on_a_second_invoice_computed_by_billing():
    w = make_ready(klass="FAMILY_SUV")
    assert release(w).status_code == 200
    first = httpx.get(f"{GW}/api/v1/invoices/{w['res']['invoice_id']}", headers=w["cust"]["headers"], timeout=15).json()
    # the car should have been back 3 h 30 min ago (the rental service's own clock decides "now")
    psql(f"UPDATE rental.rentals SET end_at = now() - interval '3 hours 30 minutes' WHERE id = '{w['rental_id']}'")
    r = do_return(w)
    assert r.status_code == 200, r.text
    b = r.json()
    hourly = rate("FAMILY_SUV")
    assert b["hours_late"] == 4 and b["return_invoice"]["amount"] == 4 * hourly
    inv_id = b["return_invoice"]["invoice_id"]
    assert inv_id != w["res"]["invoice_id"]
    line = b["return_invoice"]["lines"][0]
    assert (line["code"], line["quantity"], line["unit_amount"], line["amount"]) == ("PENALTY", 4, hourly, 4 * hourly)
    # the customer sees it, as a separate PENDING RETURN invoice; the paid one did not change
    inv = httpx.get(f"{GW}/api/v1/invoices/{inv_id}", headers=w["cust"]["headers"], timeout=15).json()
    assert inv["kind"] == "RETURN" and inv["status"] == "PENDING" and inv["amount"] == 4 * hourly
    after = httpx.get(f"{GW}/api/v1/invoices/{w['res']['invoice_id']}", headers=w["cust"]["headers"], timeout=15).json()
    assert after["status"] == "PAID" and after["amount"] == first["amount"] and after["lines"] == first["lines"]
    # another customer cannot read it
    assert httpx.get(f"{GW}/api/v1/invoices/{inv_id}", headers=customer()["headers"], timeout=15).status_code == 404
    # it is paid like any invoice: checkout, then the signed webhook
    assert httpx.post(f"{GW}/api/v1/invoices/{inv_id}/checkout", headers=w["cust"]["headers"],
                      timeout=15).status_code == 200
    g = httpx.post(f"{GATEWAY}/simulate/pay", timeout=15, json={
        "invoice_id": inv_id, "amount": 4 * hourly, "gatewayRef": "GW-" + uuid.uuid4().hex, "mode": "valid"})
    assert g.status_code == 200, g.text
    wait_until(lambda: httpx.get(f"{GW}/api/v1/invoices/{inv_id}", headers=w["cust"]["headers"],
                                 timeout=15).json()["status"] == "PAID", "return invoice PAID")
    # paying the return invoice does not touch the reservation
    assert reservation_state(w["res"]["reservation_id"]) in ("ACTIVE", "COMPLETED")
    # the penalty can be waived by owner_admin with a reason while it is PENDING (B3 path)
    assert psql(f"SELECT count(*) FROM billing.invoices WHERE reservation_id = '{w['res']['reservation_id']}'") == "2"


def test_penalty_waiver_works_on_the_return_invoice():
    w = make_ready()
    assert release(w).status_code == 200
    psql(f"UPDATE rental.rentals SET end_at = now() - interval '30 minutes' WHERE id = '{w['rental_id']}'")
    b = do_return(w).json()
    assert b["hours_late"] == 1 and b["return_invoice"]["amount"] == rate()
    inv = b["return_invoice"]
    wv = httpx.post(f"{GW}/api/v1/invoices/{inv['invoice_id']}/waivers", headers=owner()["headers"], timeout=15,
                    json={"line_id": inv["lines"][0]["id"], "reason": "Road closed by flooding"})
    assert wv.status_code == 200 and wv.json()["amount"] == 0.0
    assert wv.json()["status"] == "VOID" and wv.json()["void_reason"] == "FULLY_WAIVED"   # nothing left to pay


def test_billing_never_takes_an_amount_from_the_caller():
    w = make_ready()
    assert release(w).status_code == 200
    r = httpx.post("http://127.0.0.1:8002/internal/v1/return-invoices", timeout=15, json={
        "reservation_id": w["res"]["reservation_id"], "rental_id": w["rental_id"],
        "end_at": (datetime.now(timezone.utc) - timedelta(hours=2, minutes=1)).isoformat(),
        "returned_at": datetime.now(timezone.utc).isoformat(), "pickup_branch": "QC",
        "planned_return_branch": "QC", "return_branch": "QC", "amount": 1, "hours_late": 0, "penalty": 1})
    assert r.status_code == 201, r.text
    assert r.json()["hours_late"] == 3 and r.json()["amount"] == 3 * rate()
    # same call again: the same invoice (idempotent per reservation)
    again = httpx.post("http://127.0.0.1:8002/internal/v1/return-invoices", timeout=15, json={
        "reservation_id": w["res"]["reservation_id"], "rental_id": w["rental_id"],
        "end_at": (datetime.now(timezone.utc) - timedelta(hours=9)).isoformat(),
        "returned_at": datetime.now(timezone.utc).isoformat(), "pickup_branch": "QC",
        "planned_return_branch": "QC", "return_branch": "QC"})
    assert again.json()["invoice_id"] == r.json()["invoice_id"] and again.json()["amount"] == r.json()["amount"]
    assert psql(f"SELECT count(*) FROM billing.invoices WHERE reservation_id = '{w['res']['reservation_id']}'"
                f" AND kind = 'RETURN'") == "1"
    # the gateway does not route it
    assert httpx.post(f"{GW}/api/v1/../internal/v1/return-invoices", json={}, timeout=15).status_code in (404, 401)


def test_cross_branch_return_records_the_branch_and_charges_nothing_while_the_fee_is_unset():
    w = make_ready(branch="QC", return_branch="MKT")
    assert release(w).status_code == 200
    r = do_return(w, return_branch="MKT")        # the MKT desk records it
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["return_branch"] == "MKT" and b["dropoff_pending"] is True and b["return_invoice"] is None
    assert psql(f"SELECT return_branch || '|' || dropoff_pending FROM rental.rentals WHERE id = '{w['rental_id']}'") \
        == "MKT|true"
    wait_until(lambda: fleet_state(w["vid"])["branch"] == "MKT", "fleet moved the car to MKT")
    # a car that is out may come back to ANY branch, even one nobody planned
    w2 = make_ready(branch="QC")
    assert release(w2).status_code == 200
    r2 = do_return(w2, return_branch="NAIA")
    assert r2.status_code == 200 and r2.json()["dropoff_pending"] is True
    wait_until(lambda: fleet_state(w2["vid"])["branch"] == "NAIA", "fleet moved the car to NAIA")


def test_pms_due_on_return_blocks_the_vehicle():
    w = make_ready()
    psql(f"UPDATE fleet.vehicles SET odometer_km = 29900 WHERE id = {w['vid']}")
    assert release(w, body={"odometer_km": 29900, "fuel": "FULL", "photos": photos_for(w, desk("QC"))}).status_code == 200
    assert do_return(w, odometer_km=30010).status_code == 200
    wait_until(lambda: fleet_state(w["vid"])["status"] == "MAINTENANCE", "vehicle blocked for PMS")
    assert fleet_state(w["vid"])["pms_status"] == "DUE"
    assert psql(f"SELECT count(*) FROM fleet.outbox WHERE routing_key = 'fleet.maintenance.due' "
                f"AND payload->>'vehicle_id' = '{w['vid']}'") == "1"
    avail = httpx.get(f"{GW}/api/v1/vehicles/availability", timeout=15, params={
        "start": "2040-01-01T08:00:00+08:00", "end": "2040-01-03T08:00:00+08:00", "branch": "QC"}).json()
    wait_until(lambda: w["vid"] not in [v["id"] for v in httpx.get(f"{GW}/api/v1/vehicles/availability", timeout=15, params={
        "start": "2040-01-01T08:00:00+08:00", "end": "2040-01-03T08:00:00+08:00", "branch": "QC"}).json()["vehicles"]],
        "vehicle gone from availability")
    assert avail["count"] >= 0


# ---- FR-DMG-001: damage ------------------------------------------------------------------------
def test_damage_report_at_return():
    w = make_ready()
    who = desk("QC")
    assert release(w).status_code == 200
    ph = photos_for(w, who)
    dmg = photos_for(w, who, ["DETAIL"])
    body = {"odometer_km": 1200, "fuel": "HALF", "return_branch": "QC", "photos": ph,
            "damage": {"severity": "MODERATE", "notes": "Dent on the rear left door", "photos": dmg}}
    r = do_return(w, who, body)
    assert r.status_code == 200, r.text
    did = r.json()["damage_report_id"]
    assert did
    assert psql(f"SELECT severity || '|' || reported_by FROM rental.damage_reports WHERE id = '{did}'") \
        == f"MODERATE|{who['user_id']}"
    assert psql(f"SELECT count(*) FROM rental.photos WHERE rental_id = '{w['rental_id']}' AND phase = 'DAMAGE'") == "1"
    assert outbox_count("fleet.damage.reported", w["rental_id"]) == 1
    detail = httpx.get(f"{GW}/api/v1/rentals/{w['rental_id']}", headers=who["headers"], timeout=15).json()
    assert detail["damage_report"]["severity"] == "MODERATE" and len(detail["photos"]) == 9
    # photo links are short-lived presigned URLs; the bucket itself is private
    url = detail["photos"][0]["url"]
    assert "X-Amz-Expires=300" in url and httpx.get(url, timeout=15).status_code == 200
    bucket_url = url.split("?")[0].rsplit("/", 2)[0]
    assert httpx.get(bucket_url, timeout=15).status_code == 403
    assert httpx.get(url.split("?")[0], timeout=15).status_code == 403
    # a damage report with a bad severity or no notes is a 422
    w2 = make_ready()
    assert release(w2).status_code == 200
    for bad in ({"severity": "CATASTROPHIC", "notes": "x" * 5}, {"severity": "MINOR", "notes": ""}):
        assert do_return(w2, body={"odometer_km": 1200, "fuel": "HALF", "return_branch": "QC",
                                   "photos": photos_for(w2, desk("QC")), "damage": bad}).status_code == 422


def test_photo_presign_rules():
    w = make_ready()
    who = desk("QC")
    ok = httpx.post(f"{GW}/api/v1/rentals/{w['rental_id']}/photos/presigned-url", json={"content_type": "image/png"},
                    headers=who["headers"], timeout=15)
    assert ok.status_code == 200 and ok.json()["key"].startswith(f"rentals/{w['rental_id']}/")
    assert ok.json()["expires_in"] == 300
    for ctype in ("application/pdf", "image/gif"):
        assert httpx.post(f"{GW}/api/v1/rentals/{w['rental_id']}/photos/presigned-url", json={"content_type": ctype},
                          headers=who["headers"], timeout=15).status_code == 422
    assert httpx.post(f"{GW}/api/v1/rentals/{w['rental_id']}/photos/presigned-url", json={"content_type": "image/png"},
                      headers=w["cust"]["headers"], timeout=15).status_code == 403
    # over 5 MB is refused by MinIO itself
    big = dict(ok.json()["fields"], **{"Content-Type": "image/png"})
    r = httpx.post(ok.json()["url"], data=big, files={"file": ("x", MINIO_PNG + b"\x00" * (5 * 1024 * 1024), "image/png")},
                   timeout=30)
    assert r.status_code == 400 and "EntityTooLarge" in r.text


# ---- FR-RENT-004: desk board -------------------------------------------------------------------
def test_today_board_is_branch_scoped():
    day = datetime(2031, 6, 1, 9, tzinfo=PH) + timedelta(days=int(uuid.uuid4().int % 900))
    w = make_ready(branch="QC", start=day)
    d = day.date().isoformat()
    board = httpx.get(f"{GW}/api/v1/branches/QC/today", params={"day": d}, headers=desk("QC")["headers"], timeout=15)
    assert board.status_code == 200
    ids = [x["rental_id"] for x in board.json()["pickups"]]
    assert w["rental_id"] in ids and board.json()["counts"]["pickups"] == len(ids)
    # own branch only: another branch's desk gets 404, owner_admin sees any, customers are refused
    assert httpx.get(f"{GW}/api/v1/branches/QC/today", headers=desk("MKT")["headers"], timeout=15).status_code == 404
    assert httpx.get(f"{GW}/api/v1/branches/QC/today", params={"day": d}, headers=owner()["headers"],
                     timeout=15).status_code == 200
    assert httpx.get(f"{GW}/api/v1/branches/QC/today", headers=w["cust"]["headers"], timeout=15).status_code == 403
    assert httpx.get(f"{GW}/api/v1/branches/QC/today", timeout=15).status_code == 401
    assert httpx.get(f"{GW}/api/v1/branches/PASIG/today", headers=owner()["headers"], timeout=15).status_code == 404
    # returns due on the end day, at the planned return branch
    end_day = w["end"].date().isoformat()
    back = httpx.get(f"{GW}/api/v1/branches/QC/today", params={"day": end_day}, headers=desk("QC")["headers"],
                     timeout=15).json()
    assert w["rental_id"] not in [x["rental_id"] for x in back["returns"]]       # not released yet
    assert release(w).status_code == 200
    back = httpx.get(f"{GW}/api/v1/branches/QC/today", params={"day": end_day}, headers=desk("QC")["headers"],
                     timeout=15).json()
    assert w["rental_id"] in [x["rental_id"] for x in back["returns"]]
    assert do_return(w).status_code == 200


# ---- FR-RENT-003 / NFR-REL-002: overdue scheduler ----------------------------------------------
def run_jobs(now: datetime) -> dict:
    # B5 added a third job (reminder); these B4 tests are about overdue and pms only.
    r = httpx.post(f"{RENTAL}/internal/v1/jobs/run", params={"now": now.isoformat(), "only": "overdue,pms"},
                   timeout=120)
    assert r.status_code == 200, r.text
    return r.json()


def job_hours(job, lo, hi) -> int:
    return int(psql(f"SELECT count(*) FROM rental.job_runs WHERE job = '{job}' AND run_hour > '{lo.isoformat()}' "
                    f"AND run_hour <= '{hi.isoformat()}'"))


def test_scheduler_stopped_for_hours_catches_up_exactly_once():
    """Simulated clock: the scheduler is 'down' for 4 hours; the next run does each missed hour once."""
    w = make_ready()
    assert release(w).status_code == 200
    base = free_sim_base()
    psql(f"UPDATE rental.rentals SET end_at = '{(base + timedelta(minutes=30)).isoformat()}' WHERE id = '{w['rental_id']}'")
    run_jobs(base)                                    # the scheduler was alive at `base`
    assert psql(f"SELECT status FROM rental.rentals WHERE id = '{w['rental_id']}'") == "RELEASED"
    # ... and now it has been stopped for 4 hours (11:00, 12:00, 13:00, 14:00 all missed)
    done = run_jobs(base + timedelta(hours=4, minutes=7))
    assert done == {"overdue": 4, "pms": 4}
    assert job_hours("overdue", base, base + timedelta(hours=4)) == 4 and job_hours("pms", base, base + timedelta(hours=4)) == 4
    assert psql(f"SELECT status FROM rental.rentals WHERE id = '{w['rental_id']}'") == "OVERDUE"
    # exactly one event of each kind, however many hours were replayed
    assert outbox_count("billing.overdue.detected", w["rental_id"]) == 1
    assert outbox_count("rental.overdue", w["rental_id"]) == 1
    # running the same instant again, or an earlier one, does nothing
    assert run_jobs(base + timedelta(hours=4, minutes=7)) == {"overdue": 0, "pms": 0}
    assert run_jobs(base + timedelta(hours=2)) == {"overdue": 0, "pms": 0}
    assert job_hours("overdue", base, base + timedelta(hours=4)) == 4
    # two schedulers racing over the next 3 missed hours share the work: 3 runs in total, not 6
    now = base + timedelta(hours=7, minutes=1)
    results: list[dict] = []
    threads = [threading.Thread(target=lambda: results.append(run_jobs(now))) for _ in range(2)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert sum(r["overdue"] for r in results) == 3 and sum(r["pms"] for r in results) == 3
    assert job_hours("overdue", base, base + timedelta(hours=7)) == 7
    # downstream: the vehicle turns OVERDUE (fleet), then the return clears it
    wait_until(lambda: fleet_state(w["vid"])["status"] == "OVERDUE", "vehicle OVERDUE")
    # its penalty is measured against the end time, from the rental service's real clock: not late for a 2030s end
    psql(f"UPDATE fleet.vehicles SET rental_event_at = NULL WHERE id = {w['vid']}")   # simulated 2036 clock vs the real one
    psql(f"UPDATE rental.rentals SET end_at = now() - interval '2 hours 10 minutes' WHERE id = '{w['rental_id']}'")
    r = do_return(w)
    assert r.status_code == 200 and r.json()["hours_late"] == 3
    # the dashboard lists an OVERDUE rental with the hours so far
    w2 = make_ready()
    assert release(w2).status_code == 200
    psql(f"UPDATE rental.rentals SET end_at = '{(base + timedelta(hours=7, minutes=30)).isoformat()}' WHERE id = '{w2['rental_id']}'")
    run_jobs(base + timedelta(hours=8, minutes=1))
    # the board counts lateness against the real clock; move the end time into the real past to see it
    psql(f"UPDATE rental.rentals SET end_at = now() - interval '5 hours 10 minutes' WHERE id = '{w2['rental_id']}'")
    board = httpx.get(f"{GW}/api/v1/branches/QC/today", headers=desk("QC")["headers"], timeout=15).json()
    item = next(x for x in board["overdue"] if x["rental_id"] == w2["rental_id"])
    assert item["status"] == "OVERDUE" and item["hours_late_so_far"] == 6
    psql(f"UPDATE fleet.vehicles SET rental_event_at = NULL WHERE id = {w2['vid']}")
    assert do_return(w2).status_code == 200


def test_the_real_scheduler_container_catches_up_after_a_stop():
    """The container itself: stop it, make three real hours look missing, start it, watch it fill them."""
    def dc(*args):
        subprocess.run(["docker", "compose", *args], cwd=POC, check=True, capture_output=True)
    now_h = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    hours = [now_h - timedelta(hours=2), now_h - timedelta(hours=1), now_h]
    dc("stop", "rental-scheduler")
    try:
        for job in ("overdue", "pms"):
            psql(f"DELETE FROM rental.job_runs WHERE job = '{job}' AND run_hour >= '{hours[0].isoformat()}' "
                 f"AND run_hour <= '{now_h.isoformat()}'")
            psql(f"INSERT INTO rental.job_runs (job, run_hour) VALUES ('{job}', '{(hours[0] - timedelta(hours=1)).isoformat()}') "
                 f"ON CONFLICT DO NOTHING")
    finally:
        dc("start", "rental-scheduler")

    def filled():
        return all(int(psql(f"SELECT count(*) FROM rental.job_runs WHERE job = '{job}' AND run_hour = '{h.isoformat()}'")) == 1
                   for job in ("overdue", "pms") for h in hours)
    wait_until(filled, "scheduler container filled the three missed hours", timeout=90, step=2)
    time.sleep(35)        # another tick: still exactly one row per hour
    assert filled()
    assert int(psql(f"SELECT count(*) FROM rental.job_runs WHERE job = 'overdue' AND run_hour >= '{hours[0].isoformat()}' "
                    f"AND run_hour <= '{now_h.isoformat()}'")) == 3


# ---- unit-ish checks of access paths ------------------------------------------------------------
def test_internal_endpoints_are_not_routed_and_licence_status_is_internal_only():
    for path in ("/internal/v1/jobs/run", "/internal/v1/users/" + str(uuid.uuid4()) + "/licence-status",
                 "/internal/v1/return-invoices", "/internal/v1/pms/sweep"):
        assert httpx.post(f"{GW}{path}", json={}, timeout=15).status_code == 404
        assert httpx.get(f"{GW}{path}", timeout=15).status_code == 404
    r = httpx.get(f"http://127.0.0.1:8005/internal/v1/users/{uuid.uuid4()}/licence-status", timeout=15)
    assert r.status_code == 200 and r.json() == {"verified": False, "expiry": None}
    # with identity headers (as if it came through the gateway) it is refused
    r = httpx.get(f"http://127.0.0.1:8005/internal/v1/users/{uuid.uuid4()}/licence-status", timeout=15,
                  headers={"X-User-Id": str(uuid.uuid4()), "X-User-Role": "owner_admin"})
    assert r.status_code == 403


# ---- review follow-ups -------------------------------------------------------------------------
def test_a_cancel_cannot_slip_in_once_the_car_has_been_released():
    """Release claims the reservation (ACTIVE) before it commits, so no refund can be paid for a car that left."""
    w = make_ready()
    assert release(w).status_code == 200
    assert reservation_state(w["res"]["reservation_id"]) == "ACTIVE"          # synchronous, no waiting for an event
    for who in (w["cust"], desk("QC")):
        c = httpx.post(f"{GW}/api/v1/reservations/{w['res']['reservation_id']}/cancel", headers=who["headers"], timeout=15)
        assert c.status_code == 409, c.text
    assert psql(f"SELECT status FROM billing.invoices WHERE id = '{w['res']['invoice_id']}'") == "PAID"
    assert do_return(w).status_code == 200


def test_release_after_a_failed_release_still_works_when_booking_is_already_active():
    w = make_ready()
    psql(f"UPDATE booking.reservations SET status = 'ACTIVE' WHERE id = '{w['res']['reservation_id']}'")
    assert release(w).status_code == 200            # the earlier attempt activated it and then failed
    assert do_return(w).status_code == 200


def test_same_idempotency_key_twice_at_once_gives_one_release_and_a_replay():
    w = make_ready()
    who = desk("QC")
    body = {"odometer_km": 1000, "fuel": "FULL", "photos": photos_for(w, who)}
    key = new_key()
    out: list[httpx.Response] = []
    threads = [threading.Thread(target=lambda: out.append(release(w, who, body, key))) for _ in range(2)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert sorted(r.status_code for r in out) == [200, 200], [r.text for r in out]
    assert out[0].json() == out[1].json() and outbox_count("rental.released", w["rental_id"]) == 1
    assert do_return(w).status_code == 200


def test_a_pickup_photo_cannot_be_reused_on_return():
    w = make_ready()
    who = desk("QC")
    pickup = photos_for(w, who)
    assert release(w, who, photos=pickup).status_code == 200
    r = do_return(w, who, {"odometer_km": 1100, "fuel": "HALF", "return_branch": "QC", "photos": pickup})
    assert r.status_code == 422 and "PHOTO_INVALID" in codes(r)
    assert psql(f"SELECT count(*) FROM billing.invoices WHERE reservation_id = '{w['res']['reservation_id']}'") == "1"
    assert do_return(w).status_code == 200


def test_billing_internal_endpoints_refuse_a_user_identity():
    r = httpx.post("http://127.0.0.1:8002/internal/v1/return-invoices", timeout=15,
                   headers={"X-User-Id": str(uuid.uuid4()), "X-User-Role": "owner_admin"}, json={
        "reservation_id": str(uuid.uuid4()), "rental_id": str(uuid.uuid4()),
        "end_at": "2030-01-01T00:00:00+00:00", "returned_at": "2030-01-02T00:00:00+00:00",
        "pickup_branch": "QC", "planned_return_branch": "QC", "return_branch": "QC"})
    assert r.status_code == 403


def test_rental_keeps_the_extended_end_even_if_the_extension_event_came_first():
    """booking.confirmed reconciles with the booking's own record, so a lost or reordered extension cannot
    leave the rental with a stale end time (which would overcharge the penalty)."""
    cust = verified_customer()
    vid = fresh_vehicle("QC")
    start = datetime(2031, 1, 1, 8, tzinfo=PH) + timedelta(days=int(uuid.uuid4().int % 700) * 4)
    r = httpx.post(f"{GW}/api/v1/reservations", headers={**cust["headers"], "Idempotency-Key": new_key()}, timeout=20,
                   json={"vehicle_id": vid, "start": start.isoformat(), "end": (start + timedelta(days=2)).isoformat()})
    res = r.json()
    new_end = start + timedelta(days=3)
    assert httpx.post(f"{GW}/api/v1/reservations/{res['reservation_id']}/extend", headers=cust["headers"], timeout=15,
                      json={"new_end": new_end.isoformat()}).status_code == 200      # extended while unpaid
    g = httpx.post(f"{GATEWAY}/simulate/pay", timeout=15, json={
        "invoice_id": res["invoice_id"], "amount": res["amount"], "gatewayRef": "GW-" + uuid.uuid4().hex, "mode": "valid"})
    assert g.status_code == 200
    rid = wait_until(lambda: psql(f"SELECT id FROM rental.rentals WHERE reservation_id = '{res['reservation_id']}'"), "rental")
    assert psql(f"SELECT end_at = '{new_end.isoformat()}'::timestamptz FROM rental.rentals WHERE id = '{rid}'") == "t"
