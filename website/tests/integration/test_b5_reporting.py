"""B5-3 reporting read model, dashboard and CSV (FR-RPT-001/002). Needs the stack up.

The read model only knows events from the day its queue existed, so the numbers are checked as DELTAS: the
dashboard's change over a seeded dataset must equal the change measured on the owning services' own tables
(billing, booking, rental, fleet) with plain SQL."""
import csv
import io
import json
import sys
import time
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services"))
from reporting import util  # noqa: E402

from auth_helpers import GW, customer, flush_rate_limits
from b5_helpers import run_job
from helpers import GATEWAY, PH, free_sim_base, new_key, psql, rabbit_publish
from test_b4_rental import (desk, do_return, fleet_admin, fresh_vehicle, make_ready, owner, release,
                            verified_customer, wait_until)
from test_b5_dlq import it

REPORTING = "http://127.0.0.1:8008"


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield


_TODAY = datetime.now(PH).date()          # fixed when the module loads: a run that crosses Manila midnight must not move the window


def today():
    return _TODAY


def window(d_from=None, d_to=None):
    """Default: yesterday..tomorrow (Manila), so every event of the run falls inside whatever the clock says."""
    d_from = d_from or _TODAY - timedelta(days=1)
    d_to = d_to or _TODAY + timedelta(days=1)
    return util.period(d_from, d_to)


def dash(d_from=None, d_to=None, who=None, **extra):
    d_from = d_from or _TODAY - timedelta(days=1)
    d_to = d_to or _TODAY + timedelta(days=1)
    r = httpx.get(f"{GW}/api/v1/reports/dashboard", headers=(who or owner())["headers"], timeout=20,
                  params={"from": d_from.isoformat(), "to": d_to.isoformat(), **extra})
    assert r.status_code == 200, r.text
    return r.json()


def iso(t):
    return t.isoformat()


# Shipped definition: a payment counts when billing announced it (billing.payment.confirmed); a refund counts when
# the payment it returns counted. Late, duplicate and wrong-amount payments (refunded at once) are not revenue.
CONFIRMED = ("EXISTS (SELECT 1 FROM billing.outbox o WHERE o.routing_key = 'billing.payment.confirmed' "
             "AND o.payload->>'gatewayRef' = {ref})")


def source_numbers() -> dict:
    """Plain SQL on the owning services' tables for today's window (the independent side of every check)."""
    ws, we = window()
    w = f"'{iso(ws)}'", f"'{iso(we)}'"
    def box(col):
        return f"{col} >= {w[0]} AND {col} < {w[1]}"
    def num(sql):
        return Decimal(psql(sql) or "0")
    return {
        "created": int(psql(f"SELECT count(*) FROM booking.outbox WHERE routing_key = 'booking.created' AND {box('created_at')}")),
        "confirmed": int(psql(f"SELECT count(*) FROM booking.outbox WHERE routing_key = 'booking.confirmed' AND {box('created_at')}")),
        "cancelled": int(psql(f"SELECT count(*) FROM booking.outbox WHERE routing_key = 'booking.cancelled' AND {box('created_at')}")),
        "paid": num(f"SELECT coalesce(sum(p.amount), 0) FROM billing.payments p WHERE {box('p.received_at')} AND {CONFIRMED.format(ref='p.gateway_ref')}"),
        "paid_return": num(f"SELECT coalesce(sum(p.amount), 0) FROM billing.payments p JOIN billing.invoices i ON i.id = p.invoice_id "
                           f"WHERE i.kind = 'RETURN' AND {box('p.received_at')} AND {CONFIRMED.format(ref='p.gateway_ref')}"),
        "refunded": num(f"SELECT coalesce(sum(amount), 0) FROM billing.refunds WHERE status = 'REFUNDED' AND {box('completed_at')} AND {CONFIRMED.format(ref='payment_gateway_ref')}"),
        "overdue": int(psql("SELECT count(*) FROM rental.rentals WHERE overdue_at IS NOT NULL AND returned_at IS NULL")),
        "outstanding_n": int(psql("SELECT count(*) FROM billing.invoices WHERE kind = 'RETURN' AND status = 'PENDING'")),
        "outstanding_amt": num("SELECT coalesce(sum(amount), 0) FROM billing.invoices WHERE kind = 'RETURN' AND status = 'PENDING'"),
    }


