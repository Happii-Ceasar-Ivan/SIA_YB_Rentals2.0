"""B7-6a: customer data export (POST /api/v1/me/data-export, RA 10173) and the internal privacy endpoints.

Needs the test stack (powershell -File tools\\test-stack.ps1 -Build)."""
import json
import re
import uuid

import httpx
import pytest

from auth_helpers import GW, flush_rate_limits, login, session_from, signup, staff
from helpers import psql, raw_send
import test_b4_rental as b4

URL = f"{GW}/api/v1/me/data-export"
PORTS = {"booking": 8001, "billing": 8002, "rental": 8007, "notification": 8004}
SECTIONS = ["licences", "consents", "reservations", "rentals", "invoices", "emails"]


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield
    flush_rate_limits()


def licensed_customer(name: str | None = None) -> dict:
    """A signed-up customer whose licence the QC desk VERIFIED. Returns the session plus name and licence number."""
    name = name or "Export " + uuid.uuid4().hex[:8]
    acct = signup(name=name)
    c = acct | session_from(login(acct["email"], acct["password"]))
    p = httpx.post(f"{GW}/api/v1/uploads/presigned-url", json={"kind": "licence", "content_type": "image/png"},
                   headers=c["headers"], timeout=15).json()
    b4.upload_png(p)
    number = f"N01-{uuid.uuid4().int % 100:02d}-{uuid.uuid4().int % 1000000:06d}"
    lic = httpx.post(f"{GW}/api/v1/licences", headers=c["headers"], timeout=15,
                     json={"number": number, "expiry": "2040-01-01", "image_key": p["key"]})
    assert lic.status_code == 201, lic.text
    v = httpx.post(f"{GW}/api/v1/licences/{lic.json()['id']}/verify", headers=b4.desk("QC")["headers"],
                   json={"decision": "VERIFIED"}, timeout=15)
    assert v.status_code == 200, v.text
    return c | {"name": name, "number": number, "image_key": p["key"], "licence_id": lic.json()["id"]}


def export(c) -> httpx.Response:
    return httpx.post(URL, headers=c["headers"], timeout=30)


def summary(service: str, uid: str) -> int:
    r = httpx.get(f"http://127.0.0.1:{PORTS[service]}/internal/v1/customers/{uid}/privacy-summary", timeout=15)
    assert r.status_code == 200, r.text
    return r.json()["open"]


def test_export_own_data_only():
    a, b = licensed_customer(), licensed_customer()
    wa = b4.make_ready(cust=a, paid=False)
    wb = b4.make_ready(cust=b, paid=False)
    r = export(a)
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["format_version"] == 1 and d["account"]["id"] == a["user_id"]
    assert d["account"]["email"] == a["email"] and d["profile"]["full_name"] == a["name"]
    assert [x["id"] for x in d["reservations"]] == [wa["res"]["reservation_id"]]
    assert [x["id"] for x in d["invoices"]] == [wa["res"]["invoice_id"]]
    raw = r.text
    for secret in (b["user_id"], b["email"], b["name"], wb["res"]["reservation_id"], wb["res"]["invoice_id"],
                   b["licence_id"]):
        assert secret not in raw, secret
    assert set(d["truncated"]) == set(SECTIONS) and not any(d["truncated"].values())


def test_export_roles_forbidden():
    for role, branch in (("branch_staff", "QC"), ("fleet_admin", None), ("owner_admin", None), ("it_admin", None)):
        s = staff(role, branch)
        r = httpx.post(URL, headers=s["headers"], timeout=15)
        assert r.status_code == 403, (role, r.status_code)
    assert httpx.post(URL, timeout=15).status_code == 401
    assert httpx.post(URL, headers={"Authorization": "Bearer nope"}, timeout=15).status_code == 401


def test_export_licence_masked():
    c = licensed_customer()
    r = export(c)
    assert r.status_code == 200
    lic = r.json()["licences"]
    assert len(lic) == 1 and lic[0]["number_last4"] == c["number"][-4:] and lic[0]["image_on_file"] is True
    assert lic[0]["status"] == "VERIFIED" and lic[0]["id"] == c["licence_id"]
    assert set(lic[0]) == {"id", "number_last4", "expiry", "status", "reason", "created_at", "verified_at",
                           "image_on_file"}
    raw = r.text
    assert c["number"] not in raw and c["number"].replace("-", "") not in raw
    assert c["image_key"] not in raw and "licences/" not in raw
    assert not re.search(r"https?://", raw) and "X-Amz" not in raw
    d = r.json()
    assert set(d["account"]) == {"id", "email", "role", "created_at", "last_login_at", "mfa_enabled"}
    assert set(d["profile"]) == {"full_name", "mobile", "address"}
    low = raw.lower()
    for banned in ("password", "mfa_secret", "token_hash", "verified_by", "released_by", "argon2"):
        assert banned not in low, banned
    assert d["profile"]["mobile"] == "09171234567"
    assert d["consents"] and d["consents"][0]["granted"] is True


