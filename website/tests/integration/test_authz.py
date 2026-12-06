"""B1-4 authorisation through the gateway: two-customer isolation (reservation, invoice,
licence), branch scope for staff, deny-by-default routes and forced browsing (calling
staff/admin endpoints by typing the URL). Needs the stack up."""
from datetime import date, timedelta

import httpx
import pytest

from auth_helpers import GW, customer, flush_rate_limits, staff
from helpers import free_window, new_key, psql

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield


def book(c: dict) -> dict:
    v, s, e = free_window()
    r = httpx.post(f"{GW}/api/v1/reservations", headers={**c["headers"], "Idempotency-Key": new_key()},
                   json={"vehicle_id": v, "start": s.isoformat(), "end": e.isoformat()}, timeout=15)
    assert r.status_code == 201, r.text
    return r.json() | {"branch": psql(f"SELECT branch FROM booking.vehicles WHERE id = {v}")}


def add_licence(c: dict) -> str:
    p = httpx.post(f"{GW}/api/v1/uploads/presigned-url", headers=c["headers"],
                   json={"kind": "licence", "content_type": "image/png"}, timeout=15).json()
    up = httpx.post(p["url"], data=p["fields"], files={"file": ("l.png", PNG, "image/png")}, timeout=15)
    assert up.status_code in (200, 204), up.text
    r = httpx.post(f"{GW}/api/v1/licences", headers=c["headers"], timeout=15,
                   json={"number": f"N{c['user_id'][:2]}-{c['user_id'][2:4]}-{c['user_id'][4:10]}".upper()
                         .replace("-", "")[:12],
                         "expiry": (date.today() + timedelta(days=700)).isoformat(), "image_key": p["key"]})
    assert r.status_code == 201, r.text
    return r.json()["id"]


@pytest.fixture(scope="module")
def two():
    flush_rate_limits()
    a, b = customer(), customer()
    return a, b, book(a), book(b)


# ---- two-customer test (B1-4 done-when) ----------------------------------------------------
def test_customer_reads_own_reservation_and_invoice(two):
    a, _, ra, _ = two
    r = httpx.get(f"{GW}/api/v1/reservations/{ra['reservation_id']}", headers=a["headers"])
    assert r.status_code == 200 and r.json()["customer_id"] == a["user_id"]
    assert r.json()["invoice_id"] == ra["invoice_id"]          # pay page can recover after a refresh
    inv = httpx.get(f"{GW}/api/v1/invoices/{ra['invoice_id']}", headers=a["headers"])
    assert inv.status_code == 200 and inv.json()["reservation_id"] == ra["reservation_id"]


def test_customer_a_cannot_read_b_reservation_or_invoice(two):
    a, _, _, rb = two
    assert httpx.get(f"{GW}/api/v1/reservations/{rb['reservation_id']}", headers=a["headers"]).status_code == 404
    assert httpx.get(f"{GW}/api/v1/invoices/{rb['invoice_id']}", headers=a["headers"]).status_code == 404


def test_customer_a_cannot_read_b_licence():
    a, b = customer(), customer()
    lic_b = add_licence(b)
    assert httpx.get(f"{GW}/api/v1/licences/{lic_b}", headers=b["headers"]).status_code == 200
    assert httpx.get(f"{GW}/api/v1/licences/{lic_b}", headers=a["headers"]).status_code == 404


def test_reservation_owner_comes_from_the_token_not_the_body(two):
    a, b, _, _ = two
    v, s, e = free_window()
    r = httpx.post(f"{GW}/api/v1/reservations", headers={**a["headers"], "Idempotency-Key": new_key()},
                   json={"vehicle_id": v, "customer_id": b["user_id"], "start": s.isoformat(),
                         "end": e.isoformat()}, timeout=15)
    assert r.status_code == 201
    got = httpx.get(f"{GW}/api/v1/reservations/{r.json()['reservation_id']}", headers=a["headers"]).json()
    assert got["customer_id"] == a["user_id"]
    assert psql(f"SELECT customer_id FROM billing.invoices WHERE id = '{r.json()['invoice_id']}'") == a["user_id"]


def test_idempotency_key_of_another_customer_does_not_replay(two):
    a, b, _, _ = two
    v, s, e = free_window()
    key = new_key()
    body = {"vehicle_id": v, "start": s.isoformat(), "end": e.isoformat()}
    assert httpx.post(f"{GW}/api/v1/reservations", headers={**a["headers"], "Idempotency-Key": key},
                      json=body, timeout=15).status_code == 201
    r = httpx.post(f"{GW}/api/v1/reservations", headers={**b["headers"], "Idempotency-Key": key},
                   json=body, timeout=15)
    assert r.status_code == 422 and r.headers.get("Idempotent-Replay") is None   # A's response never leaks