def dash_numbers() -> dict:
    d = dash()
    return {"created": d["bookings"]["created"], "confirmed": d["bookings"]["confirmed"],
            "cancelled": d["bookings"]["cancelled"], "paid": Decimal(str(d["revenue"]["paid"])),
            "paid_return": Decimal(str(d["revenue"]["return"])), "refunded": Decimal(str(d["revenue"]["refunded"])),
            "overdue": d["overdue"]["count"], "outstanding_n": d["outstanding_return_charges"]["count"],
            "outstanding_amt": Decimal(str(d["outstanding_return_charges"]["amount"]))}


def deltas(a: dict, b: dict) -> dict:
    return {k: b[k] - a[k] for k in a}


# ---- who may read what ----------------------------------------------------------------------
def test_dashboard_and_csv_are_owner_admin_only_and_fleet_status_also_fleet_admin():
    q = {"from": today().isoformat(), "to": today().isoformat()}
    for path, extra in (("dashboard", {}), ("export.csv", {"type": "bookings"})):
        url = f"{GW}/api/v1/reports/{path}"
        assert httpx.get(url, params=q | extra, timeout=15).status_code == 401
        for who in (customer(), desk("QC"), fleet_admin(), it()):
            assert httpx.get(url, headers=who["headers"], params=q | extra, timeout=15).status_code == 403, path
        assert httpx.get(url, headers=owner()["headers"], params=q | extra, timeout=20).status_code == 200
    fs = f"{GW}/api/v1/reports/fleet-status"
    assert httpx.get(fs, timeout=15).status_code == 401
    for who in (customer(), desk("QC"), it()):
        assert httpx.get(fs, headers=who["headers"], timeout=15).status_code == 403
    for who in (owner(), fleet_admin()):
        assert httpx.get(fs, headers=who["headers"], timeout=15).status_code == 200
    # the service itself refuses a caller with no identity
    assert httpx.get(f"{REPORTING}/v1/reports/dashboard", params=q, timeout=10).status_code == 403


def test_periods_are_validated():
    h = owner()["headers"]
    def get(frm, to, **extra):
        return httpx.get(f"{GW}/api/v1/reports/dashboard", headers=h, params={"from": frm, "to": to, **extra}, timeout=15)
    assert get("2026-12-02", "2026-12-01").status_code == 422
    assert get("2026-01-01", "2027-01-02").status_code == 422                  # 367 days
    assert get("2026-01-01", "2026-12-31").status_code == 200                  # 365 days
    assert get("nonsense", "2026-12-31").status_code == 422
    assert get("2026-12-01", "2026-12-02", branch="XX").status_code == 422
    csv_url = f"{GW}/api/v1/reports/export.csv"
    assert httpx.get(csv_url, headers=h, params={"type": "customers", "from": "2026-12-01", "to": "2026-12-02"},
                     timeout=15).status_code == 422
    assert httpx.get(csv_url, headers=h, params={"type": "bookings", "from": "2025-01-01", "to": "2026-12-31"},
                     timeout=15).status_code == 422


