"""B6-6 staff user management (FR-ADM-001): /api/v1/admin/users, it_admin only, staff accounts only.
Covers the setup link, session end (token version), self/last-admin rules, resets, audit, rate limit."""
import json
import subprocess
import time
import uuid

import httpx
import jwt
import pytest

from auth_helpers import (GW, PASSWORD, admin_users_url, customer, finish_setup, flush_rate_limits, login, next_code,
                          setup_link_from_mail, staff, unique_email)
from helpers import POC, psql

_refresh_url = f"{GW}/api/v1/auth/refresh"


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield
    flush_rate_limits()


def refresh(s) -> httpx.Response:
    return httpx.post(_refresh_url, headers={"Cookie": f"yb_refresh={s['refresh']}; yb_csrf={s['csrf']}",
                                             "X-CSRF-Token": s["csrf"]}, timeout=15)


def create(it, role="fleet_admin", branch=None, **extra) -> httpx.Response:
    body = {"email": unique_email("st"), "name": "Staff Test", "role": role, **({"branch": branch} if branch else {}),
            **extra}
    return httpx.post(admin_users_url(), headers=it["headers"], json=body, timeout=30)


def onboard(it, role="fleet_admin", branch=None) -> dict:
    """Create through the API, use the setup link, enrol TOTP. Returns the account with its session."""
    r = create(it, role, branch)
    assert r.status_code == 201, r.text
    acct = finish_setup(r.json()["email"], setup_link_from_mail(r.json()["email"]))
    return acct | {"user_id": r.json()["id"]}


def patch(it, uid, **body) -> httpx.Response:
    return httpx.patch(admin_users_url(uid), headers=it["headers"], json=body, timeout=30)


def post_action(it, uid, action) -> httpx.Response:
    return httpx.post(admin_users_url(uid, action), headers=it["headers"], timeout=30)


def test_users_endpoints_role_matrix():
    it = staff("it_admin")
    target = create(it).json()["id"]
    ok = {"GET": httpx.get(admin_users_url(), headers=it["headers"], timeout=15).status_code,
          "POST": create(it).status_code,
          "PATCH": patch(it, target, disabled=False).status_code,
          "pw": post_action(it, target, "reset-password").status_code,
          "totp": post_action(it, target, "reset-totp").status_code}
    assert ok == {"GET": 200, "POST": 201, "PATCH": 200, "pw": 202, "totp": 202}, ok
    rid = str(uuid.uuid4())
    calls = [("GET", admin_users_url(), None), ("POST", admin_users_url(), {"email": "x@example.com", "name": "x", "role": "it_admin"}),
             ("PATCH", admin_users_url(rid), {"disabled": True}), ("POST", admin_users_url(rid, "reset-password"), None),
             ("POST", admin_users_url(rid, "reset-totp"), None)]
    others = {"customer": customer(), "branch_staff": staff("branch_staff", "QC"), "fleet_admin": staff("fleet_admin"),
              "owner_admin": staff("owner_admin")}
    for role, s in others.items():
        for method, url, body in calls:
            r = httpx.request(method, url, headers=s["headers"], json=body, timeout=15)
            assert r.status_code == 403, (role, method, url, r.status_code)
    for method, url, body in calls:
        assert httpx.request(method, url, json=body, timeout=15).status_code == 401
    # the customer service checks the role again (a call that reaches it with another role, or none)
    h = {"X-User-Id": str(uuid.uuid4()), "X-User-Role": "fleet_admin"}
    assert httpx.get("http://127.0.0.1:8005/v1/admin/users", headers=h, timeout=15).status_code == 403
    assert httpx.get("http://127.0.0.1:8005/v1/admin/users", timeout=15).status_code == 401


def test_create_staff_and_setup_link():
    it = staff("it_admin")
    r = create(it, "branch_staff", "QC")
    assert r.status_code == 201, r.text
    body = r.json()
    assert set(body) == {"id", "email", "name", "role", "branch", "disabled", "mfa_enabled", "setup_link_sent"}
    assert body["setup_link_sent"] is True and body["branch"] == "QC" and body["disabled"] is False
    token = setup_link_from_mail(body["email"])
    assert psql(f"SELECT count(*) FROM customer.password_resets WHERE user_id = '{body['id']}'") == "1"
    new_pw = "Another-Strong-Pass-55"
    assert httpx.post(f"{GW}/api/v1/auth/password-reset/confirm", json={"token": token, "new_password": new_pw},
                      timeout=15).status_code == 204
    again = httpx.post(f"{GW}/api/v1/auth/password-reset/confirm", json={"token": token, "new_password": new_pw},
                       timeout=15)
    assert again.status_code == 400                                   # single use
    first = login(body["email"], new_pw)
    assert first.status_code == 200 and first.json().get("mfa_setup_required") is True
    assert login(body["email"], PASSWORD).status_code == 401           # the discarded random password is no password
    row = psql(f"SELECT created_by::text, last_login_at IS NULL FROM customer.users WHERE id = '{body['id']}'")
    assert row.split("|")[0] == it["user_id"]


