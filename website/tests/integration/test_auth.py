"""B1-1/2/3 auth through the gateway: sign-up + consent, login, JWT, refresh rotation and
reuse detection, CSRF, logout, password reset via Mailpit, staff TOTP. Needs the stack up."""
import re
import time
import uuid

import httpx
import jwt
import pyotp
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from auth_helpers import (GW, PASSWORD, create_staff, customer, flush_rate_limits, login, next_code,
                          private_key_bytes, session_from, signup, staff, unique_email)
from helpers import psql

MAILPIT = "http://localhost:8025/api/v1"


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield


def _refresh(refresh: str | None, csrf: str | None, header: str | None = "same") -> httpx.Response:
    cookies = "; ".join(f"{k}={v}" for k, v in (("yb_refresh", refresh), ("yb_csrf", csrf)) if v)
    headers = {"Cookie": cookies} if cookies else {}
    if header == "same" and csrf:
        headers["X-CSRF-Token"] = csrf
    elif header not in (None, "same"):
        headers["X-CSRF-Token"] = header
    return httpx.post(f"{GW}/api/v1/auth/refresh", headers=headers, timeout=15)


# ---- sign-up (FR-AUTH-001, NFR-PRIV) ----------------------------------------------------
def test_signup_records_consent_and_encrypts_personal_data():
    acct = signup(address="12 Mabini St, Quezon City")
    uid = acct["user_id"]
    assert psql(f"SELECT purpose || '|' || notice_version || '|' || granted FROM customer.consents "
                f"WHERE user_id = '{uid}'") == "account_and_rental_processing|2026-12-01|true"
    raw = psql(f"SELECT encode(mobile_enc, 'escape') || encode(address_enc, 'escape') "
               f"FROM customer.profiles WHERE user_id = '{uid}'")
    assert "0917" not in raw and "Mabini" not in raw          # unreadable in psql
    assert psql(f"SELECT password_hash FROM customer.users WHERE id = '{uid}'").startswith("$argon2id$")


def test_signup_without_consent_is_refused():
    r = httpx.post(f"{GW}/api/v1/auth/signup", json={"email": unique_email(), "password": PASSWORD,
                   "name": "No Consent", "mobile": "09171234567", "consent": False}, timeout=15)
    assert r.status_code == 422 and r.json()["title"] == "Consent required"


def test_signup_validation_never_echoes_the_password():
    secret_pw = "short-" + uuid.uuid4().hex[:4]
    r = httpx.post(f"{GW}/api/v1/auth/signup", json={"email": unique_email(), "password": secret_pw,
                   "name": "X", "mobile": "123", "consent": True}, timeout=15)
    assert r.status_code == 422 and secret_pw not in r.text
    assert {e["field"] for e in r.json()["errors"]} == {"password", "mobile"}


def test_duplicate_email_409():
    acct = signup()
    r = httpx.post(f"{GW}/api/v1/auth/signup", json={"email": acct["email"].upper(), "password": PASSWORD,
                   "name": "Dup", "mobile": "09171234567", "consent": True}, timeout=15)
    assert r.status_code == 409


def test_signup_injection_payload_is_stored_literally():
    name = "x'); DROP TABLE customer.users;--"
    acct = signup(name=name)
    s = session_from(login(acct["email"], acct["password"]))
    assert httpx.get(f"{GW}/api/v1/me", headers=s["headers"]).json()["name"] == name
    assert psql("SELECT count(*) FROM customer.users") != "0"


# ---- login + JWT (FR-AUTH-002, B1-2) -------------------------------------------------------------
def test_login_returns_short_jwt_and_session_cookies():
    acct = signup()
    r = login(acct["email"], acct["password"])
    assert r.status_code == 200
    body = r.json()
    assert body["token_type"] == "Bearer" and body["expires_in"] == 900
    claims = jwt.decode(body["access_token"], options={"verify_signature": False})
    assert claims["sub"] == acct["user_id"] and claims["role"] == "customer"
    assert claims["exp"] - claims["iat"] <= 900 and claims["aud"] == "yb-api"
    cookies = {c.split("=", 1)[0]: c.lower() for c in r.headers.get_list("set-cookie")}
    assert {"yb_refresh", "yb_csrf"} <= cookies.keys()
    for part in ("httponly", "secure", "samesite=strict", "path=/api/v1/auth"):
        assert part in cookies["yb_refresh"], cookies["yb_refresh"]
    assert "httponly" not in cookies["yb_csrf"] and "samesite=strict" in cookies["yb_csrf"]
    me = httpx.get(f"{GW}/api/v1/me", headers={"Authorization": f"Bearer {body['access_token']}"})
    assert me.status_code == 200 and me.json()["email"] == acct["email"] and me.json()["mobile"] == "09171234567"