# ---- numbers match the owning services' own tables -----------------------------------------------
def test_dashboard_numbers_match_sql_on_a_seeded_dataset():
    before_src, before_dash = source_numbers(), dash_numbers()
    cust = verified_customer()
    # A: paid booking.  B: paid, then cancelled by the customer (full refund).  C: unpaid, cancelled.
    a = make_ready(cust=cust)
    b = make_ready(cust=cust)
    c = make_ready(cust=cust, paid=False)
    for w in (b, c):
        r = httpx.post(f"{GW}/api/v1/reservations/{w['res']['reservation_id']}/cancel",
                       headers={**cust["headers"], "Idempotency-Key": new_key()}, timeout=20)
        assert r.status_code == 200, r.text
    wait_until(lambda: psql(f"SELECT status FROM billing.refunds WHERE invoice_id = '{b['res']['invoice_id']}'") == "REFUNDED",
               "refund completed", timeout=40)
    # D: released, returned 4 h late; the RETURN invoice is outstanding, then paid.
    d = make_ready(cust=cust)
    assert release(d).status_code == 200
    psql(f"UPDATE rental.rentals SET end_at = now() - interval '3 hours 30 minutes' WHERE id = '{d['rental_id']}'")
    ret = do_return(d)
    assert ret.status_code == 200, ret.text
    inv = ret.json()["return_invoice"]
    # E: a rental that goes overdue and stays out (simulated clock), returned at the end of the test
    e = make_ready(cust=cust)
    assert release(e).status_code == 200
    base = free_sim_base()
    psql(f"UPDATE rental.rentals SET end_at = '{iso(base - timedelta(minutes=90))}' WHERE id = '{e['rental_id']}'")
    run_job(base, "overdue")

    def settled():
        s, r = source_numbers(), dash_numbers()
        return (deltas(before_src, s) == deltas(before_dash, r)) and s["outstanding_n"] > before_src["outstanding_n"]
    wait_until(settled, "dashboard deltas equal the SQL deltas (outstanding return charge present)", timeout=40)
    src, rep = deltas(before_src, source_numbers()), deltas(before_dash, dash_numbers())
    assert src == rep, (src, rep)
    # the dataset itself: 4 created (+E = 5 incl. d, e), 4 confirmed, 2 cancelled, money > 0
    assert rep["created"] == 5 and rep["confirmed"] == 4 and rep["cancelled"] == 2
    assert rep["paid"] == Decimal(str(a["res"]["amount"])) + Decimal(str(b["res"]["amount"])) \
        + Decimal(str(d["res"]["amount"])) + Decimal(str(e["res"]["amount"]))
    assert rep["refunded"] == Decimal(str(b["res"]["amount"]))
    assert rep["overdue"] == 1
    assert rep["outstanding_n"] == 1 and rep["outstanding_amt"] == Decimal(str(inv["amount"]))
    # pay the RETURN invoice: it leaves "outstanding" and shows as return revenue
    paid = httpx.post(f"{GATEWAY}/simulate/pay", timeout=15, json={
        "invoice_id": inv["invoice_id"], "amount": inv["amount"], "gatewayRef": "GW-" + uuid.uuid4().hex, "mode": "valid"})
    assert paid.status_code == 200, paid.text
    wait_until(lambda: dash_numbers()["outstanding_n"] == before_dash["outstanding_n"], "outstanding return charge cleared")
    after = deltas(before_dash, dash_numbers())
    assert after["paid_return"] == Decimal(str(inv["amount"])) == deltas(before_src, source_numbers())["paid_return"]
    # E comes back: overdue count drops again
    assert do_return(e).status_code == 200
    wait_until(lambda: dash_numbers()["overdue"] == before_dash["overdue"], "overdue count back")
    d2 = dash()
    assert d2["revenue"]["net"] == round(d2["revenue"]["paid"] - d2["revenue"]["refunded"], 2)


def test_fleet_status_matches_the_fleet_table():
    fresh_vehicle("MKT", "FAMILY_SUV")
    def counts_from_report():
        r = httpx.get(f"{GW}/api/v1/reports/fleet-status", headers=owner()["headers"], timeout=15).json()["items"]
        out = {}
        for i in r:
            out[(i["branch"], i["status"])] = out.get((i["branch"], i["status"]), 0) + i["count"]
        return out
    def counts_from_fleet():
        rows = psql("SELECT branch || '|' || status || '|' || count(*) FROM fleet.vehicles GROUP BY branch, status").splitlines()
        return {(r.split("|")[0], r.split("|")[1]): int(r.split("|")[2]) for r in rows}
    wait_until(lambda: counts_from_report() == counts_from_fleet(), "fleet status equals fleet.vehicles", timeout=30)
    dashed = dash(branch="MKT")
    assert {x["branch"] for x in dashed["fleet_status"]} == {"MKT"}