def test_export_rate_limit():
    c = licensed_customer()
    for _ in range(3):
        assert export(c).status_code == 200
    r = export(c)
    assert r.status_code == 429, r.text
    wait = int(r.headers["Retry-After"])
    assert 0 < wait <= 86400
    assert r.json()["status"] == 429 and "email" not in r.text
    other = licensed_customer()
    assert export(other).status_code == 200      # the limit is per user


def test_export_audit_row():
    c = licensed_customer()
    assert export(c).status_code == 200
    rows = psql(f"SELECT details::text FROM customer.audit_log WHERE actor = '{c['user_id']}' "
                f"AND action = 'privacy.export'").splitlines()
    assert len(rows) == 1
    details = json.loads(rows[0])
    assert set(details) == set(SECTIONS) and all(isinstance(v, int) for v in details.values())
    assert details["licences"] == 1 and details["consents"] >= 1
    for secret in (c["email"], c["name"], "09171234567", c["number"]):
        assert secret not in rows[0]


def test_export_headers():
    c = licensed_customer()
    r = export(c)
    assert r.status_code == 200
    assert re.fullmatch(r'attachment; filename="yb-data-export-\d{8}\.json"', r.headers["content-disposition"])
    assert "no-store" in r.headers["cache-control"]
    assert r.headers["content-type"].startswith("application/json")


def test_export_has_all_sections():
    c = licensed_customer()
    w = b4.make_ready(cust=c)
    assert b4.release(w).status_code == 200
    assert b4.do_return(w).status_code == 200
    # the receipt mail is sent by the notification service after the event
    b4.wait_until(lambda: psql(f"SELECT 1 FROM notification.emails WHERE recipient_ref = '{c['user_id']}' LIMIT 1"),
                  "an email row for the customer")
    d = export(c).json()
    assert len(d["reservations"]) == 1
    res = d["reservations"][0]
    assert res["status"] == "COMPLETED" and res["vehicle_class"] == "ECONOMY_SEDAN" and res["pickup_branch"] == "QC"
    assert res["reference"] == w["res"]["reservation_id"][:8] and res["return_branch"] == "QC"
    assert len(d["rentals"]) == 1
    rent = d["rentals"][0]
    assert rent["status"] == "RETURNED" and rent["reservation_id"] == res["id"] and rent["return_branch"] == "QC"
    assert rent["returned_at"] and rent["released_at"] and rent["damage"] is None
    inv = [i for i in d["invoices"] if i["id"] == w["res"]["invoice_id"]]
    assert len(inv) == 1 and inv[0]["status"] == "PAID" and inv[0]["paid_at"]
    assert [x["code"] for x in inv[0]["lines"]] == ["RENTAL"]
    assert len(inv[0]["payments"]) == 1 and inv[0]["payments"][0]["amount"] == pytest.approx(w["res"]["amount"])
    assert inv[0]["refunds"] == []
    assert d["emails"] and set(d["emails"][0]) == {"template", "status", "created_at", "sent_at"}
    raw = json.dumps(d)
    assert "gateway_ref" not in raw and "GW-" not in raw and '"plate"' not in raw


def test_export_damage_notes_in_rentals():
    c = licensed_customer()
    w = b4.make_ready(cust=c)
    who = b4.desk("QC")
    assert b4.release(w).status_code == 200
    body = {"odometer_km": 1200, "fuel": "HALF", "return_branch": "QC", "photos": b4.photos_for(w, who),
            "damage": {"severity": "MINOR", "notes": "Scratch on the bumper", "photos": b4.photos_for(w, who, ["DETAIL"])}}
    assert b4.do_return(w, who, body).status_code == 200
    rent = export(c).json()["rentals"][0]
    assert rent["damage"] == {"severity": "MINOR", "notes": "Scratch on the bumper"}