def test_setup_link_expires():
    it = staff("it_admin")
    body = create(it).json()
    token = setup_link_from_mail(body["email"])
    psql(f"UPDATE customer.password_resets SET expires_at = now() - interval '1 second' WHERE user_id = '{body['id']}'")
    r = httpx.post(f"{GW}/api/v1/auth/password-reset/confirm", json={"token": token, "new_password": PASSWORD},
                   timeout=15)
    assert r.status_code == 400
    # the lifetime is 24 hours
    fresh = create(it).json()
    assert psql(f"SELECT round(extract(epoch FROM expires_at - created_at) / 3600) FROM customer.password_resets "
                f"WHERE user_id = '{fresh['id']}'") == "24"


def test_disabled_user_cannot_use_setup_link():
    it = staff("it_admin")
    body = create(it).json()
    token = setup_link_from_mail(body["email"])
    assert patch(it, body["id"], disabled=True).status_code == 200
    r = httpx.post(f"{GW}/api/v1/auth/password-reset/confirm", json={"token": token, "new_password": PASSWORD},
                   timeout=15)
    assert r.status_code == 400


def test_create_validation():
    it = staff("it_admin")
    assert create(it, "branch_staff").status_code == 422                          # branch missing
    r = create(it, "branch_staff", "XYZ")
    assert r.status_code == 422
    r = create(it, "fleet_admin", "QC")
    assert r.status_code == 422 and r.json()["errors"][0]["field"] == "branch"
    assert create(it, "customer").status_code == 422
    assert create(it, "fleet_admin", status="ACTIVE").status_code == 422          # unknown field
    assert create(it, "fleet_admin", password="Correct-Horse-Battery-9").status_code == 422
    c = customer()
    dup = httpx.post(admin_users_url(), headers=it["headers"], timeout=15,
                     json={"email": c["email"], "name": "Dup", "role": "fleet_admin"})
    assert dup.status_code == 409 and "customer" not in dup.text.lower()
    mixed = f"Mixed-{uuid.uuid4().hex[:8]}@Example.COM"
    ok = httpx.post(admin_users_url(), headers=it["headers"], json={"email": mixed, "name": "M", "role": "it_admin"},
                    timeout=15)
    assert ok.status_code == 201 and ok.json()["email"] == mixed.lower()
    assert psql(f"SELECT email FROM customer.users WHERE id = '{ok.json()['id']}'") == mixed.lower()
    again = httpx.post(admin_users_url(), headers=it["headers"], json={"email": mixed.lower(), "name": "M", "role": "it_admin"},
                       timeout=15)
    assert again.status_code == 409


def test_disable_kills_refresh_and_access():
    it = staff("it_admin")
    s = onboard(it, "fleet_admin")
    assert httpx.get(f"{GW}/api/v1/vehicles", headers=s["headers"], timeout=15).status_code == 200
    assert patch(it, s["user_id"], disabled=True).status_code == 200
    t0 = time.monotonic()
    assert refresh(s).status_code == 401
    assert httpx.get(f"{GW}/api/v1/me", headers=s["headers"], timeout=15).status_code == 401
    assert httpx.get(f"{GW}/api/v1/vehicles", headers=s["headers"], timeout=15).status_code == 401
    assert time.monotonic() - t0 < 2
    bad = login(s["email"], "Wrong-Password-12345")
    off = login(s["email"], s["password"], next_code(s["secret"]))
    assert off.status_code == bad.status_code == 401 and off.json() == bad.json()
    assert patch(it, s["user_id"], disabled=False).status_code == 200
    back = login(s["email"], s["password"], next_code(s["secret"]))
    assert back.status_code == 200
    new_token = back.json()["access_token"]
    assert jwt.decode(new_token, options={"verify_signature": False})["tv"] > jwt.decode(
        s["token"], options={"verify_signature": False})["tv"]
    assert httpx.get(f"{GW}/api/v1/vehicles", headers={"Authorization": f"Bearer {new_token}"}, timeout=15).status_code == 200
    assert httpx.get(f"{GW}/api/v1/vehicles", headers=s["headers"], timeout=15).status_code == 401   # old one stays dead