# ---- utilisation ---------------------------------------------------------------------------------
def test_utilisation_counts_rented_hours_inside_the_period_per_branch_and_class():
    vid = fresh_vehicle("QC", "ECONOMY_SEDAN")
    wait_until(lambda: psql(f"SELECT 1 FROM reporting.vehicles WHERE vehicle_id = {vid}"), "reporting knows the vehicle")
    def row(d):
        return next(u for u in d["utilisation"] if u["branch"] == "QC" and u["vehicle_class"] == "ECONOMY_SEDAN")
    d_from = today() - timedelta(days=1)
    before = row(dash(d_from, today()))
    now = datetime.now(timezone.utc)
    rid, res = str(uuid.uuid4()), str(uuid.uuid4())
    rabbit_publish("rental.released", {"rental_id": rid, "reservation_id": res, "vehicle_id": vid,
                                       "customer_id": "x", "released_at": iso(now - timedelta(hours=10)),
                                       "branch": "QC"}, f"rental.released:{rid}")
    # open rental first: it counts up to "now"
    wait_until(lambda: psql(f"SELECT 1 FROM reporting.rentals WHERE rental_id = '{rid}'"), "released event applied")
    rabbit_publish("rental.returned", {"rental_id": rid, "reservation_id": res, "vehicle_id": vid, "customer_id": "x",
                                       "return_branch": "QC", "returned_at": iso(now - timedelta(hours=4)),
                                       "hours_late": 0}, f"rental.returned:{rid}")
    wait_until(lambda: psql(f"SELECT returned_at IS NOT NULL FROM reporting.rentals WHERE rental_id = '{rid}'") == "t",
               "returned event applied")
    after = row(dash(d_from, today()))
    assert after["rented_hours"] - before["rented_hours"] == pytest.approx(6.0, abs=0.02)
    assert after["vehicles"] >= before["vehicles"] >= 1
    assert after["utilisation_pct"] == util.utilisation_pct(after["rented_hours"], after["available_hours"])
    assert after["band"] == util.band(after["utilisation_pct"])
    # a rental that began before the period only counts the part inside it (the default window starts yesterday)
    rid2, res2 = str(uuid.uuid4()), str(uuid.uuid4())
    t_in = now - timedelta(hours=1)
    ws = window()[0]
    b2 = row(dash())
    rabbit_publish("rental.returned", {"rental_id": rid2, "reservation_id": res2, "vehicle_id": vid, "customer_id": "x",
                                       "return_branch": "QC", "returned_at": iso(t_in), "hours_late": 0},
                   f"rental.returned:{rid2}")
    rabbit_publish("rental.released", {"rental_id": rid2, "reservation_id": res2, "vehicle_id": vid, "customer_id": "x",
                                       "released_at": iso(now - timedelta(days=5)), "branch": "QC"},
                   f"rental.released:{rid2}")                              # arrives after the return: still one row
    wait_until(lambda: psql(f"SELECT released_at IS NOT NULL AND returned_at IS NOT NULL FROM reporting.rentals "
                            f"WHERE rental_id = '{rid2}'") == "t", "out-of-order release and return")
    a2 = row(dash())
    we = window()[1]
    inside = max(0.0, (min(t_in, we) - max(now - timedelta(days=5), ws)).total_seconds() / 3600)
    assert a2["rented_hours"] - b2["rented_hours"] == pytest.approx(inside, abs=0.02)


