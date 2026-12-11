"""B7X-1 (D-66): PUT /api/v1/rates/dropoff-fees. Owner only; rows are append-only, start on a FUTURE
Asia/Manila date and need a real amount; every inserted row is audited. GET /rates shows the fee in force
today. Run serially against the test stack: these tests insert and delete dated rows in fleet.dropoff_fees
(the matrix must end with only the 3 NULL backfill rows dated 2026-12-01)."""
import json
from datetime import datetime, timedelta

import httpx
import pytest

from auth_helpers import GW, customer, flush_rate_limits, staff
from helpers import PH, psql
from test_b4_rental import desk, do_return, make_ready, release, wait_until
from test_b7_branch_rates import invoice, new_vehicle, quote, rates_body, reserve, retire, window

QM = ("QC", "MKT")          # stored as branch_a = MKT, branch_b = QC
QN = ("QC", "NAIA")         # stored as branch_a = NAIA, branch_b = QC
MN = ("MKT", "NAIA")
BACKFILL = "2026-12-01"


def manila_today():
    return datetime.now(PH).date()


def day(n: int) -> str:
    return (manila_today() + timedelta(days=n)).isoformat()


def item(pair, fee):
    return {"from": pair[0], "to": pair[1], "fee": fee}


def put(owner, body):
    return httpx.put(f"{GW}/api/v1/rates/dropoff-fees", headers=owner["headers"], json=body, timeout=15)


def cleanup():
    psql(f"DELETE FROM fleet.dropoff_fees WHERE effective_from <> '{BACKFILL}'")


def stored(pair, date) -> int:
    a, b = sorted(pair)
    return int(psql(f"SELECT count(*) FROM fleet.dropoff_fees WHERE branch_a = '{a}' AND branch_b = '{b}' "
                    f"AND effective_from = '{date}'"))


def insert_row(pair, date, fee):
    a, b = sorted(pair)
    psql(f"INSERT INTO fleet.dropoff_fees (branch_a, branch_b, effective_from, fee) "
         f"VALUES ('{a}', '{b}', '{date}', {fee})")


def fee_of(body, pair):
    return next(f for f in body["dropoff_fees"] if {f["from"], f["to"]} == set(pair))


def audit_rows(date, actor):
    out = psql(f"SELECT coalesce(json_agg(json_build_object('actor', actor, 'entity_id', entity_id, "
               f"'details', details) ORDER BY id), '[]') FROM fleet.audit_log WHERE entity = 'dropoff_fee' "
               f"AND action = 'dropoff_fee.schedule' AND details->>'effective_from' = '{date}' AND actor = '{actor}'")
    return json.loads(out)


@pytest.fixture(autouse=True)
def _clean():
    flush_rate_limits()
    cleanup()
    try:
        yield
    finally:
        cleanup()


@pytest.fixture(scope="module")
def owner():
    flush_rate_limits()
    return staff("owner_admin")


def test_put_fees_owner_only(owner):
    body = {"effective_from": day(40), "fees": [item(QM, 500)]}
    assert httpx.put(f"{GW}/api/v1/rates/dropoff-fees", json=body, timeout=15).status_code == 401
    for role in ("customer", "branch_staff", "fleet_admin"):
        who = customer() if role == "customer" else staff(role)
        r = httpx.put(f"{GW}/api/v1/rates/dropoff-fees", headers=who["headers"], json=body, timeout=15)
        assert r.status_code == 403, (role, r.text)
    assert stored(QM, day(40)) == 0
    assert put(owner, body).status_code == 200


def test_put_fees_today_or_past_422(owner):
    for d in (manila_today().isoformat(), day(-1)):
        r = put(owner, {"effective_from": d, "fees": [item(QM, 500)]})
        assert r.status_code == 422, (d, r.text)
        assert stored(QM, d) == 0


