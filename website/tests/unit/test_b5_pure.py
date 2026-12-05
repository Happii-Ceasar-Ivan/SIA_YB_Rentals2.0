"""B5 pure logic: email templates (FR-NOTIF-001/002) and the reporting helpers (FR-RPT-001/002).
Both modules are importable without FastAPI (stdlib only)."""
import sys
from datetime import date, datetime, timezone
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services"))

import pytest  # noqa: E402
from notification import templates  # noqa: E402
from reporting import util  # noqa: E402

RES = "6c0e1f2a-0000-4000-8000-000000000001"
CUST = "11111111-1111-4111-8111-111111111111"
BOOKED = {"customer_id": CUST, "reservation_id": RES, "start": "2030-05-01T08:00:00+08:00",
          "end": "2030-05-04T08:00:00+08:00", "pickup_branch": "QC", "return_branch": "MKT",
          "vehicle_class": "ECONOMY_SEDAN", "plate": "ABC123"}


def one(rk, payload, **kw):
    mails = templates.render(rk, payload, **kw)
    assert len(mails) == 1, mails
    return mails[0]


def test_each_event_gets_the_agreed_email():
    assert one("booking.confirmed", BOOKED).template == "BOOKING_CONFIRMED"
    pay = {"customer_id": CUST, "invoice_id": RES, "amount": 1500, "kind": "RESERVATION"}
    assert one("billing.payment.confirmed", pay).template == "PAYMENT_RECEIVED"
    assert one("billing.payment.confirmed", pay | {"kind": "RETURN"}).template == "RETURN_CHARGES_PAID"
    assert one("rental.pickup.reminder", {"customer_id": CUST, "reservation_id": RES,
                                          "start_at": "2030-05-01T00:00:00Z"}).template == "PICKUP_REMINDER"
    assert one("rental.overdue", {"customer_id": CUST, "reservation_id": RES,
                                  "end_at": "2030-05-01T00:00:00Z"}).template == "OVERDUE"
    assert one("rental.returned", {"customer_id": CUST, "reservation_id": RES,
                                   "returned_at": "2030-05-01T00:00:00Z"}).template == "RETURN_RECEIPT"


def test_fleet_admin_alerts_and_audiences():
    w = one("fleet.maintenance.warning", {"vehicle_id": 1, "plate": "ABC123", "branch": "QC", "since_pms_km": 28500})
    d = one("fleet.maintenance.due", {"vehicle_id": 1, "plate": "ABC123", "branch": "QC", "since_pms_km": 30100})
    g = one("fleet.damage.reported", {"vehicle_id": 1, "plate": "ABC123", "severity": "SEVERE", "return_branch": "QC"})
    assert (w.template, d.template, g.template) == ("MAINTENANCE_WARNING", "MAINTENANCE_DUE", "DAMAGE_REPORTED")
    assert {w.audience, d.audience, g.audience} == {"fleet_admin"}
    assert "Inspect it before the next rental" in g.body                  # SEVERE: wording only, no rule (D-B4)
    minor = one("fleet.damage.reported", {"vehicle_id": 1, "plate": "ABC123", "severity": "MINOR", "return_branch": "QC"})
    assert "Inspect it" not in minor.body
    assert one("booking.confirmed", BOOKED).audience == "customer"


def test_return_receipt_carries_the_return_invoice_and_amount():
    p = {"customer_id": CUST, "reservation_id": RES, "returned_at": "2030-05-01T00:00:00Z", "return_branch": "QC",
         "hours_late": 5, "return_invoice_id": "inv-123", "return_invoice_amount": 750.0}
    m = one("rental.returned", p, site="https://yb.example")
    assert "PHP 750.00" in m.body and "inv-123" in m.body and "https://yb.example" in m.body and "Hours late: 5" in m.body
    plain = one("rental.returned", {k: v for k, v in p.items() if not k.startswith("return_invoice")})
    assert "No extra charges" in plain.body


def test_missing_fields_or_unknown_events_send_nothing():
    assert templates.render("booking.confirmed", {"reservation_id": RES}) == []          # no customer
    assert templates.render("booking.confirmed", "not a dict") == []
    assert templates.render("booking.confirmed", BOOKED | {"start": "garbage"}) == []     # bad date: no crash loop
    assert templates.render("billing.payment.confirmed", {"customer_id": CUST, "invoice_id": RES, "amount": "x"}) == []
    assert templates.render("booking.created", BOOKED) == []
    assert templates.render("billing.overdue.detected", BOOKED) == []                     # rental.overdue mails, not this one


def test_values_cannot_inject_headers_or_leak_personal_data():
    evil = {"vehicle_id": 1, "plate": "ABC\r\nBcc: attacker@example.com", "branch": "QC", "since_pms_km": 1}
    m = one("fleet.maintenance.warning", evil)
    assert "\r" not in m.subject and "\n" not in m.subject
    sent = one("booking.confirmed", BOOKED | {"licence_number": "N01-23-456789", "mobile": "09171234567"})
    assert "N01-23" not in sent.body and "0917" not in sent.body
    assert "Quezon City" in sent.body and "Makati" in sent.body and "PH time" in sent.body


def test_period_uses_manila_days_and_limits_the_range():
    start, end = util.period(date(2026, 12, 1), date(2026, 12, 1))
    assert start == datetime(2026, 11, 30, 16, tzinfo=timezone.utc) and end == datetime(2026, 12, 1, 16, tzinfo=timezone.utc)
    with pytest.raises(ValueError):
        util.period(date(2026, 12, 2), date(2026, 12, 1))
    assert util.period(date(2026, 1, 1), date(2026, 12, 31))                  # 365 days
    with pytest.raises(ValueError):
        util.period(date(2026, 1, 1), date(2027, 1, 2))                       # 367 days


def test_utilisation_and_band():
    assert util.utilisation_pct(55, 100) == 55.0 and util.utilisation_pct(1, 0) is None
    assert [util.band(x) for x in (None, 54.9, 55.0, 80.0, 80.1)] == [
        "NO_DATA", "BELOW_TARGET", "ON_TARGET", "ON_TARGET", "ABOVE_TARGET"]
    assert util.money(Decimal("10.005")) in (10.0, 10.01) and util.money(3) == 3.0


@pytest.mark.parametrize("cell", ["=1+1", "+cmd", "-2+3", "@SUM(A1)", "\tx", "\rx"])
def test_csv_injection_is_neutralised(cell):
    out = util.csv_cell(cell)
    assert out.lstrip('"').startswith("'")


def test_csv_quoting_numbers_dates_and_none():
    assert util.csv_cell(None) == "" and util.csv_cell(-50) == "-50" and util.csv_cell(Decimal("-12.50")) == "-12.50"
    assert util.csv_cell('a,"b"') == '"a,""b"""'
    assert util.csv_cell("line\nbreak").startswith('"')
    assert util.csv_cell(datetime(2030, 1, 1, 8, tzinfo=timezone.utc)) == "2030-01-01T08:00:00+00:00"
    text = util.csv_text(["a", "b"], [["=x", Decimal("-1.00")], ["ok", None]])
    assert text == "a,b\r\n'=x,-1.00\r\nok,\r\n"