# ---- the consumer: duplicates, order, versions, poison ---------------------------------------------
def test_duplicate_and_out_of_order_events_leave_one_correct_row():
    inv, res, ref = str(uuid.uuid4()), str(uuid.uuid4()), "GW-" + uuid.uuid4().hex
    pay = {"invoice_id": inv, "reservation_id": res, "customer_id": "x", "amount": 321.5, "kind": "RESERVATION",
           "provider": "GCASH", "gatewayRef": ref}
    for _ in range(3):
        rabbit_publish("billing.payment.confirmed", pay, f"billing.payment.confirmed:{ref}")
    wait_until(lambda: psql(f"SELECT count(*) FROM reporting.payments WHERE gateway_ref = '{ref}'") == "1", "payment row")
    time.sleep(1.0)
    assert psql(f"SELECT count(*) || '|' || sum(amount) FROM reporting.payments WHERE gateway_ref = '{ref}'") == "1|321.50"
    # cancelled arrives BEFORE confirmed: the booking stays cancelled
    r2 = str(uuid.uuid4())
    rabbit_publish("booking.cancelled", {"reservation_id": r2, "vehicle_id": 1, "customer_id": "x", "reason": "CUSTOMER"},
                   f"booking.cancelled:{r2}")
    wait_until(lambda: psql(f"SELECT status FROM reporting.bookings WHERE reservation_id = '{r2}'") == "CANCELLED", "cancelled")
    rabbit_publish("booking.confirmed", {"reservation_id": r2, "vehicle_id": 1, "customer_id": "x",
                                         "start": "2030-01-01T08:00:00+08:00", "end": "2030-01-02T08:00:00+08:00",
                                         "pickup_branch": "QC", "return_branch": "QC", "vehicle_class": "FAMILY_SUV"},
                   f"booking.confirmed:{r2}")
    wait_until(lambda: psql(f"SELECT vehicle_class FROM reporting.bookings WHERE reservation_id = '{r2}'") == "FAMILY_SUV",
               "late confirmed applied")
    assert psql(f"SELECT status FROM reporting.bookings WHERE reservation_id = '{r2}'") == "CANCELLED"
    # an older vehicle version never overwrites a newer one
    vid = 900000 + uuid.uuid4().int % 90000
    v = {"id": vid, "plate": "V" + uuid.uuid4().hex[:7], "vehicle_class": "ECONOMY_SEDAN", "branch": "QC",
         "odometer_km": 1, "status": "MAINTENANCE", "version": 5}
    rabbit_publish("fleet.vehicle.upserted", v, f"fleet.vehicle.upserted:{vid}:5")
    wait_until(lambda: psql(f"SELECT status FROM reporting.vehicles WHERE vehicle_id = {vid}") == "MAINTENANCE", "v5")
    rabbit_publish("fleet.vehicle.upserted", v | {"status": "AVAILABLE", "version": 3}, f"fleet.vehicle.upserted:{vid}:3")
    time.sleep(1.0)
    assert psql(f"SELECT status || '|' || version FROM reporting.vehicles WHERE vehicle_id = {vid}") == "MAINTENANCE|5"
    psql(f"DELETE FROM reporting.vehicles WHERE vehicle_id = {vid}")     # synthetic vehicle: keep fleet counts true


def test_a_malformed_event_ends_in_the_reporting_dlq_where_it_admin_can_see_it():
    mid = f"booking.confirmed:poison-{uuid.uuid4()}"
    rabbit_publish("booking.confirmed", {"no_reservation_id": True}, mid)
    h = it()["headers"]
    def found():
        r = httpx.get(f"{GW}/api/v1/admin/dlq/reporting.q.dlq/messages", headers=h, params={"limit": 100}, timeout=15).json()
        return next((i for i in r["items"] if i["message_id"] == mid), None)
    item = wait_until(found, "poison message in reporting.q.dlq", timeout=30)
    assert item["original_routing_key"] == "booking.confirmed" and "KeyError" in item["error"] and item["retries"] == 3
    # clean up: it is poison, replaying would only fail again; leave the queue as we found it
    assert httpx.post(f"{GW}/api/v1/admin/dlq/reporting.q.dlq/replay", headers=h, json={"message_id": mid},
                      timeout=30).status_code == 200


