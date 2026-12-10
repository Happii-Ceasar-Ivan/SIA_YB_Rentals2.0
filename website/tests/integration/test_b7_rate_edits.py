"""B7-2: PUT /api/v1/rates (FR-ADM-003, BR8). Owner only; rows are append-only and start on a FUTURE
Asia/Manila date; every inserted row is audited. Run serially against the test stack (these tests insert
and delete future-dated rows in fleet.branch_rates)."""
import json
from datetime import datetime, timedelta

import httpx
import pytest

from auth_helpers import GW, customer, flush_rate_limits, staff
from helpers import PH, psql
from test_b7_branch_rates import (SEED, invoice, new_vehicle, quote, rate_of, rates_body, reserve, retire,
                                  window)

A = ("QC", "ECONOMY_SEDAN")
B = ("MKT", "FAMILY_SUV")


def manila_today():
    return datetime.now(PH).date()


def day(n: int) -> str:
    return (manila_today() + timedelta(days=n)).isoformat()


def rate(pair, daily, hourly=None):
    return {"branch": pair[0], "vehicle_class": pair[1], "daily_rate": daily,
            "overdue_hourly_rate": SEED[pair][1] if hourly is None else hourly}


def put(owner, body):
    return httpx.put(f"{GW}/api/v1/rates", headers=owner["headers"], json=body, timeout=15)


def cleanup():
    psql("DELETE FROM fleet.branch_rates WHERE effective_from > current_date")


def count_rows(pair, date) -> int:
    return int(psql(f"SELECT count(*) FROM fleet.branch_rates WHERE branch = '{pair[0]}' "
                    f"AND vehicle_class = '{pair[1]}' AND effective_from = '{date}'"))


def audit_rows(date, actor):
    out = psql(f"SELECT coalesce(json_agg(json_build_object('actor', actor, 'entity_id', entity_id, "
               f"'details', details) ORDER BY id), '[]') FROM fleet.audit_log WHERE entity = 'rate' "
               f"AND action = 'rate.schedule' AND details->>'effective_from' = '{date}' AND actor = '{actor}'")
    return json.loads(out)


def arrive(date):
    """Simulate the date arriving: move the test rows to today (Manila), as the clock would."""
    psql(f"UPDATE fleet.branch_rates SET effective_from = '{manila_today()}' WHERE effective_from = '{date}'")


@pytest.fixture(autouse=True)
def _clean():
    flush_rate_limits()
    cleanup()
    try:
        yield
    finally:
        cleanup()
        psql("DELETE FROM fleet.branch_rates WHERE effective_from = (now() AT TIME ZONE 'Asia/Manila')::date "
             "AND effective_from > '2026-12-01'")


@pytest.fixture(scope="module")
def owner():
    flush_rate_limits()
    return staff("owner_admin")


def test_put_rates_only_owner_admin(owner):
    body = {"effective_from": day(38), "rates": [rate(A, 1600)]}
    assert httpx.put(f"{GW}/api/v1/rates", json=body, timeout=15).status_code == 401
    for role in ("customer", "branch_staff", "fleet_admin", "it_admin"):
        who = customer() if role == "customer" else staff(role)
        r = httpx.put(f"{GW}/api/v1/rates", headers=who["headers"], json=body, timeout=15)
        assert r.status_code == 403, (role, r.text)
    assert count_rows(A, day(38)) == 0
    assert put(owner, body).status_code == 200


def test_put_rates_rejects_today_and_past(owner):
    for d in (manila_today().isoformat(), day(-1)):
        r = put(owner, {"effective_from": d, "rates": [rate(A, 1600)]})
        assert r.status_code == 422, (d, r.text)
    assert psql("SELECT count(*) FROM fleet.branch_rates") == "9"


def test_put_rates_future_inserted_and_audited(owner):
    d = day(30)
    r = put(owner, {"effective_from": d, "rates": [rate(A, 1600, 160), rate(B, 2800, 310)]})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["effective_from"] == d and body["currency"] == "PHP" and body["unchanged"] == []
    assert {(x["branch"], x["vehicle_class"]) for x in body["scheduled"]} == {A, B}
    a = next(x for x in body["scheduled"] if (x["branch"], x["vehicle_class"]) == A)
    assert a["daily_rate"] == 1600 and a["overdue_hourly_rate"] == 160
    assert a["previous"] == {"effective_from": "2026-12-01", "daily_rate": 1500, "overdue_hourly_rate": 150}
    assert count_rows(A, d) == 1 and count_rows(B, d) == 1
    rows = audit_rows(d, owner["user_id"])
    assert len(rows) == 2
    by_id = {row["entity_id"]: row for row in rows}
    assert set(by_id) == {f"QC:ECONOMY_SEDAN:{d}", f"MKT:FAMILY_SUV:{d}"}
    for pair, daily, hourly in ((A, 1600, 160), (B, 2800, 310)):
        row = by_id[f"{pair[0]}:{pair[1]}:{d}"]
        assert row["actor"] == owner["user_id"]
        det = row["details"]
        assert det["effective_from"] == d
        assert (float(det["before"]["daily_rate"]), float(det["before"]["overdue_hourly_rate"])) == tuple(
            float(v) for v in SEED[pair])
        assert (float(det["after"]["daily_rate"]), float(det["after"]["overdue_hourly_rate"])) == (daily, hourly)