def test_login_errors_do_not_reveal_which_field_was_wrong():
    acct = signup()
    wrong_pw = login(acct["email"], "Wrong-Password-123")
    no_user = login(unique_email(), "Wrong-Password-123")
    assert wrong_pw.status_code == no_user.status_code == 401
    assert wrong_pw.json() == no_user.json()


def _forge(claims: dict, key=None) -> str:
    key = key or Ed25519PrivateKey.from_private_bytes(private_key_bytes())
    now = int(time.time())
    base = {"iss": "yb-customer", "aud": "yb-api", "iat": now, "exp": now + 600, "sub": str(uuid.uuid4()),
            "role": "customer"}
    return jwt.encode({**base, **claims}, key, algorithm="EdDSA")


@pytest.mark.parametrize("label,token", [
    ("expired", lambda: _forge({"iat": int(time.time()) - 1000, "exp": int(time.time()) - 10})),
    ("other key", lambda: _forge({}, Ed25519PrivateKey.generate())),
    ("wrong audience", lambda: _forge({"aud": "yb-mfa-setup"})),
    ("wrong issuer", lambda: _forge({"iss": "evil"})),
    ("unknown role", lambda: _forge({"role": "superuser"})),
    ("alg none", lambda: jwt.encode({"sub": str(uuid.uuid4()), "role": "owner_admin", "aud": "yb-api",
                                     "iss": "yb-customer", "exp": int(time.time()) + 600,
                                     "iat": int(time.time())}, None, algorithm="none")),
    ("HS256 with public key", lambda: "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoib3duZXJfYWRtaW4ifQ.x"),
    ("garbage", lambda: "not-a-jwt"),
])
def test_bad_access_tokens_401(label, token):
    r = httpx.get(f"{GW}/api/v1/me", headers={"Authorization": f"Bearer {token()}"})
    assert r.status_code == 401, label
    assert r.headers.get("www-authenticate") == "Bearer"


def test_client_sent_identity_headers_are_ignored():
    victim = customer()
    attacker = customer()
    # Spoofed X-User-* headers must not change who the gateway says the caller is.
    r = httpx.get(f"{GW}/api/v1/me", headers={**attacker["headers"], "X-User-Id": victim["user_id"],
                                              "X-User-Role": "owner_admin"})
    assert r.status_code == 200 and r.json()["user_id"] == attacker["user_id"]
    anon = httpx.get(f"{GW}/api/v1/me", headers={"X-User-Id": victim["user_id"], "X-User-Role": "customer"})
    assert anon.status_code == 401


# ---- refresh rotation, reuse, CSRF, logout (B1-2, B1-6 CSRF) ---------------------------------
def test_refresh_rotates_and_reuse_revokes_the_session():
    s = customer()
    r1 = _refresh(s["refresh"], s["csrf"])
    s1 = session_from(r1)
    assert s1["refresh"] and s1["refresh"] != s["refresh"]
    # The old token was rotated away: presenting it again is reuse -> whole session revoked.
    reuse = _refresh(s["refresh"], s["csrf"])
    assert reuse.status_code == 401
    assert _refresh(s1["refresh"], s1["csrf"]).status_code == 401   # the newer token died too
    fam = psql(f"SELECT count(*) FILTER (WHERE revoked_at IS NULL) FROM customer.refresh_tokens "
               f"WHERE user_id = '{s['user_id']}'")
    assert fam == "0"


def test_refresh_and_logout_need_csrf_token():
    s = customer()
    assert _refresh(s["refresh"], s["csrf"], header=None).status_code == 403
    assert _refresh(s["refresh"], s["csrf"], header="wrong-token").status_code == 403
    no_hdr = httpx.post(f"{GW}/api/v1/auth/logout", headers={"Cookie": f"yb_refresh={s['refresh']}; yb_csrf={s['csrf']}"})
    assert no_hdr.status_code == 403
    assert _refresh(s["refresh"], s["csrf"]).status_code == 200      # token still valid after the 403s