# ---- CSV -------------------------------------------------------------------------------------------------
def get_csv(kind, d_from=None, d_to=None):
    d_from = d_from or _TODAY - timedelta(days=1)
    d_to = d_to or _TODAY + timedelta(days=1)
    return httpx.get(f"{GW}/api/v1/reports/export.csv", headers=owner()["headers"], timeout=30,
                     params={"type": kind, "from": d_from.isoformat(), "to": d_to.isoformat()})


def test_csv_export_bookings_and_payments_without_personal_data_and_audited():
    cust = verified_customer()
    a = make_ready(cust=cust)
    b = make_ready(cust=cust)
    assert httpx.post(f"{GW}/api/v1/reservations/{b['res']['reservation_id']}/cancel",
                      headers={**cust["headers"], "Idempotency-Key": new_key()}, timeout=20).status_code == 200
    wait_until(lambda: psql(f"SELECT status FROM billing.refunds WHERE invoice_id = '{b['res']['invoice_id']}'") == "REFUNDED",
               "refund completed", timeout=40)
    # a hostile class name that reached the read model (it cannot come from the API, but the export must not trust it)
    evil_res = str(uuid.uuid4())
    rabbit_publish("booking.confirmed", {"reservation_id": evil_res, "vehicle_id": 1, "customer_id": "x",
                                         "start": "2030-01-01T08:00:00+08:00", "end": "2030-01-02T08:00:00+08:00",
                                         "pickup_branch": "QC", "return_branch": "QC", "vehicle_class": "=1+1"},
                   f"booking.confirmed:{evil_res}")
    wait_until(lambda: psql(f"SELECT 1 FROM reporting.bookings WHERE reservation_id = '{evil_res}'"), "evil row")
    wait_until(lambda: psql(f"SELECT 1 FROM reporting.payments WHERE invoice_id = '{a['res']['invoice_id']}'") and
               psql(f"SELECT 1 FROM reporting.refunds WHERE invoice_id = '{b['res']['invoice_id']}'"), "payment and refund known")

    r = get_csv("bookings")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv")
    assert r.headers["content-disposition"].startswith("attachment; filename=")
    rows = list(csv.DictReader(io.StringIO(r.text)))
    assert list(rows[0]) == ["reservation_id", "status", "vehicle_class", "pickup_branch", "return_branch", "start_at",
                             "end_at", "created_at", "confirmed_at", "cancelled_at"]
    by_id = {x["reservation_id"]: x for x in rows}
    assert by_id[a["res"]["reservation_id"]]["status"] == "CONFIRMED"
    assert by_id[b["res"]["reservation_id"]]["status"] == "CANCELLED" and by_id[b["res"]["reservation_id"]]["cancelled_at"]
    assert by_id[a["res"]["reservation_id"]]["pickup_branch"] == "QC"
    assert by_id[evil_res]["vehicle_class"] == "'=1+1"                       # CSV-injection guard
    for banned in (cust["email"], cust["user_id"], "licence", "mobile", "address", "09171234567"):
        assert banned not in r.text

    p = get_csv("payments")
    prow = list(csv.DictReader(io.StringIO(p.text)))
    assert list(prow[0]) == ["record_type", "reference", "invoice_id", "reservation_id", "kind", "amount", "occurred_at"]
    pay_a = next(x for x in prow if x["invoice_id"] == a["res"]["invoice_id"])
    assert pay_a["record_type"] == "PAYMENT" and pay_a["kind"] == "RESERVATION" and Decimal(pay_a["amount"]) == Decimal(str(a["res"]["amount"]))
    refund_b = next(x for x in prow if x["invoice_id"] == b["res"]["invoice_id"] and x["record_type"] == "REFUND")
    assert Decimal(refund_b["amount"]) == -Decimal(str(b["res"]["amount"]))      # a refund stays a negative number
    assert cust["email"] not in p.text and cust["user_id"] not in p.text
    # the sum of the file equals the dashboard's net revenue for the same day
    net = sum(Decimal(x["amount"]) for x in prow)
    assert float(net) == dash()["revenue"]["net"]
    # who exported what is audited
    assert int(psql(f"SELECT count(*) FROM reporting.audit_log WHERE action = 'report.export' "
                    f"AND actor = '{owner()['user_id']}' AND entity_id IN ('bookings', 'payments')")) >= 2


