"""B7-0 / B7-1: the rental is priced at the pickup branch; GET /rates lists a rate per branch.

Needs the test stack up (tools/test-stack.ps1). Rates seeded by migration 007 (effective 2026-12-01)."""
import time
import uuid
from datetime import datetime, timedelta

import httpx
import pytest

from auth_helpers import GW, customer, flush_rate_limits, staff
from helpers import BILLING, PH, new_key, psql

BRANCHES = ["QC", "MKT", "NAIA"]
SEED = {  # (branch, class) -> (daily, overdue hourly)
    ("QC", "ECONOMY_SEDAN"): (1500, 150), ("QC", "FAMILY_SUV"): (2500, 300), ("QC", "PREMIUM_VAN"): (3500, 450),
    ("MKT", "ECONOMY_SEDAN"): (1650, 150), ("MKT", "FAMILY_SUV"): (2750, 300), ("MKT", "PREMIUM_VAN"): (3850, 450),
    ("NAIA", "ECONOMY_SEDAN"): (1800, 150), ("NAIA", "FAMILY_SUV"): (3000, 300), ("NAIA", "PREMIUM_VAN"): (4200, 450),
}
CLASSES = ["ECONOMY_SEDAN", "FAMILY_SUV", "PREMIUM_VAN"]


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


def rates_body() -> dict:
    r = httpx.get(f"{GW}/api/v1/rates", timeout=10)
    assert r.status_code == 200, r.text
    return r.json()


def rate_of(body: dict, branch: str, vclass: str) -> float:
    c = next(c for c in body["classes"] if c["vehicle_class"] == vclass)
    return next(x["daily_rate"] for x in c["rates"] if x["branch"] == branch)


def new_vehicle(fleet_admin, branch: str, klass: str = "ECONOMY_SEDAN") -> int:
    r = httpx.post(f"{GW}/api/v1/vehicles", headers=fleet_admin["headers"], timeout=15, json={
        "plate": "B7" + uuid.uuid4().hex[:8].upper(), "vehicle_class": klass, "branch": branch})
    assert r.status_code == 201, r.text
    vid = r.json()["id"]
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if psql(f"SELECT 1 FROM booking.vehicles WHERE id = {vid}"):
            return vid
        time.sleep(0.1)
    raise AssertionError("booking copy of the new vehicle never appeared")


def window(days: int = 2):
    start = datetime(2031, 1, 1, 8, tzinfo=PH) + timedelta(days=int(uuid.uuid4().int % 3000) * 5)
    return start, start + timedelta(days=days)


def quote(vid, s, e, **extra):
    return httpx.post(f"{GW}/api/v1/quotes", timeout=15, json={
        "vehicle_id": vid, "start": s.isoformat(), "end": e.isoformat(), **extra})


def reserve(c, vid, s, e, **extra):
    return httpx.post(f"{GW}/api/v1/reservations", timeout=20,
                      headers={**c["headers"], "Idempotency-Key": new_key()},
                      json={"vehicle_id": vid, "start": s.isoformat(), "end": e.isoformat(), **extra})


def invoice(inv_id, headers):
    r = httpx.get(f"{GW}/api/v1/invoices/{inv_id}", headers=headers, timeout=10)
    assert r.status_code == 200, r.text
    return r.json()


def retire(fleet_admin, vids):
    for v in vids:
        httpx.patch(f"{GW}/api/v1/vehicles/{v}", headers=fleet_admin["headers"], json={"status": "RETIRED"})


# ---- B7-1: GET /rates ----------------------------------------------------------------------
def test_rates_lists_every_branch_and_class():
    body = rates_body()
    assert [c["vehicle_class"] for c in body["classes"]] == CLASSES
    today = datetime.now(PH).date().isoformat()
    for c in body["classes"]:
        assert [x["branch"] for x in c["rates"]] == BRANCHES
        for x in c["rates"]:
            assert x["effective_from"] <= today and x["daily_rate"] > 0 and x["overdue_hourly_rate"] > 0


