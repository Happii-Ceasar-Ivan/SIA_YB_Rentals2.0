"""B7-6b: customer deletion request (POST /api/v1/me/deletion-request, RA 10173) and the customer-side erasure.

Needs the test stack (powershell -File tools\\test-stack.ps1 -Build). Every test uses its own new customer and only
looks at its own ids. Downstream anonymisation in booking/billing/rental/notification is B7-6c and not tested here."""
import json
import subprocess
import threading
import uuid

import httpx
import pytest

from auth_helpers import GW, PASSWORD, flush_rate_limits, login, session_from, signup, staff
from helpers import POC, psql
import test_b4_rental as b4
from test_b6_review_fixes import redis_cli
from test_b7_privacy_export import licensed_customer

URL = f"{GW}/api/v1/me/deletion-request"
CUSTOMER_INTERNAL = "http://127.0.0.1:8005"


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield
    flush_rate_limits()


def delete(c, password=None, confirm="DELETE", headers=None) -> httpx.Response:
    body = {"password": password if password is not None else c["password"], "confirm": confirm}
    return httpx.post(URL, json=body, headers=headers or c["headers"], timeout=30)


def user_row(uid: str) -> list[str]:
    return psql(f"SELECT status || '|' || email || '|' || mfa_enabled || '|' || coalesce(mfa_secret_enc::text, 'null') "
                f"|| '|' || password_hash FROM customer.users WHERE id = '{uid}'").split("|")


def count(table: str, uid: str, col: str = "user_id") -> int:
    return int(psql(f"SELECT count(*) FROM customer.{table} WHERE {col} = '{uid}'"))