# ---- review fixes ------------------------------------------------------------------------------------
def test_a_refund_of_a_payment_that_was_never_counted_does_not_reduce_revenue():
    """Billing refunds a late payment (hold expired, duplicate, wrong amount) although no payment.confirmed was sent."""
    def refunded():
        return dash_numbers()["refunded"]
    before = refunded()
    rid, inv, res = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
    ref = "GW-" + uuid.uuid4().hex
    rabbit_publish("billing.refund.completed", {"refund_id": rid, "invoice_id": inv, "reservation_id": res, "amount": 777.0,
                                                "reason": "HOLD_EXPIRED", "customer_id": "x", "payment_gateway_ref": ref},
                   f"billing.refund.completed:{rid}")
    wait_until(lambda: psql(f"SELECT 1 FROM reporting.refunds WHERE refund_id = '{rid}'"), "refund stored")
    assert refunded() == before                                       # its payment never counted: no effect
    # the payment event arrives LATER (refund first, payment second): now the refund counts, at query time
    rabbit_publish("billing.payment.confirmed", {"invoice_id": inv, "reservation_id": res, "customer_id": "x",
                                                 "amount": 777.0, "kind": "RESERVATION", "provider": "GCASH",
                                                 "gatewayRef": ref}, f"billing.payment.confirmed:{ref}")
    wait_until(lambda: refunded() == before + Decimal("777.0"), "refund counts once its payment is known")


def test_a_void_before_the_return_event_and_an_extension_before_the_booking_are_not_lost():
    inv, res = str(uuid.uuid4()), str(uuid.uuid4())
    rabbit_publish("billing.invoice.voided", {"invoice_id": inv, "reservation_id": res, "customer_id": "x", "reason": "FULLY_WAIVED"},
                   f"billing.invoice.voided:{inv}")
    wait_until(lambda: psql(f"SELECT 1 FROM reporting.voided_invoices WHERE invoice_id = '{inv}'"), "void recorded")
    rid = str(uuid.uuid4())
    rabbit_publish("rental.returned", {"rental_id": rid, "reservation_id": res, "vehicle_id": 1, "customer_id": "x",
                                       "return_branch": "QC", "returned_at": iso(datetime.now(timezone.utc)), "hours_late": 2,
                                       "return_invoice_id": inv, "return_invoice_amount": 500.0,
                                       "return_invoice_status": "PENDING"}, f"rental.returned:{rid}")
    wait_until(lambda: psql(f"SELECT status FROM reporting.return_invoices WHERE invoice_id = '{inv}'") == "VOID",
               "invoice stays void")
    r2 = str(uuid.uuid4())
    rabbit_publish("booking.extended", {"reservation_id": r2, "vehicle_id": 1, "customer_id": "x",
                                        "new_end": "2030-01-09T08:00:00+08:00"}, f"booking.extended:{r2}:x")
    wait_until(lambda: psql(f"SELECT 1 FROM reporting.bookings WHERE reservation_id = '{r2}'"), "extension stored")
    rabbit_publish("booking.created", {"reservation_id": r2, "vehicle_id": 1, "start": "2030-01-01T08:00:00+08:00",
                                       "end": "2030-01-03T08:00:00+08:00", "pickup_branch": "QC", "return_branch": "QC"},
                   f"booking.created:{r2}")
    wait_until(lambda: psql(f"SELECT status FROM reporting.bookings WHERE reservation_id = '{r2}'") == "PENDING"
               and psql(f"SELECT created_at IS NULL FROM reporting.bookings WHERE reservation_id = '{r2}'") in ("t", "f"), "created")
    time.sleep(0.8)
    assert psql(f"SELECT end_at = '2030-01-09T08:00:00+08:00'::timestamptz FROM reporting.bookings WHERE reservation_id = '{r2}'") == "t"