def test_branch_order_pupqc_lt_mkt_lt_naia():
    body = rates_body()
    for c in body["classes"]:
        daily = [x["daily_rate"] for x in c["rates"]]
        assert daily[0] < daily[1] < daily[2], c
        for x in c["rates"]:
            assert x["daily_rate"] == SEED[(x["branch"], c["vehicle_class"])][0]


def test_class_level_rate_is_lowest_branch_rate():
    for c in rates_body()["classes"]:
        assert c["daily_rate"] == min(x["daily_rate"] for x in c["rates"])
        assert c["overdue_hourly_rate"] == min(x["overdue_hourly_rate"] for x in c["rates"])
        assert c["overdue_ladder"] == [{"hours": h, "total": h * c["overdue_hourly_rate"]} for h in range(1, 7)]


def test_overdue_hourly_same_at_every_branch():
    for c in rates_body()["classes"]:
        expected = SEED[("QC", c["vehicle_class"])][1]
        assert {x["overdue_hourly_rate"] for x in c["rates"]} == {expected}
    assert {c["vehicle_class"]: c["overdue_hourly_rate"] for c in rates_body()["classes"]} == {
        "ECONOMY_SEDAN": 150, "FAMILY_SUV": 300, "PREMIUM_VAN": 450}


# ---- B7-0: priced at the pickup branch -----------------------------------------------------
def test_quote_priced_at_pickup_branch(fleet_admin):
    vids = {b: new_vehicle(fleet_admin, b) for b in BRANCHES}
    try:
        s, e = window(2)
        unit = {}
        for b, vid in vids.items():
            r = quote(vid, s, e)
            assert r.status_code == 200, r.text
            q = r.json()
            rental = next(ln for ln in q["lines"] if ln["code"] == "RENTAL")
            assert rental["unit_amount"] == SEED[(b, "ECONOMY_SEDAN")][0]
            assert q["amount"] == rental["unit_amount"] * 2
            unit[b] = rental["unit_amount"]
        assert unit["QC"] < unit["MKT"] < unit["NAIA"]
    finally:
        retire(fleet_admin, vids.values())


def test_cross_branch_return_keeps_pickup_rate_and_dropoff_line(cust, fleet_admin):
    vid = new_vehicle(fleet_admin, "MKT")
    try:
        s, e = window(2)
        r = reserve(cust, vid, s, e, return_branch="NAIA")
        assert r.status_code == 201, r.text
        res = r.json()
        assert res["dropoff_fee_pending"] is True
        inv = invoice(res["invoice_id"], cust["headers"])
        codes = [ln["code"] for ln in inv["lines"]]
        assert codes == ["RENTAL", "DROPOFF"], inv["lines"]
        rental, drop = inv["lines"]
        assert rental["unit_amount"] == SEED[("MKT", "ECONOMY_SEDAN")][0]
        assert drop["from"] == "MKT" and drop["to"] == "NAIA" and drop["amount"] is None
        assert inv["amount"] == rental["amount"] == res["amount"]
    finally:
        retire(fleet_admin, [vid])


def test_reservation_amount_equals_branch_quote_and_invoice(cust, fleet_admin):
    vid = new_vehicle(fleet_admin, "NAIA")
    try:
        s, e = window(2)
        q = quote(vid, s, e).json()
        r = reserve(cust, vid, s, e)
        assert r.status_code == 201, r.text         # not 422 "Amount mismatch" from billing
        res = r.json()
        assert res["amount"] == q["amount"] == 2 * SEED[("NAIA", "ECONOMY_SEDAN")][0]
        inv = invoice(res["invoice_id"], cust["headers"])
        assert inv["amount"] == res["amount"]
        rental = next(ln for ln in inv["lines"] if ln["code"] == "RENTAL")
        assert rental["unit_amount"] == SEED[("NAIA", "ECONOMY_SEDAN")][0]
    finally:
        retire(fleet_admin, [vid])