def test_role_change_ends_sessions():
    it = staff("it_admin")
    s = onboard(it, "fleet_admin")
    r = patch(it, s["user_id"], role="it_admin")      # M1: owner_admin is no longer reachable through the API
    assert r.status_code == 200 and r.json()["role"] == "it_admin" and r.json()["branch"] is None
    assert httpx.get(f"{GW}/api/v1/vehicles", headers=s["headers"], timeout=15).status_code == 401
    assert refresh(s).status_code == 401
    lg = login(s["email"], s["password"], next_code(s["secret"]))
    assert lg.status_code == 200
    assert jwt.decode(lg.json()["access_token"], options={"verify_signature": False})["role"] == "it_admin"
    # branch change: only for branch_staff
    d = onboard(it, "branch_staff", "QC")
    moved = patch(it, d["user_id"], branch="MKT")
    assert moved.status_code == 200 and moved.json()["branch"] == "MKT"
    assert httpx.get(f"{GW}/api/v1/vehicles", headers=d["headers"], timeout=15).status_code == 401
    assert patch(it, d["user_id"], role="fleet_admin", branch="QC").status_code == 422
    assert patch(it, d["user_id"], role="fleet_admin").json()["branch"] is None
    assert patch(it, d["user_id"], role="branch_staff").status_code == 422
    assert patch(it, d["user_id"]).status_code == 422
    assert patch(it, d["user_id"], status="ACTIVE").status_code == 422
    noop = patch(it, d["user_id"], role="fleet_admin")
    assert noop.status_code == 200


def test_self_protection():
    it = staff("it_admin")
    assert patch(it, it["user_id"], disabled=True).status_code == 409
    assert patch(it, it["user_id"], role="fleet_admin").status_code == 409
    assert post_action(it, it["user_id"], "reset-password").status_code == 409
    assert post_action(it, it["user_id"], "reset-totp").status_code == 409
    assert httpx.get(f"{GW}/api/v1/admin/audit", headers=it["headers"], timeout=15).status_code == 200   # still works


def test_admin_can_disable_another_admin():
    a, b = staff("it_admin"), onboard(staff("it_admin"), "it_admin")
    assert patch(a, b["user_id"], disabled=True).status_code == 200
    assert httpx.get(f"{GW}/api/v1/admin/dlq", headers=b["headers"], timeout=15).status_code == 401
    assert httpx.get(f"{GW}/api/v1/admin/dlq", headers=a["headers"], timeout=15).status_code == 200
    assert patch(a, b["user_id"], disabled=False).status_code == 200


def test_reset_password_and_totp():
    it = staff("it_admin")
    s = onboard(it, "fleet_admin")                     # M1: an owner_admin target is refused (see test_owner_admin_is_cli_only)
    assert post_action(it, s["user_id"], "reset-password").status_code == 202
    assert httpx.get(f"{GW}/api/v1/vehicles", headers=s["headers"], timeout=30).status_code == 401
    assert refresh(s).status_code == 401
    assert login(s["email"], s["password"], next_code(s["secret"])).status_code == 401   # old password is gone
    new_pw = "Fresh-Password-After-Reset-1"
    token = setup_link_from_mail(s["email"], count=2)
    assert httpx.post(f"{GW}/api/v1/auth/password-reset/confirm", json={"token": token, "new_password": new_pw},
                      timeout=15).status_code == 204
    ok = login(s["email"], new_pw, next_code(s["secret"]))
    assert ok.status_code == 200 and "access_token" in ok.json()                   # TOTP kept by a password reset
    assert post_action(it, s["user_id"], "reset-totp").status_code == 202
    assert login(s["email"], new_pw).status_code == 401                            # TOTP reset also forced a new password
    token2 = setup_link_from_mail(s["email"], count=3)
    third_pw = "Third-Password-After-Totp-Reset-2"
    assert httpx.post(f"{GW}/api/v1/auth/password-reset/confirm", json={"token": token2, "new_password": third_pw},
                      timeout=15).status_code == 204
    first = login(s["email"], third_pw)
    assert first.status_code == 200 and first.json().get("mfa_setup_required") is True
    assert psql(f"SELECT mfa_enabled::text || (mfa_secret_enc IS NULL)::text FROM customer.users "
                f"WHERE id = '{s['user_id']}'") == "falsetrue"
    # a disabled account cannot be reset
    assert patch(it, s["user_id"], disabled=True).status_code == 200
    assert post_action(it, s["user_id"], "reset-password").status_code == 409