def minio_count(prefix: str) -> int:
    code = ("import os, sys; from minio import Minio; "
            "c = Minio(os.environ['MINIO_ENDPOINT'], access_key=os.environ['MINIO_ACCESS_KEY'], "
            "secret_key=os.environ['MINIO_SECRET_KEY'], secure=False); "
            "print(len(list(c.list_objects(os.environ['MINIO_BUCKET'], prefix=sys.argv[1], recursive=True))))")
    out = subprocess.run(["docker", "compose", "exec", "-T", "customer", "python", "-c", code, prefix],
                         cwd=POC, capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
    return int(out.stdout.strip())


def assert_untouched(c) -> None:
    assert user_row(c["user_id"])[0] == "ACTIVE"
    assert count("profiles", c["user_id"]) == 1
    assert count("deletion_requests", c["user_id"]) == 0
    assert httpx.get(f"{GW}/api/v1/me", headers=c["headers"], timeout=15).status_code == 200


def test_wrong_password_403_not_logged_out():
    c = licensed_customer()
    r = delete(c, password="Not-The-Right-Password-1")
    assert r.status_code == 403, r.text
    assert r.json()["code"] == "PASSWORD_CONFIRM_FAILED" and r.status_code != 401
    assert c["email"] not in r.text
    assert_untouched(c)
    assert count("audit_log", c["user_id"], "actor") == 0 or "privacy.deletion" not in psql(
        f"SELECT string_agg(action, ',') FROM customer.audit_log WHERE actor = '{c['user_id']}'")


def test_wrong_password_is_rate_limited_per_user():
    c = licensed_customer()
    for _ in range(5):
        assert delete(c, password="Not-The-Right-Password-1").status_code == 403
    r = delete(c, password="Not-The-Right-Password-1")
    assert r.status_code == 429 and 0 < int(r.headers["Retry-After"]) <= 3600
    assert delete(c).status_code == 429             # even the right password waits: the counter is per user
    assert_untouched(c)
    other = licensed_customer()
    assert delete(other, password="Not-The-Right-Password-1").status_code == 403    # other users unaffected


def test_validation_422():
    c = licensed_customer()
    for body in ({"password": c["password"], "confirm": "delete"}, {"password": c["password"]},
                 {"confirm": "DELETE"}, {"password": "", "confirm": "DELETE"},
                 {"password": c["password"], "confirm": "DELETE", "extra": 1}):
        r = httpx.post(URL, json=body, headers=c["headers"], timeout=15)
        assert r.status_code == 422, (body, r.status_code)
        assert c["password"] not in r.text
    assert_untouched(c)


def test_refused_409_pending_payment():
    c = licensed_customer()
    w = b4.make_ready(cust=c, paid=False)
    try:
        r = delete(c)
        assert r.status_code == 409, r.text
        b = r.json()
        assert "UPCOMING_RESERVATION" in b["reasons"] and b["detail"] == "Finish or cancel these first."
        assert set(b["reasons"]) <= {"UPCOMING_RESERVATION", "UNPAID_INVOICE_OR_REFUND", "OPEN_RENTAL"}
        assert_untouched(c)
    finally:
        httpx.post(f"{GW}/api/v1/reservations/{w['res']['reservation_id']}/cancel", headers=c["headers"], timeout=15)


def test_refused_409_confirmed_upcoming():
    c = licensed_customer()
    w = b4.make_ready(cust=c)
    r = delete(c)
    assert r.status_code == 409, r.text
    assert "UPCOMING_RESERVATION" in r.json()["reasons"]
    assert_untouched(c)
    assert w["rental_id"]


def test_refused_409_open_rental():
    c = licensed_customer()
    w = b4.make_ready(cust=c)
    assert b4.release(w).status_code == 200
    try:
        r = delete(c)
        assert r.status_code == 409, r.text
        assert "OPEN_RENTAL" in r.json()["reasons"]
        assert_untouched(c)
    finally:
        b4.do_return(w)


def test_refused_409_pending_return_invoice():
    c = licensed_customer()
    w = b4.make_ready(cust=c, klass="FAMILY_SUV")
    assert b4.release(w).status_code == 200
    psql(f"UPDATE rental.rentals SET end_at = now() - interval '3 hours 30 minutes' WHERE id = '{w['rental_id']}'")
    assert b4.do_return(w).status_code == 200
    b4.wait_until(lambda: b4.reservation_state(w["res"]["reservation_id"]) == "COMPLETED", "reservation COMPLETED")
    r = delete(c)
    assert r.status_code == 409, r.text
    assert r.json()["reasons"] == ["UNPAID_INVOICE_OR_REFUND"]       # the booking and the rental are closed
    assert_untouched(c)


def test_refused_409_pending_refund_then_succeeds_once_refunded():
    c = licensed_customer()
    w = b4.make_ready(cust=c)
    assert b4.release(w).status_code == 200
    assert b4.do_return(w).status_code == 200
    b4.wait_until(lambda: b4.reservation_state(w["res"]["reservation_id"]) == "COMPLETED", "reservation COMPLETED")
    inv = w["res"]["invoice_id"]
    ref = psql(f"SELECT gateway_ref FROM billing.payments WHERE invoice_id = '{inv}'")
    # last_attempt_at in the future: billing's refund worker (5 s tick) skips this row, so it stays PENDING until
    # the test completes it. Without it the worker can finish the refund before delete() checks it (flaky 202).
    psql(f"INSERT INTO billing.refunds (invoice_id, payment_gateway_ref, amount, reason, last_attempt_at) "
         f"VALUES ('{inv}', '{ref}', 1, 'CANCELLED', now() + interval '1 hour')")
    r = delete(c)
    assert r.status_code == 409 and r.json()["reasons"] == ["UNPAID_INVOICE_OR_REFUND"], r.text
    assert_untouched(c)
    psql(f"UPDATE billing.refunds SET status = 'REFUNDED', refund_ref = 'R-' || gen_random_uuid() WHERE invoice_id = '{inv}'")
    assert delete(c).status_code == 202


def test_deletion_erases_customer_data():
    c = licensed_customer()
    uid = c["user_id"]
    assert count("profiles", uid) == 1 and count("licences", uid) == 1 and count("refresh_tokens", uid) >= 1
    httpx.post(f"{GW}/api/v1/auth/password-reset/request", json={"email": c["email"]}, timeout=15)
    assert count("password_resets", uid) == 1
    consents = count("consents", uid)
    assert consents >= 1
    r = delete(c)
    assert r.status_code == 202, r.text
    b = r.json()
    assert b["status"] == "ACCEPTED" and b["requested_at"]
    assert len(b["deleted"]) == 4 and len(b["anonymised"]) == 1
    assert [k["item"] for k in b["kept"]][:2] == ["invoices, payments, refunds (amounts only, unlinked)", "consent records"]
    assert all(set(k) == {"item", "reason", "until"} for k in b["kept"])
    # the session cookies are cleared in the same response
    cookies = " ".join(r.headers.get_list("set-cookie")).lower()
    assert "yb_refresh=" in cookies and "yb_csrf=" in cookies and ("max-age=0" in cookies or "expires=" in cookies)
    assert c["email"] not in r.text and c["number"] not in r.text
    status, email, mfa, secret, pw = user_row(uid)
    assert status == "DELETED" and email == f"deleted+{uid}@deleted.invalid"
    assert mfa == "false" and secret == "null" and pw == "!deleted"
    for t in ("profiles", "licences", "refresh_tokens", "password_resets"):
        assert count(t, uid) == 0, t
    assert count("consents", uid) == consents
    assert count("deletion_requests", uid) == 1
    assert psql(f"SELECT objects_removed_at IS NOT NULL FROM customer.deletion_requests WHERE user_id = '{uid}'") in ("t", "f")
    rows = psql(f"SELECT details::text FROM customer.audit_log WHERE actor = '{uid}' AND action = 'privacy.deletion'").splitlines()
    assert len(rows) == 1
    d = json.loads(rows[0])
    assert set(d) == {"deleted", "kept"} and d["deleted"] and d["kept"]
    for secret_text in (c["email"], c["name"], "09171234567", c["number"], PASSWORD):
        assert secret_text not in rows[0]
    ob = psql(f"SELECT payload::text FROM customer.outbox WHERE routing_key = 'customer.deletion.requested' "
              f"AND message_id = 'customer-deletion:{uid}'").splitlines()
    assert len(ob) == 1
    p = json.loads(ob[0])
    assert p["customer_id"] == uid and p["placeholder"] == "00000000-0000-0000-0000-000000000000"
    assert p["event_id"] and p["requested_at"] and c["email"] not in ob[0]


def test_deletion_kills_sessions():
    c = licensed_customer()
    refresh_headers = {"Cookie": f"yb_refresh={c['refresh']}; yb_csrf={c['csrf']}", "X-CSRF-Token": c["csrf"]}
    assert delete(c).status_code == 202
    assert httpx.get(f"{GW}/api/v1/me", headers=c["headers"], timeout=15).status_code == 401
    assert httpx.post(f"{GW}/api/v1/auth/refresh", headers=refresh_headers, timeout=15).status_code == 401
    assert login(c["email"], c["password"]).status_code == 401
    r = httpx.post(f"{GW}/api/v1/auth/password-reset/request", json={"email": c["email"]}, timeout=15)
    assert r.status_code == 202
    assert count("password_resets", c["user_id"]) == 0


def test_deletion_removes_minio_image():
    c = signup(name="Image " + uuid.uuid4().hex[:6])
    c = c | session_from(login(c["email"], c["password"]))
    uid = c["user_id"]
    p = httpx.post(f"{GW}/api/v1/uploads/presigned-url", json={"kind": "licence", "content_type": "image/png"},
                   headers=c["headers"], timeout=15).json()
    b4.upload_png(p)
    orphan = httpx.post(f"{GW}/api/v1/uploads/presigned-url", json={"kind": "licence", "content_type": "image/png"},
                        headers=c["headers"], timeout=15).json()
    b4.upload_png(orphan)                                  # uploaded, never attached to a licence
    number = f"N01-{uuid.uuid4().int % 100:02d}-{uuid.uuid4().int % 1000000:06d}"
    lic = httpx.post(f"{GW}/api/v1/licences", headers=c["headers"], timeout=15,
                     json={"number": number, "expiry": "2040-01-01", "image_key": p["key"]})
    assert lic.status_code == 201, lic.text
    desk = b4.desk("QC")
    seen = httpx.get(f"{GW}/api/v1/licences/{lic.json()['id']}", headers=desk["headers"], timeout=15).json()
    assert httpx.get(seen["image_url"], timeout=15).status_code == 200
    assert minio_count(f"licences/{uid}/") == 2
    assert delete(c).status_code == 202
    b4.wait_until(lambda: psql(f"SELECT objects_removed_at IS NOT NULL FROM customer.deletion_requests "
                               f"WHERE user_id = '{uid}'") == "t", "objects_removed_at set")
    assert httpx.get(seen["image_url"], timeout=15).status_code == 404
    assert minio_count(f"licences/{uid}/") == 0
    assert httpx.get(f"{GW}/api/v1/licences/{lic.json()['id']}", headers=desk["headers"], timeout=15).status_code == 404


def test_deleted_account_old_token_cannot_presign_or_add_licence():
    c = licensed_customer()
    uid = c["user_id"]
    img = httpx.post(f"{GW}/api/v1/uploads/presigned-url", json={"kind": "licence", "content_type": "image/png"},
                     headers=c["headers"], timeout=15).json()
    b4.upload_png(img)
    assert delete(c).status_code == 202
    b4.wait_until(lambda: psql(f"SELECT objects_removed_at IS NOT NULL FROM customer.deletion_requests "
                               f"WHERE user_id = '{uid}'") == "t", "objects_removed_at set")
    # the gateway now refuses the pre-deletion token (token version in Redis); the service also checks the account
    r = httpx.post(f"{GW}/api/v1/uploads/presigned-url", json={"kind": "licence", "content_type": "image/png"},
                   headers=c["headers"], timeout=15)
    assert r.status_code == 401, r.text
    number = f"N01-{uuid.uuid4().int % 100:02d}-{uuid.uuid4().int % 1000000:06d}"
    r = httpx.post(f"{GW}/api/v1/licences", headers=c["headers"], timeout=15,
                   json={"number": number, "expiry": "2040-01-01", "image_key": img["key"]})
    # the image was already erased, so the upload check (422) answers before the account check (401);
    # either way no licence is stored
    assert r.status_code in (401, 422), r.text
    assert count("licences", uid) == 0
    assert minio_count(f"licences/{uid}/") == 0


def test_deletion_publishes_customer_token_version():
    c = licensed_customer()
    uid = c["user_id"]
    assert delete(c).status_code == 202
    tv = psql(f"SELECT token_version FROM customer.users WHERE id = '{uid}'")
    assert int(tv) > 0
    assert redis_cli("GET", f"authz:tv:{uid}") == tv


def test_old_token_cannot_book_after_deletion():
    c = licensed_customer()
    other = signup()
    other = other | session_from(login(other["email"], other["password"]))
    uid = c["user_id"]
    assert delete(c).status_code == 202
    body = {"vehicle_id": 1, "start": "2040-01-01T09:00:00+08:00", "end": "2040-01-02T09:00:00+08:00"}
    r = httpx.post(f"{GW}/api/v1/reservations", json=body, headers=c["headers"] | {"Idempotency-Key": str(uuid.uuid4())},
                   timeout=15)
    assert r.status_code == 401, r.text
    assert httpx.get(f"{GW}/api/v1/reservations", headers=c["headers"], timeout=15).status_code == 401
    assert psql(f"SELECT count(*) FROM booking.reservations WHERE customer_id = '{uid}'") == "0"
    assert httpx.get(f"{GW}/api/v1/me", headers=other["headers"], timeout=15).status_code == 200
    assert httpx.get(f"{GW}/api/v1/reservations", headers=other["headers"], timeout=15).status_code != 401
    assert redis_cli("EXISTS", f"authz:tv:{other['user_id']}") == "0"


def test_deleted_customer_tv_republished_within_a_minute():
    c = licensed_customer()
    uid = c["user_id"]
    assert delete(c).status_code == 202
    key = f"authz:tv:{uid}"
    tv = psql(f"SELECT token_version FROM customer.users WHERE id = '{uid}'")
    assert redis_cli("GET", key) == tv
    redis_cli("DEL", key)                                                        # what a Redis restart does
    b4.wait_until(lambda: redis_cli("GET", key) == tv, "republished", timeout=90, step=2)


def test_concurrent_double_submit():
    c = licensed_customer()
    out: list[int] = []

    def go():
        out.append(delete(c).status_code)
    ts = [threading.Thread(target=go) for _ in range(2)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert sorted(out) in ([202, 401], [202, 409]), out
    assert count("deletion_requests", c["user_id"]) == 1
    assert int(psql(f"SELECT count(*) FROM customer.outbox WHERE message_id = 'customer-deletion:{c['user_id']}'")) == 1


def test_email_reusable_after_deletion():
    c = licensed_customer()
    assert delete(c).status_code == 202
    again = signup(email=c["email"])
    assert again["user_id"] != c["user_id"]
    assert login(c["email"], PASSWORD).status_code == 200


def test_licence_status_internal_ignores_deleted():
    c = licensed_customer()
    uid = c["user_id"]
    url = f"{CUSTOMER_INTERNAL}/internal/v1/users/{uid}/licence-status"
    assert httpx.get(url, timeout=15).json()["verified"] is True
    assert delete(c).status_code == 202
    # a VERIFIED licence row somehow left behind for the deleted account must not count
    psql(f"INSERT INTO customer.licences (user_id, number_enc, number_bidx, key_id, expiry, image_key, status) "
         f"VALUES ('{uid}', '\\x00', decode(md5(random()::text), 'hex'), 1, '2040-01-01', 'x', 'VERIFIED')")
    try:  # junk number_enc: remove the row afterwards, or the licence queue 500s decrypting it
        assert httpx.get(url, timeout=15).json() == {"verified": False, "expiry": None}
    finally:
        psql(f"DELETE FROM customer.licences WHERE user_id = '{uid}' AND length(number_enc) = 1")


def test_deletion_requires_customer_role():
    for role, branch in (("branch_staff", "QC"), ("fleet_admin", None), ("owner_admin", None), ("it_admin", None)):
        s = staff(role, branch)
        r = httpx.post(URL, json={"password": s["password"], "confirm": "DELETE"}, headers=s["headers"], timeout=15)
        assert r.status_code == 403, (role, r.status_code)
        assert user_row(s["user_id"])[0] == "ACTIVE"
    assert httpx.post(URL, json={"password": "x", "confirm": "DELETE"}, timeout=15).status_code == 401
    assert httpx.post(URL, json={"password": "x", "confirm": "DELETE"},
                      headers={"Authorization": "Bearer nope"}, timeout=15).status_code == 401