@pytest.mark.parametrize("fees,extra", [
    ([item(QM, None)], {}),
    ([item(QM, -1)], {}),
    ([item(QM, 100001)], {}),
    ([item(QM, 500.123)], {}),
    ([item(("QC", "QC"), 500)], {}),
    ([item(QM, 500), item(("MKT", "QC"), 600)], {}),          # the same pair in either order
    ([item(QM, 500) | {"currency": "PHP"}], {}),
    ([item(("QC", "ZZZ"), 500)], {}),
    ([], {}),
    ([item(QM, 500)], {"total": 1}),
])
def test_put_fees_validation_422(owner, fees, extra):
    r = put(owner, {"effective_from": day(41), "fees": fees} | extra)
    assert r.status_code == 422, (fees, extra, r.text)
    assert psql("SELECT count(*) FROM fleet.dropoff_fees") == "3"


def test_put_fees_missing_date_422(owner):
    assert put(owner, {"fees": [item(QM, 500)]}).status_code == 422
    assert psql("SELECT count(*) FROM fleet.dropoff_fees") == "3"


def test_put_fees_schedules_and_get_still_shows_current(owner):
    d = day(30)
    r = put(owner, {"effective_from": d, "fees": [item(QM, 500), item(("NAIA", "MKT"), 750)]})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["effective_from"] == d and body["currency"] == "PHP" and body["unchanged"] == []
    by_pair = {(x["from"], x["to"]): x for x in body["scheduled"]}
    assert by_pair[QM] == {"from": "QC", "to": "MKT", "fee": 500.0, "previous": {"effective_from": BACKFILL, "fee": None}}
    assert by_pair[MN]["fee"] == 750.0                       # reported in branch display order
    assert stored(QM, d) == 1 and stored(MN, d) == 1
    got = rates_body()
    assert fee_of(got, QM)["fee"] is None and fee_of(got, QM)["effective_from"] == BACKFILL
    assert all(f["fee"] is None for f in got["dropoff_fees"])  # nothing in force yet


def test_put_fees_replay_is_unchanged(owner):
    d = day(31)
    body = {"effective_from": d, "fees": [item(QM, 500)]}
    first = put(owner, body)
    assert first.status_code == 200 and len(first.json()["scheduled"]) == 1
    n = len(audit_rows(d, owner["user_id"]))
    second = put(owner, body)
    assert second.status_code == 200, second.text
    assert second.json()["scheduled"] == [] and second.json()["unchanged"] == [item(QM, 500.0)]
    assert len(audit_rows(d, owner["user_id"])) == n == 1 and stored(QM, d) == 1


def test_put_fees_conflict_rolls_back_all(owner):
    d = day(32)
    assert put(owner, {"effective_from": d, "fees": [item(QM, 500)]}).status_code == 200
    r = put(owner, {"effective_from": d, "fees": [item(QN, 700), item(QM, 501)]})
    assert r.status_code == 409, r.text
    j = r.json()
    assert j["from"] == "QC" and j["to"] == "MKT" and j["effective_from"] == d
    assert stored(QN, d) == 0
    assert psql(f"SELECT fee FROM fleet.dropoff_fees WHERE branch_a = 'MKT' AND branch_b = 'QC' "
                f"AND effective_from = '{d}'") == "500.00"
    assert len(audit_rows(d, owner["user_id"])) == 1


def test_put_fees_audit_before_after(owner):
    d, d2 = day(33), day(34)
    assert put(owner, {"effective_from": d, "fees": [item(QM, 500)]}).status_code == 200
    r = put(owner, {"effective_from": d2, "fees": [item(QM, 650)]})
    assert r.status_code == 200, r.text
    assert r.json()["scheduled"][0]["previous"] == {"effective_from": d, "fee": 500.0}
    first, = audit_rows(d, owner["user_id"])
    assert first["entity_id"] == f"MKT:QC:{d}" and first["actor"] == owner["user_id"]
    assert first["details"] == {"effective_from": d, "before": {"effective_from": BACKFILL, "fee": None},
                                "after": {"fee": 500.0}}
    second, = audit_rows(d2, owner["user_id"])
    assert second["entity_id"] == f"MKT:QC:{d2}"
    assert second["details"]["before"] == {"effective_from": d, "fee": 500.0}
    assert second["details"]["after"] == {"fee": 650.0}