def test_customer_ids_are_404():
    it = staff("it_admin")
    c = customer()
    assert patch(it, c["user_id"], disabled=True).status_code == 404
    assert post_action(it, c["user_id"], "reset-password").status_code == 404
    assert post_action(it, c["user_id"], "reset-totp").status_code == 404
    unknown = patch(it, str(uuid.uuid4()), disabled=True)
    assert unknown.status_code == 404 and unknown.json() == patch(it, c["user_id"], disabled=True).json()
    lst = httpx.get(admin_users_url(), headers=it["headers"], params={"q": c["email"]}, timeout=15).json()
    assert lst["items"] == [] and lst["total"] == 0
    assert httpx.get(admin_users_url(), headers=it["headers"], params={"role": "customer"}, timeout=15).status_code == 422
    assert psql(f"SELECT status FROM customer.users WHERE id = '{c['user_id']}'") == "ACTIVE"


def test_list_filters_and_shape():
    it = staff("it_admin")
    mark = uuid.uuid4().hex[:8]
    body = {"email": f"find_{mark}@example.com", "name": "Zed 100%", "role": "branch_staff", "branch": "NAIA"}
    assert httpx.post(admin_users_url(), headers=it["headers"], json=body, timeout=30).status_code == 201
    got = httpx.get(admin_users_url(), headers=it["headers"], params={"q": f"find_{mark}"}, timeout=15).json()
    assert got["total"] == 1 and set(got["items"][0]) == {"id", "email", "name", "role", "branch", "disabled",
                                                          "mfa_enabled", "created_at", "last_login_at"}
    assert got["items"][0]["last_login_at"] is None
    pct = httpx.get(admin_users_url(), headers=it["headers"], params={"q": "%", "limit": 100}, timeout=15).json()
    everyone = httpx.get(admin_users_url(), headers=it["headers"], timeout=15).json()["total"]
    assert 1 <= pct["total"] < everyone                                        # % is escaped: not "match all"
    assert all("%" in (i["name"] or "") or "%" in i["email"] for i in pct["items"])
    f = httpx.get(admin_users_url(), headers=it["headers"], params={"q": mark, "role": "branch_staff", "branch": "NAIA",
                                                                      "disabled": "false"}, timeout=15).json()
    assert f["total"] == 1
    assert httpx.get(admin_users_url(), headers=it["headers"], params={"q": mark, "disabled": "true"},
                     timeout=15).json()["total"] == 0
    assert httpx.get(admin_users_url(), headers=it["headers"], params={"limit": 101}, timeout=15).status_code == 422


def test_user_audit_rows():
    it = staff("it_admin")
    r = create(it, "fleet_admin")
    uid = r.json()["id"]
    assert patch(it, uid, role="it_admin").status_code == 200
    assert patch(it, uid, disabled=True).status_code == 200
    assert patch(it, uid, disabled=False).status_code == 200
    assert post_action(it, uid, "reset-password").status_code == 202
    assert post_action(it, uid, "reset-totp").status_code == 202
    assert patch(it, uid, disabled=False).status_code == 200                       # no-op: no audit row
    rows = psql(f"SELECT string_agg(action, ',' ORDER BY id) FROM customer.audit_log WHERE entity_id = '{uid}' "
                f"AND actor = '{it['user_id']}'")
    assert rows == "user.create,user.update,user.disable,user.enable,user.reset_password,user.reset_totp"
    d = json.loads(psql(f"SELECT details::text FROM customer.audit_log WHERE entity_id = '{uid}' "
                        "AND action = 'user.update'"))
    assert d == {"before": {"role": "fleet_admin", "branch": None, "disabled": False},
                 "after": {"role": "it_admin", "branch": None, "disabled": False}}
    everything = psql(f"SELECT string_agg(details::text, ' ') FROM customer.audit_log WHERE entity_id = '{uid}'")
    assert r.json()["email"] not in everything and "token" not in everything.lower()


def test_no_secrets_in_responses_or_logs():
    it = staff("it_admin")
    r = create(it)
    texts = [r.text, httpx.get(admin_users_url(), headers=it["headers"], timeout=15).text,
             patch(it, r.json()["id"], role="it_admin").text, post_action(it, r.json()["id"], "reset-totp").text]
    for text in texts:
        low = text.lower()
        assert "password" not in low and "hash" not in low and "secret" not in low and "$argon2" not in low
        assert "token" not in low
    token = setup_link_from_mail(r.json()["email"], count=2)
    logs = subprocess.run(["docker", "compose", "logs", "--tail", "300", "customer", "gateway"], cwd=POC,
                          capture_output=True, text=True).stdout
    assert token not in logs and "$argon2" not in logs and "#token=" not in logs