def test_internal_privacy_endpoints_not_routed():
    uid = str(uuid.uuid4())
    for tail in ("privacy-export", "privacy-summary"):
        for path in (f"/api/v1/internal/v1/customers/{uid}/{tail}", f"/internal/v1/customers/{uid}/{tail}",
                     f"/api/v1/customers/{uid}/{tail}"):
            assert httpx.get(f"{GW}{path}", timeout=15).status_code == 404, path
    ident = {"X-User-Id": str(uuid.uuid4()), "X-User-Role": "owner_admin"}
    for service, port in PORTS.items():
        for tail in ("privacy-export", "privacy-summary"):
            url = f"http://127.0.0.1:{port}/internal/v1/customers/{uid}/{tail}"
            assert httpx.get(url, headers=ident, timeout=15).status_code == 403, (service, tail)
            assert raw_send("GET", url).status_code in (401, 403), (service, tail)     # no internal key
            assert httpx.get(url, timeout=15).status_code == 200, (service, tail)
    # the customer service does not answer these paths at all
    assert httpx.get(f"http://127.0.0.1:8005/internal/v1/customers/{uid}/privacy-summary",
                     timeout=15).status_code == 404


def test_privacy_export_internal_shapes_for_an_unknown_customer():
    uid = str(uuid.uuid4())
    want = {"booking": ("reservations",), "billing": ("invoices",), "rental": ("rentals",), "notification": ("emails",)}
    for service, keys in want.items():
        r = httpx.get(f"http://127.0.0.1:{PORTS[service]}/internal/v1/customers/{uid}/privacy-export", timeout=15)
        assert r.status_code == 200
        body = r.json()
        assert body[keys[0]] == [] and body["truncated"] == {keys[0]: False}
    assert httpx.get(f"http://127.0.0.1:8001/internal/v1/customers/not-a-uuid/privacy-export",
                     timeout=15).status_code == 422


def test_privacy_summary_open_counts():
    c = licensed_customer()
    uid = c["user_id"]
    assert [summary(s, uid) for s in PORTS] == [0, 0, 0, 0]
    # an unpaid hold: booking PENDING_PAYMENT and billing PENDING both count as open
    w = b4.make_ready(cust=c, paid=False)
    assert summary("booking", uid) == 1 and summary("billing", uid) == 1 and summary("rental", uid) == 0
    # paid: the booking is CONFIRMED (still open), the rental is READY (open), the invoice is PAID (closed)
    g = httpx.post(f"{b4.GATEWAY}/simulate/pay", timeout=15, json={
        "invoice_id": w["res"]["invoice_id"], "amount": w["res"]["amount"], "gatewayRef": "GW-" + uuid.uuid4().hex,
        "mode": "valid"})
    assert g.status_code == 200, g.text
    b4.wait_until(lambda: summary("rental", uid) == 1, "rental READY counted")
    assert summary("booking", uid) == 1 and summary("billing", uid) == 0
    w["rental_id"] = psql(f"SELECT id FROM rental.rentals WHERE reservation_id = '{w['res']['reservation_id']}'")
    # released: ACTIVE / RELEASED are open
    assert b4.release(w).status_code == 200
    assert summary("booking", uid) == 1 and summary("rental", uid) == 1
    # returned: everything is closed
    assert b4.do_return(w).status_code == 200
    assert summary("booking", uid) == 0 and summary("rental", uid) == 0 and summary("billing", uid) == 0
    assert summary("notification", uid) == 0


def test_privacy_summary_after_cancel():
    c = licensed_customer()
    uid = c["user_id"]
    w = b4.make_ready(cust=c, paid=False)
    assert summary("booking", uid) == 1
    r = httpx.post(f"{GW}/api/v1/reservations/{w['res']['reservation_id']}/cancel", headers=c["headers"], timeout=15)
    assert r.status_code == 200, r.text
    assert summary("booking", uid) == 0
    b4.wait_until(lambda: summary("billing", uid) == 0, "the unpaid invoice is void")


def test_privacy_summary_counts_a_pending_refund_and_dropoff():
    c = licensed_customer()
    uid = c["user_id"]
    w = b4.make_ready(cust=c)
    ref = psql(f"SELECT gateway_ref FROM billing.payments WHERE invoice_id = '{w['res']['invoice_id']}'")
    psql(f"INSERT INTO billing.refunds (invoice_id, payment_gateway_ref, amount, reason, last_attempt_at) "   # future: the refund worker skips it
         f"VALUES ('{w['res']['invoice_id']}', '{ref}', 1, 'CANCELLED', now() + interval '1 hour')")
    assert summary("billing", uid) == 1
    psql(f"UPDATE billing.refunds SET status = 'REFUNDED', refund_ref = 'R-' || gen_random_uuid() "
         f"WHERE invoice_id = '{w['res']['invoice_id']}'")
    assert summary("billing", uid) == 0
    psql(f"UPDATE rental.rentals SET status = 'RETURNED', released_at = now(), returned_at = now(), return_branch = 'QC', "
         f"return_odometer_km = 1, return_fuel = 'FULL', dropoff_pending = true WHERE id = '{w['rental_id']}'")
    assert summary("rental", uid) == 1                    # a returned rental with an unpriced drop-off is still open