def test_fee_in_force_by_manila_date(owner):
    admin = staff("fleet_admin")
    vid = new_vehicle(admin, "QC")
    try:
        insert_row(QM, day(-1), 300)
        insert_row(QM, manila_today().isoformat(), 450)
        insert_row(QM, day(3), 999)                      # not in force yet
        got = fee_of(rates_body(), QM)
        assert got["fee"] == 450.0 and got["effective_from"] == manila_today().isoformat()
        s, e = window(2)
        q = quote(vid, s, e, return_branch="MKT").json()
        drop = next(ln for ln in q["lines"] if ln["code"] == "DROPOFF")
        assert drop["amount"] == 450.0 and q["dropoff_fee_pending"] is False
        assert q["amount"] == 2 * 1500 + 450
    finally:
        cleanup()
        retire(admin, [vid])


def test_old_invoice_unchanged_after_fee_change():
    admin, cust = staff("fleet_admin"), customer()
    vid = new_vehicle(admin, "QC")
    try:
        insert_row(QM, manila_today().isoformat(), 450)
        s, e = window(2)
        res = reserve(cust, vid, s, e, return_branch="MKT").json()
        before = invoice(res["invoice_id"], cust["headers"])
        assert before["amount"] == res["amount"] == 2 * 1500 + 450
        psql(f"UPDATE fleet.dropoff_fees SET fee = 600 WHERE effective_from = '{manila_today()}'")
        assert fee_of(rates_body(), QM)["fee"] == 600.0
        after = invoice(res["invoice_id"], cust["headers"])
        assert after["amount"] == before["amount"] and after["lines"] == before["lines"]
    finally:
        cleanup()
        retire(admin, [vid])


def return_invoice_lines(res_id) -> list[str]:
    out = psql("SELECT l.code || ':' || l.amount FROM billing.invoice_lines l JOIN billing.invoices i "
               f"ON i.id = l.invoice_id WHERE i.reservation_id = '{res_id}' AND i.kind = 'RETURN' ORDER BY l.id")
    return out.splitlines()


def test_return_to_planned_branch_keeps_booked_fee():
    """Fee set at booking (450), raised to 600 before the car comes back where it was planned: no extra."""
    try:
        insert_row(QM, manila_today().isoformat(), 450)
        w = make_ready(branch="QC", return_branch="MKT")
        assert release(w).status_code == 200
        psql(f"UPDATE fleet.dropoff_fees SET fee = 600 WHERE effective_from = '{manila_today()}'")
        r = do_return(w, return_branch="MKT")
        assert r.status_code == 200, r.text
        b = r.json()
        assert b["return_invoice"] is None and b["dropoff_pending"] is False
        assert return_invoice_lines(w["res"]["reservation_id"]) == []
    finally:
        cleanup()


def test_cross_branch_return_still_has_dropoff_line():
    """Planned MKT (fee 450 paid), the car comes back at NAIA (QC-NAIA fee 700 now): pay the difference."""
    try:
        insert_row(QM, manila_today().isoformat(), 450)
        insert_row(QN, manila_today().isoformat(), 700)
        w = make_ready(branch="QC", return_branch="MKT")
        assert release(w).status_code == 200
        r = do_return(w, return_branch="NAIA")
        assert r.status_code == 200, r.text
        assert r.json()["dropoff_pending"] is False
        lines = wait_until(lambda: return_invoice_lines(w["res"]["reservation_id"]), "return invoice lines")
        assert lines == ["DROPOFF:250.00"]
    finally:
        cleanup()


def test_fee_unset_at_booking_is_charged_at_the_fee_in_force_on_return():
    try:
        w = make_ready(branch="QC", return_branch="MKT")          # QC-MKT is NULL: nothing charged at booking
        assert release(w).status_code == 200
        insert_row(QM, manila_today().isoformat(), 450)
        r = do_return(w, return_branch="MKT")
        assert r.status_code == 200, r.text
        lines = wait_until(lambda: return_invoice_lines(w["res"]["reservation_id"]), "return invoice lines")
        assert lines == ["DROPOFF:450.00"]
    finally:
        cleanup()