# ---- staff scope -----------------------------------------------------------------------------
def test_branch_staff_sees_own_branch_only(two):
    _, _, ra, _ = two
    own = staff("branch_staff", ra["branch"])
    other_branch = next(b for b in psql("SELECT DISTINCT branch FROM booking.vehicles").splitlines()
                        if b != ra["branch"])
    other = staff("branch_staff", other_branch)
    assert httpx.get(f"{GW}/api/v1/reservations/{ra['reservation_id']}", headers=own["headers"]).status_code == 200
    assert httpx.get(f"{GW}/api/v1/invoices/{ra['invoice_id']}", headers=own["headers"]).status_code == 200
    assert httpx.get(f"{GW}/api/v1/reservations/{ra['reservation_id']}", headers=other["headers"]).status_code == 404
    assert httpx.get(f"{GW}/api/v1/invoices/{ra['invoice_id']}", headers=other["headers"]).status_code == 404


def test_fleet_and_owner_admin_see_all_branches_it_admin_sees_none(two):
    _, _, ra, _ = two
    for role in ("fleet_admin", "owner_admin"):
        s = staff(role)
        assert httpx.get(f"{GW}/api/v1/reservations/{ra['reservation_id']}", headers=s["headers"]).status_code == 200
    it = staff("it_admin")
    assert httpx.get(f"{GW}/api/v1/reservations/{ra['reservation_id']}", headers=it["headers"]).status_code == 403
    assert httpx.get(f"{GW}/api/v1/invoices/{ra['invoice_id']}", headers=it["headers"]).status_code == 403


# ---- deny by default / forced browsing -------------------------------------------------------------
ZERO = "00000000-0000-0000-0000-000000000000"
PROTECTED = [("POST", "/api/v1/reservations"), ("GET", f"/api/v1/reservations/{ZERO}"),
             ("GET", f"/api/v1/invoices/{ZERO}"), ("GET", "/api/v1/me"),
             ("POST", "/api/v1/uploads/presigned-url"), ("POST", "/api/v1/licences"),
             ("GET", f"/api/v1/licences/{ZERO}"), ("POST", f"/api/v1/licences/{ZERO}/verify")]


@pytest.mark.parametrize("method,path", PROTECTED)
def test_protected_routes_without_token_401(method, path):
    r = httpx.request(method, GW + path, json={}, headers={"Idempotency-Key": new_key()})
    assert r.status_code == 401, (method, path, r.status_code)


def test_customer_typing_a_staff_url_gets_403(two):
    a, _, _, _ = two
    r = httpx.post(f"{GW}/api/v1/licences/{ZERO}/verify", headers=a["headers"],
                   json={"decision": "VERIFIED"})
    assert r.status_code == 403


def test_staff_cannot_use_customer_only_routes():
    s = staff()
    v, st, e = free_window()
    assert httpx.post(f"{GW}/api/v1/reservations", headers={**s["headers"], "Idempotency-Key": new_key()},
                      json={"vehicle_id": v, "start": st.isoformat(), "end": e.isoformat()}).status_code == 403
    assert httpx.post(f"{GW}/api/v1/uploads/presigned-url", headers=s["headers"],
                      json={"kind": "licence", "content_type": "image/png"}).status_code == 403


def test_admin_paths_that_do_not_exist_are_404_even_with_a_token(two):
    a, _, _, _ = two
    # B6 (deliberate change): /api/v1/admin/users (B6-6) and GET /api/v1/licences (B6-9) exist now. A customer
    # gets 403 on them (test_b6_users / test_b6_licence_queue cover the other roles).
    for path in ("/api/v1/admin", "/admin", "/api/v1/users"):
        assert httpx.get(GW + path, headers=a["headers"]).status_code == 404, path
    for path in ("/api/v1/admin/users", "/api/v1/licences"):
        assert httpx.get(GW + path, headers=a["headers"]).status_code == 403, path
    # B2: GET /api/v1/reservations exists now, but only as ?mine=true.
    assert httpx.get(GW + "/api/v1/reservations", headers=a["headers"]).status_code == 400


def test_branches_match_the_srs():
    assert set(psql("SELECT DISTINCT branch FROM booking.vehicles").splitlines()) == {
        "QC", "MKT", "NAIA"}   # D-24: branch codes (names are display only, fleet.branches)