def test_logout_revokes_refresh_token():
    s = customer()
    r = httpx.post(f"{GW}/api/v1/auth/logout", headers={
        "Cookie": f"yb_refresh={s['refresh']}; yb_csrf={s['csrf']}", "X-CSRF-Token": s["csrf"]})
    assert r.status_code == 204
    assert any(c.startswith("yb_refresh=") for c in r.headers.get_list("set-cookie"))  # cleared
    assert _refresh(s["refresh"], s["csrf"]).status_code == 401


def test_refresh_without_cookie_401():
    assert _refresh(None, "abc").status_code == 401


# ---- password reset by email (FR-AUTH-002, D-09 Mailpit) ---------------------------------------
def _reset_link(email: str) -> str:
    deadline = time.time() + 10
    while time.time() < deadline:
        found = httpx.get(f"{MAILPIT}/search", params={"query": f"to:{email}"}).json()
        if found.get("messages"):
            msg = httpx.get(f"{MAILPIT}/message/{found['messages'][0]['ID']}").json()
            return re.search(r"#token=([A-Za-z0-9_-]+)", msg["Text"]).group(1)
        time.sleep(0.3)
    raise AssertionError("reset email not received")


def test_password_reset_flow():
    s = customer()
    r = httpx.post(f"{GW}/api/v1/auth/password-reset/request", json={"email": s["email"]})
    assert r.status_code == 202
    unknown = httpx.post(f"{GW}/api/v1/auth/password-reset/request", json={"email": unique_email()})
    assert unknown.status_code == 202 and unknown.json() == r.json()   # no enumeration
    token = _reset_link(s["email"])
    new_pw = "Brand-New-Password-77"
    ok = httpx.post(f"{GW}/api/v1/auth/password-reset/confirm", json={"token": token, "new_password": new_pw})
    assert ok.status_code == 204
    again = httpx.post(f"{GW}/api/v1/auth/password-reset/confirm", json={"token": token, "new_password": new_pw})
    assert again.status_code == 400                                   # single use
    assert login(s["email"], s["password"]).status_code == 401
    assert login(s["email"], new_pw).status_code == 200
    assert _refresh(s["refresh"], s["csrf"]).status_code == 401       # old sessions ended


# ---- staff TOTP (FR-AUTH-003, B1-3) ----------------------------------------------------------------
def test_staff_must_enrol_mfa_before_getting_a_session():
    acct = create_staff("branch_staff", "Quezon City")
    r = login(acct["email"], acct["password"])
    assert r.status_code == 200 and r.json()["mfa_setup_required"] is True
    assert "access_token" not in r.json() and not r.headers.get_list("set-cookie")
    # The setup token is not an access token.
    assert httpx.get(f"{GW}/api/v1/me", headers={"Authorization": f"Bearer {r.json()['setup_token']}"}).status_code == 401


def test_staff_login_without_or_with_bad_totp_is_refused():
    s = staff()
    no_code = login(s["email"], s["password"])
    assert no_code.status_code == 401 and no_code.json().get("mfa_required") is True
    assert "access_token" not in no_code.json()
    assert login(s["email"], s["password"], totp="000000").status_code == 401
    good = login(s["email"], s["password"], totp=next_code(s["secret"]))
    assert good.status_code == 200
    claims = jwt.decode(good.json()["access_token"], options={"verify_signature": False})
    assert claims["role"] == "branch_staff" and claims["branch"] == "Quezon City"


def test_totp_code_cannot_be_replayed():
    s = staff()
    code = next_code(s["secret"])
    assert login(s["email"], s["password"], totp=code).status_code == 200
    assert login(s["email"], s["password"], totp=code).status_code == 401


def test_admin_roles_also_need_totp():
    for role in ("fleet_admin", "owner_admin", "it_admin"):
        acct = create_staff(role)
        assert login(acct["email"], acct["password"]).json().get("mfa_setup_required") is True, role


def test_totp_secret_is_encrypted_at_rest():
    s = staff()
    raw = psql(f"SELECT encode(mfa_secret_enc, 'escape') FROM customer.users WHERE id = '{s['user_id']}'")
    assert s["secret"] not in raw
    assert pyotp.TOTP(s["secret"]).now().isdigit()