@pytest.mark.parametrize("extra", [{"amount": 1}, {"daily_rate": 1}, {"unit_amount": 1}])
def test_browser_price_ignored(cust, fleet_admin, extra):
    vid = new_vehicle(fleet_admin, "MKT")
    try:
        s, e = window(2)
        want = 2 * SEED[("MKT", "ECONOMY_SEDAN")][0]
        q = quote(vid, s, e, **extra)
        assert q.status_code in (200, 422), q.text
        if q.status_code == 200:
            assert q.json()["amount"] == want
        r = reserve(cust, vid, s, e, **extra)
        assert r.status_code in (201, 422), r.text
        if r.status_code == 201:
            assert r.json()["amount"] == want
    finally:
        retire(fleet_admin, [vid])


def test_availability_daily_rate_is_branch_rate(fleet_admin):
    vids = [new_vehicle(fleet_admin, b) for b in BRANCHES]
    try:
        s, e = window(2)
        r = httpx.get(f"{GW}/api/v1/vehicles/availability", params={"start": s.isoformat(), "end": e.isoformat()}, timeout=15)
        assert r.status_code == 200, r.text
        vehicles = r.json()["vehicles"]
        assert vehicles
        for v in vehicles:
            assert v["daily_rate"] == SEED[(v["branch"], v["vehicle_class"])][0], v
        assert {v["branch"] for v in vehicles} == set(BRANCHES)
    finally:
        retire(fleet_admin, vids)


def test_new_rate_row_changes_new_quotes_not_old_invoices(cust, fleet_admin):
    vid = new_vehicle(fleet_admin, "QC")
    old_rate = SEED[("QC", "ECONOMY_SEDAN")][0]
    try:
        s, e = window(2)
        res = reserve(cust, vid, s, e).json()
        before = invoice(res["invoice_id"], cust["headers"])
        assert before["amount"] == 2 * old_rate
        s2, e2 = window(2)
        try:
            psql("INSERT INTO fleet.branch_rates (branch, vehicle_class, effective_from, daily_rate, overdue_hourly_rate) "
                 "VALUES ('QC', 'ECONOMY_SEDAN', current_date, 1234, 150)")
            q = quote(vid, s2, e2).json()
            assert next(ln for ln in q["lines"] if ln["code"] == "RENTAL")["unit_amount"] == 1234
            assert rate_of(rates_body(), "QC", "ECONOMY_SEDAN") == 1234
        finally:
            psql("DELETE FROM fleet.branch_rates WHERE branch = 'QC' AND vehicle_class = 'ECONOMY_SEDAN' "
                 "AND effective_from = current_date")
        quote(vid, s2, e2)          # booking's 60 s display cache must not keep the temporary rate
        after = invoice(res["invoice_id"], cust["headers"])
        assert after["amount"] == before["amount"] and after["lines"] == before["lines"]
        got = httpx.get(f"{GW}/api/v1/reservations/{res['reservation_id']}", headers=cust["headers"]).json()
        assert got["amount"] == res["amount"]
        assert rate_of(rates_body(), "QC", "ECONOMY_SEDAN") == old_rate
    finally:
        retire(fleet_admin, [vid])


def test_penalty_uses_invoice_branch_hourly(cust, fleet_admin):
    vid = new_vehicle(fleet_admin, "MKT")
    try:
        s, e = window(2)
        res = reserve(cust, vid, s, e).json()
        r = httpx.post(f"{BILLING}/internal/v1/invoices/{res['invoice_id']}/lines", timeout=10,
                       json={"code": "PENALTY", "hours_late": 2})
        assert r.status_code == 201, r.text
        line = next(ln for ln in r.json()["lines"] if ln["code"] == "PENALTY")
        assert line["unit_amount"] == SEED[("MKT", "ECONOMY_SEDAN")][1] == 150
        assert line["amount"] == 2 * 150
    finally:
        retire(fleet_admin, [vid])
