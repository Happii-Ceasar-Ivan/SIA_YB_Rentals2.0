"""B1 test helpers: create customers and staff and get tokens through the gateway (:8080).
Secrets come from website/.env (helpers.ENV) and are never printed."""
import base64
import subprocess
import time
import uuid

import httpx
import pyotp

from helpers import ENV, POC

GW = "http://127.0.0.1:8080"   # 127.0.0.1: "localhost" costs ~2.3 s per call on this Windows host (IPv6 first)
PASSWORD = "Correct-Horse-Battery-9"


def flush_rate_limits() -> None:
    """Tests share one client IP; clear the rl:* counters between tests that need it."""
    subprocess.run(["docker", "compose", "exec", "-T", "redis", "sh", "-c",
                    "redis-cli --scan --pattern 'rl:*' | xargs -r redis-cli del > /dev/null"],
                   cwd=POC, capture_output=True, text=True, check=True)


def unique_email(prefix: str = "cust") -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}@example.com"


def signup(email: str | None = None, password: str = PASSWORD, **extra) -> dict:
    email = email or unique_email()
    body = {"email": email, "password": password, "name": "Test Customer", "mobile": "09171234567",
            "consent": True, **extra}
    r = httpx.post(f"{GW}/api/v1/auth/signup", json=body, timeout=15)
    assert r.status_code == 201, r.text
    return {"email": email, "password": password, "user_id": r.json()["user_id"]}


def login(email: str, password: str, totp: str | None = None) -> httpx.Response:
    body = {"email": email, "password": password}
    if totp:
        body["totp"] = totp
    return httpx.post(f"{GW}/api/v1/auth/login", json=body, timeout=15)


def session_from(resp: httpx.Response) -> dict:
    """Access token + the two session cookies from a login/refresh/confirm response."""
    assert resp.status_code == 200, resp.text
    cookies = {}
    for raw in resp.headers.get_list("set-cookie"):
        name, _, rest = raw.partition("=")
        cookies[name] = rest.split(";", 1)[0]
    token = resp.json()["access_token"]
    return {"token": token, "headers": {"Authorization": f"Bearer {token}"},
            "refresh": cookies.get("yb_refresh"), "csrf": cookies.get("yb_csrf")}


def customer() -> dict:
    """A new signed-up and logged-in customer."""
    acct = signup()
    return acct | session_from(login(acct["email"], acct["password"]))


def create_staff(role: str, branch: str | None = None) -> dict:
    email = unique_email(role.replace("_", "-"))
    cmd = ["docker", "compose", "exec", "-T", "customer", "python", "-m", "customer.admin", "create-staff",
           "--email", email, "--name", "Test Staff", "--mobile", "09181234567", "--role", role]
    if branch:
        cmd += ["--branch", branch]
    out = subprocess.run(cmd, cwd=POC, input=PASSWORD + "\n", capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
    return {"email": email, "password": PASSWORD, "user_id": out.stdout.strip().splitlines()[-1]}


def staff(role: str = "branch_staff", branch: str | None = "QC") -> dict:
    """A staff account that has enrolled TOTP; returns its session and TOTP secret."""
    acct = create_staff(role, branch if role == "branch_staff" else None)
    first = login(acct["email"], acct["password"])
    assert first.status_code == 200 and first.json().get("mfa_setup_required"), first.text
    setup = {"Authorization": f"Bearer {first.json()['setup_token']}"}
    enrol = httpx.post(f"{GW}/api/v1/auth/mfa/enroll", headers=setup, timeout=15)
    assert enrol.status_code == 200, enrol.text
    secret = enrol.json()["secret"]
    conf = httpx.post(f"{GW}/api/v1/auth/mfa/confirm", headers=setup,
                      json={"totp": pyotp.TOTP(secret).now()}, timeout=15)
    return acct | {"secret": secret, "step_used": int(time.time() // 30)} | session_from(conf)


def next_code(secret: str) -> str:
    """A code for the next 30 s step (accepted thanks to ±1 drift, and newer than the last)."""
    return pyotp.TOTP(secret).at(time.time() + 30)


def private_key_bytes() -> bytes:
    v = ENV["JWT_PRIVATE_KEY"]
    return base64.urlsafe_b64decode(v + "=" * (-len(v) % 4))


# ---- B6-6 staff user management helpers ----------------------------------------------------
SETUP_SUBJECT = "Set up your YB Rental staff account"


def admin_users_url(user_id: str | None = None, action: str | None = None) -> str:
    url = f"{GW}/api/v1/admin/users"
    if user_id:
        url += f"/{user_id}"
    return url + (f"/{action}" if action else "")


def setup_link_from_mail(email: str, count: int = 1) -> str:
    """The token of the newest setup mail to `email` once `count` mails arrived (the link has it in #token=)."""
    import re
    from b5_helpers import mail_text, wait_mails
    found = wait_mails(email, SETUP_SUBJECT, count)
    text = mail_text(found[0]["ID"])      # Mailpit lists the newest first
    return re.search(r"#token=([A-Za-z0-9_-]+)", text).group(1)


def finish_setup(email: str, token: str, password: str = PASSWORD) -> dict:
    """Use the setup link (set the password), log in, enrol TOTP. Returns the account with its session."""
    r = httpx.post(f"{GW}/api/v1/auth/password-reset/confirm", json={"token": token, "new_password": password},
                   timeout=15)
    assert r.status_code == 204, r.text
    first = login(email, password)
    assert first.status_code == 200 and first.json().get("mfa_setup_required"), first.text
    setup = {"Authorization": f"Bearer {first.json()['setup_token']}"}
    enrol = httpx.post(f"{GW}/api/v1/auth/mfa/enroll", headers=setup, timeout=15)
    assert enrol.status_code == 200, enrol.text
    secret = enrol.json()["secret"]
    conf = httpx.post(f"{GW}/api/v1/auth/mfa/confirm", headers=setup, json={"totp": pyotp.TOTP(secret).now()},
                      timeout=15)
    return {"email": email, "password": password, "secret": secret} | session_from(conf)
