"""B6 staff-change alert: every successful user-admin action by an it_admin mails EVERY active owner_admin (the
service decides the recipients; no request input, no setting). Needs the stack up. Two owner_admins are created
per test; the shared database holds many others, so only these two are asserted on (never counts of all mail)."""
import json
import re
import time
import uuid

import httpx
import pytest

from auth_helpers import (GW, SETUP_SUBJECT, admin_users_url, create_staff, flush_rate_limits, staff, unique_email)
from b5_helpers import mail_text, mails, wait_mails
from helpers import psql, rabbit_publish
from test_b3_outbox import compose, healthy, rabbit_healthy, wait_for

LINK = re.compile(r"https?://|#token=|reset-password", re.I)
OUTBOX_COUNT = "SELECT count(*) FROM customer.outbox WHERE routing_key = 'customer.staff.changed'"


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield
    flush_rate_limits()


def alert_mails(to: str, target_email: str, word: str) -> list[dict]:
    subject = f"Staff account {word}: {target_email}"
    return [m for m in mails(to, "Staff account") if m["Subject"] == subject]


def wait_alert(to: str, target_email: str, word: str, timeout: float = 30.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        found = alert_mails(to, target_email, word)
        if found:
            return found[0]
        time.sleep(0.4)
    raise AssertionError(f"no '{word}' alert to {to} for {target_email}")


def make_target(it, role="branch_staff", branch="QC") -> dict:
    body = {"email": unique_email("al"), "name": "Staff Test", "role": role, **({"branch": branch} if branch else {})}
    r = httpx.post(admin_users_url(), headers=it["headers"], json=body, timeout=30)
    assert r.status_code == 201, r.text
    return r.json()


def audit_id(uid: str, action: str) -> str:
    return psql(f"SELECT max(id) FROM customer.audit_log WHERE entity_id = '{uid}' AND action = '{action}'")


def test_each_of_the_six_actions_mails_both_owner_admins_once_and_nobody_else():
    it = staff("it_admin")
    owners = [create_staff("owner_admin"), create_staff("owner_admin")]
    others = [create_staff("fleet_admin"), create_staff("branch_staff", "QC")]
    target = make_target(it)
    uid, email = target["id"], target["email"]
    steps = [("created", "user.create", None),
             ("changed", "user.update", lambda: httpx.patch(admin_users_url(uid), headers=it["headers"],
                                                            json={"branch": "MKT"}, timeout=30)),
             ("disabled", "user.disable", lambda: httpx.patch(admin_users_url(uid), headers=it["headers"],
                                                              json={"disabled": True}, timeout=30)),
             ("enabled", "user.enable", lambda: httpx.patch(admin_users_url(uid), headers=it["headers"],
                                                            json={"disabled": False}, timeout=30)),
             ("password reset", "user.reset_password",
              lambda: httpx.post(admin_users_url(uid, "reset-password"), headers=it["headers"], timeout=30)),
             ("authenticator reset", "user.reset_totp",
              lambda: httpx.post(admin_users_url(uid, "reset-totp"), headers=it["headers"], timeout=30))]
    texts = []
    for word, action, call in steps:
        if call is not None:
            assert call().status_code in (200, 202), word
        for o in owners:
            m = wait_alert(o["email"], email, word)
            texts.append(m["Subject"] + "\n" + mail_text(m["ID"]))
            if word == "created":
                body = texts[-1]
                assert f"{email} (Staff Test)" in body and "branch_staff" in body and "Quezon City" in body
                assert f"{it['user_id']}" in body and "Test Staff" in body and "(PH time)" in body
                assert f"Event id: staff-changed:{audit_id(uid, action)}" in body
                assert "automatic alert" in body and "review the audit log" in body
    time.sleep(2.5)                                           # proves "once": a second mail would have arrived
    for word, _, _ in steps:
        for o in owners:
            assert len(alert_mails(o["email"], email, word)) == 1, (word, o["email"])
        for other in others + [it]:
            assert alert_mails(other["email"], email, word) == [], (word, other["email"])
    # no setup link, no token (compare with the real tokens in the setup mails), no licence/mobile/address
    setups = wait_mails(email, SETUP_SUBJECT, 3)               # create + reset-password + reset-totp
    tokens = [t for m in setups for t in re.findall(r"#token=([A-Za-z0-9_-]+)", mail_text(m["ID"]))]
    assert len(tokens) >= 3
    for text in texts:
        assert not LINK.search(text), text
        assert not any(t in text for t in tokens)
        assert not re.search(r"licen[cs]e|mobile|address(?!ed)", text.replace(email, ""), re.I), text
    # the twin of each action is in the audit log: the alert carries the same id
    assert psql(f"SELECT count(*) FROM customer.outbox WHERE message_id LIKE 'staff-changed:%' "
                f"AND payload->>'target_id' = '{uid}'") == "6"


def test_refused_actions_queue_and_send_nothing():
    it = staff("it_admin")
    owner = create_staff("owner_admin")
    target = make_target(it)
    wait_alert(owner["email"], target["email"], "created")
    before = psql(OUTBOX_COUNT)
    refused = [
        httpx.patch(admin_users_url(it["user_id"]), headers=it["headers"], json={"disabled": True}, timeout=30),   # self: 409
        httpx.post(admin_users_url(), headers=it["headers"], timeout=30,
                   json={"email": unique_email("al"), "name": "X", "role": "owner_admin"}),                          # 403
        httpx.post(admin_users_url(), headers=it["headers"], timeout=30,
                   json={"email": target["email"], "name": "X", "role": "fleet_admin"}),                             # 409
        httpx.post(admin_users_url(), headers=it["headers"], timeout=30,
                   json={"email": unique_email("al"), "name": "X", "role": "branch_staff"}),                         # 422
        httpx.patch(admin_users_url(target["id"]), headers=it["headers"], json={"role": "fleet_admin", "branch": "QC"},
                    timeout=30),                                                                                      # 422
        httpx.patch(admin_users_url(owner["user_id"]), headers=it["headers"], json={"disabled": True}, timeout=30),   # 403
        httpx.post(admin_users_url(owner["user_id"], "reset-password"), headers=it["headers"], timeout=30),          # 403
        httpx.post(admin_users_url(it["user_id"], "reset-totp"), headers=it["headers"], timeout=30),                  # 409
        httpx.patch(admin_users_url(target["id"]), headers=it["headers"], json={"branch": "QC"}, timeout=30),         # no-op 200
    ]
    assert [r.status_code for r in refused] == [409, 403, 409, 422, 422, 403, 403, 409, 200], \
        [(r.status_code, r.text[:80]) for r in refused]
    time.sleep(3)
    assert psql(OUTBOX_COUNT) == before
    assert len(alert_mails(owner["email"], target["email"], "created")) == 1
    assert alert_mails(owner["email"], target["email"], "changed") == []


def test_repeated_delivery_of_the_same_event_sends_nothing_new():
    it = staff("it_admin")
    owners = [create_staff("owner_admin"), create_staff("owner_admin")]
    target = make_target(it)
    for o in owners:
        wait_alert(o["email"], target["email"], "created")
    mid = f"staff-changed:{audit_id(target['id'], 'user.create')}"
    deadline = time.monotonic() + 15
    stored = ""
    while not stored and time.monotonic() < deadline:
        stored = psql(f"SELECT payload::text FROM notification.deliveries WHERE message_id = '{mid}'")
        time.sleep(0.3)
    assert stored, "the alert event was recorded"
    rabbit_publish("customer.staff.changed", json.loads(stored), mid)       # the broker delivers it again
    time.sleep(3)
    for o in owners:
        assert len(alert_mails(o["email"], target["email"], "created")) == 1
        assert psql(f"SELECT count(*) FROM notification.emails WHERE message_id = '{mid}' "
                    f"AND template = 'STAFF_CHANGED_ALERT' AND recipient_ref = '{o['user_id']}'") == "1"


def test_recipient_code_path_has_no_request_input():
    """No API chooses the recipients: the template fixes the audience, notification asks the customer service for
    the active owner_admins, and the event payload built from the request has no recipient field."""
    from pathlib import Path
    root = Path(__file__).resolve().parents[2] / "services"
    notif = (root / "notification" / "main.py").read_text(encoding="utf-8")
    cust = (root / "customer" / "main.py").read_text(encoding="utf-8")
    staff_part = notif.split("async def _recipients")[1].split("async def _send_emails")[0].split("if audience not in")[1]
    assert 'params={"role": audience}' in staff_part and "payload" not in staff_part
    fn = cust.split("async def _alert_staff_changed")[1].split("\n\n\n")[0]
    keys = set(re.findall(r'"(\w+)":', fn.split("enqueue(")[1]))
    assert keys == {"event_id", "action", "actor_id", "actor_name", "target_id", "target_email", "target_name",
                    "target_role", "target_branch", "at"}, keys


def test_event_survives_a_crash_between_commit_and_relay():
    it = staff("it_admin")
    owners = [create_staff("owner_admin"), create_staff("owner_admin")]
    target = make_target(it)
    for o in owners:
        wait_alert(o["email"], target["email"], "created")
    try:
        compose("stop", "rabbitmq")
        r = httpx.patch(admin_users_url(target["id"]), headers=it["headers"], json={"disabled": True}, timeout=30)
        assert r.status_code == 200, r.text
        mid = f"staff-changed:{audit_id(target['id'], 'user.disable')}"
        time.sleep(2)                                           # the relay tries and fails at least once
        assert psql(f"SELECT count(*) FROM customer.outbox WHERE message_id = '{mid}' AND published_at IS NULL") == "1"
        compose("kill", "customer")                             # the crash between commit and publish
        compose("start", "rabbitmq")
        assert wait_for(rabbit_healthy, 90) is not None, "rabbitmq did not come back"
        compose("start", "customer")
        assert wait_for(lambda: healthy("http://127.0.0.1:8005/health"), 90) is not None, "customer did not come back"
        assert wait_for(lambda: psql(f"SELECT count(*) FROM customer.outbox WHERE message_id = '{mid}' "
                                     f"AND published_at IS NULL") == "0", 60) is not None
        for o in owners:
            wait_alert(o["email"], target["email"], "disabled", timeout=60)
        time.sleep(2)
        for o in owners:
            assert len(alert_mails(o["email"], target["email"], "disabled")) == 1
    finally:
        compose("start", "rabbitmq")
        wait_for(rabbit_healthy, 90)
        compose("start", "customer")
        wait_for(lambda: healthy("http://127.0.0.1:8005/health"), 90)
        flush_rate_limits()