def test_get_rates_unchanged_until_date(owner):
    d = day(31)
    assert put(owner, {"effective_from": d, "rates": [rate(A, 1777)]}).status_code == 200
    assert rate_of(rates_body(), *A) == SEED[A][0]
    admin = staff("fleet_admin")
    vid = new_vehicle(admin, "QC")
    try:
        s, e = window(2)
        q = quote(vid, s, e).json()
        assert next(ln for ln in q["lines"] if ln["code"] == "RENTAL")["unit_amount"] == SEED[A][0]
        arrive(d)
        assert rate_of(rates_body(), *A) == 1777
        s2, e2 = window(2)
        q2 = quote(vid, s2, e2).json()
        assert next(ln for ln in q2["lines"] if ln["code"] == "RENTAL")["unit_amount"] == 1777
    finally:
        cleanup()
        psql(f"DELETE FROM fleet.branch_rates WHERE effective_from = '{manila_today()}' AND daily_rate = 1777")
        retire(admin, [vid])


def test_rate_change_leaves_existing_invoice_and_reservation(owner):
    admin, cust = staff("fleet_admin"), customer()
    vid = new_vehicle(admin, "QC")
    d = day(32)
    try:
        s, e = window(2)
        res = reserve(cust, vid, s, e).json()
        before = invoice(res["invoice_id"], cust["headers"])
        assert put(owner, {"effective_from": d, "rates": [rate(A, 1888)]}).status_code == 200
        arrive(d)
        assert rate_of(rates_body(), *A) == 1888
        after = invoice(res["invoice_id"], cust["headers"])
        assert after["amount"] == before["amount"] and after["lines"] == before["lines"]
        got = httpx.get(f"{GW}/api/v1/reservations/{res['reservation_id']}", headers=cust["headers"]).json()
        assert got["amount"] == res["amount"]
    finally:
        psql(f"DELETE FROM fleet.branch_rates WHERE effective_from = '{manila_today()}' AND daily_rate = 1888")
        retire(admin, [vid])


def test_put_rates_same_values_replay_is_idempotent(owner):
    d = day(33)
    body = {"effective_from": d, "rates": [rate(A, 1650)]}
    first = put(owner, body)
    assert first.status_code == 200 and len(first.json()["scheduled"]) == 1
    n = len(audit_rows(d, owner["user_id"]))
    second = put(owner, body)
    assert second.status_code == 200, second.text
    assert second.json()["scheduled"] == [] and len(second.json()["unchanged"]) == 1
    assert len(audit_rows(d, owner["user_id"])) == n == 1 and count_rows(A, d) == 1


def test_put_rates_conflict_409_and_atomic(owner):
    d = day(34)
    assert put(owner, {"effective_from": d, "rates": [rate(A, 1700)]}).status_code == 200
    r = put(owner, {"effective_from": d, "rates": [rate(B, 2900), rate(A, 1701)]})
    assert r.status_code == 409, r.text
    assert count_rows(B, d) == 0
    assert psql(f"SELECT daily_rate FROM fleet.branch_rates WHERE branch = 'QC' "
                f"AND vehicle_class = 'ECONOMY_SEDAN' AND effective_from = '{d}'") == "1700.00"
    assert len(audit_rows(d, owner["user_id"])) == 1


@pytest.mark.parametrize("bad", [
    {"daily_rate": 0}, {"daily_rate": -5}, {"daily_rate": 1500.123}, {"daily_rate": 100001},
    {"overdue_hourly_rate": 0}, {"overdue_hourly_rate": 10001}, {"overdue_hourly_rate": 150.123},
    {"branch": "ZZZ"}, {"vehicle_class": "TRUCK"}, {"total": 1},
])
def test_put_rates_bounds_422(owner, bad):
    item = rate(A, 1600) | bad
    r = put(owner, {"effective_from": day(35), "rates": [item]})
    assert r.status_code == 422, (bad, r.text)
    assert count_rows(A, day(35)) == 0


def test_put_rates_body_shape_422(owner):
    d = day(36)
    assert put(owner, {"effective_from": d, "rates": []}).status_code == 422
    assert put(owner, {"effective_from": d, "rates": [rate(A, 1600), rate(A, 1700)]}).status_code == 422
    assert put(owner, {"effective_from": d, "rates": [rate(A, 1600)], "total": 1}).status_code == 422
    assert put(owner, {"rates": [rate(A, 1600)]}).status_code == 422
    assert put(owner, {"effective_from": "not-a-date", "rates": [rate(A, 1600)]}).status_code == 422
    assert count_rows(A, d) == 0


def test_put_rates_does_not_touch_dropoff_fees(owner):
    before = rates_body()["dropoff_fees"]
    assert put(owner, {"effective_from": day(37), "rates": [rate(A, 1600)]}).status_code == 200
    assert rates_body()["dropoff_fees"] == before