def test_admin_rate_limit():
    it = staff("it_admin")
    flush_rate_limits()
    rid = str(uuid.uuid4())
    codes = [post_action(it, rid, "reset-password").status_code for _ in range(60)]
    assert set(codes) == {404}, set(codes)
    r = post_action(it, rid, "reset-password")
    assert r.status_code == 429 and int(r.headers["retry-after"]) > 60      # B7-9b: the real hourly window
    assert httpx.get(admin_users_url(), headers=it["headers"], timeout=15).status_code == 200    # GET is not limited


def _audit_count() -> int:
    return int(psql("SELECT count(*) FROM customer.audit_log WHERE action LIKE 'user.%'"))


def test_owner_admin_is_cli_only():
    """User decision (B6 review M1): the API never creates, promotes to, or changes an owner_admin account."""
    it = staff("it_admin")
    owner = staff("owner_admin")                      # created with the CLI (customer.admin)
    victim = create(it, "fleet_admin").json()
    other_it = create(it, "it_admin").json()
    before_owner = psql(f"SELECT role||status||token_version||password_hash FROM customer.users WHERE id = '{owner['user_id']}'")
    before_victim = psql(f"SELECT role||status||token_version FROM customer.users WHERE id = '{victim['id']}'")
    n = _audit_count()
    refused = [
        httpx.post(admin_users_url(), headers=it["headers"], timeout=30,
                   json={"email": unique_email("oa"), "name": "No Way", "role": "owner_admin"}),     # (a)
        patch(it, victim["id"], role="owner_admin"),                                                   # (b)
        patch(it, owner["user_id"], disabled=True),                                                    # (c)
        patch(it, owner["user_id"], branch="QC"),
        patch(it, owner["user_id"], role="fleet_admin"),
        post_action(it, owner["user_id"], "reset-password"),
        post_action(it, owner["user_id"], "reset-totp"),
        patch(it, other_it["id"], role="owner_admin"),                                                 # (d)
    ]
    for r in refused:
        assert r.status_code == 403, (r.request.method, r.request.url, r.status_code, r.text)
        assert r.headers["content-type"].startswith("application/problem+json")
        assert r.json()["detail"] == "owner_admin accounts are managed outside the API"
    assert _audit_count() == n                                                # a refused change leaves no audit row
    assert psql(f"SELECT role||status||token_version||password_hash FROM customer.users WHERE id = '{owner['user_id']}'") == before_owner
    assert psql(f"SELECT role||status||token_version FROM customer.users WHERE id = '{victim['id']}'") == before_victim
    assert psql(f"SELECT count(*) FROM customer.users WHERE email LIKE 'oa-%'") == "0"
    # the owner_admin session still works
    assert httpx.get(f"{GW}/api/v1/vehicles", headers=owner["headers"], timeout=30).status_code == 200
    # the row stays in the list, read-only, same shape as any staff row
    lst = httpx.get(admin_users_url(), headers=it["headers"], params={"role": "owner_admin", "limit": 100}, timeout=15)
    row = next(i for i in lst.json()["items"] if i["id"] == owner["user_id"])
    assert row["role"] == "owner_admin" and set(row) == {"id", "email", "name", "role", "branch", "disabled",
                                                         "mfa_enabled", "created_at", "last_login_at"}
    # other callers are still refused first (auth before this rule), other roles still work
    assert patch(owner, victim["id"], role="owner_admin").status_code == 403
    assert create(it, "branch_staff", "QC").status_code == 201
    assert create(it, "fleet_admin").status_code == 201
    assert create(it, "it_admin").status_code == 201
    assert patch(it, victim["id"], role="it_admin").status_code == 200
    assert post_action(it, other_it["id"], "reset-password").status_code == 202


def test_deleted_customer_is_not_in_admin_list_and_cannot_be_patched():
    """B7-12: the admin list/read is staff only, so a DELETED customer (scrubbed email) never shows up and causes no error."""
    it = staff("it_admin")
    c = customer()
    scrubbed = f"deleted+{c['user_id']}@deleted.invalid"
    psql(f"UPDATE customer.users SET status = 'DELETED', email = '{scrubbed}', password_hash = '!deleted' "
         f"WHERE id = '{c['user_id']}'")
    for params in ({}, {"q": "deleted.invalid"}, {"q": c["user_id"]}, {"disabled": "true"}):
        r = httpx.get(admin_users_url(), headers=it["headers"], params={**params, "limit": 100}, timeout=15)
        assert r.status_code == 200, (params, r.text)
        assert "deleted.invalid" not in r.text and c["user_id"] not in r.text, params
    assert patch(it, c["user_id"], disabled=True).status_code == 404       # customers are never admin-editable
    assert post_action(it, c["user_id"], "reset-password").status_code == 404
