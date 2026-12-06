"""B6 staff-change alert, pure checks: the STAFF_CHANGED_ALERT template (no database, no broker)."""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "services"))
sys.path.insert(0, str(ROOT))

import pytest  # noqa: E402
from notification import templates  # noqa: E402
from shared import outbox  # noqa: E402

ACTOR = "11111111-1111-4111-8111-111111111111"
TARGET = "22222222-2222-4222-8222-222222222222"
EVENT = {"event_id": "staff-changed:42", "action": "user.disable", "actor_id": ACTOR, "actor_name": "Ines IT",
         "target_id": TARGET, "target_email": "desk.qc@example.com", "target_name": "Desk QC",
         "target_role": "branch_staff", "target_branch": "QC", "at": "2030-05-01T09:30:00+08:00"}
LINK = re.compile(r"https?://|#token=|reset-password", re.I)


def one(payload=None):
    mails = templates.render("customer.staff.changed", payload if payload is not None else EVENT,
                             site="https://yb.example")
    assert len(mails) == 1
    return mails[0]


def test_alert_goes_to_owner_admins_and_says_what_who_when_and_the_event_id():
    m = one()
    assert (m.template, m.audience) == ("STAFF_CHANGED_ALERT", "owner_admin")
    assert m.subject == "Staff account disabled: desk.qc@example.com"
    for text in ("disabled", "desk.qc@example.com (Desk QC)", "branch_staff", "Quezon City", "Ines IT", ACTOR,
                 "01 May 2030, 09:30 (PH time)", "Event id: staff-changed:42",
                 "automatic alert", "contact the IT administrator and review the audit log"):
        assert text in m.body, text


@pytest.mark.parametrize("action,word", [("user.create", "created"), ("user.update", "changed"),
                                         ("user.disable", "disabled"), ("user.enable", "enabled"),
                                         ("user.reset_password", "password reset"),
                                         ("user.reset_totp", "authenticator reset")])
def test_each_of_the_six_actions_has_its_own_subject(action, word):
    assert one({**EVENT, "action": action}).subject == f"Staff account {word}: desk.qc@example.com"


def test_no_link_token_or_customer_data_even_if_the_payload_carries_them():
    dirty = {**EVENT, "setup_link": "https://yb.example/reset-password#token=SECRET", "token": "SECRET",
             "password_hash": "$argon2id$x", "licence": "N01-23-456789", "mobile": "09171234567",
             "address": "1 Some Street"}
    m = one(dirty)
    text = m.subject + m.body
    assert not LINK.search(text)
    for banned in ("SECRET", "argon2", "N01-23", "09171234567", "Some Street", "licence", "mobile", "address"):
        assert banned.lower() not in text.lower(), banned


def test_recipients_cannot_come_from_the_event():
    """The audience is fixed in the template; the payload has no say (no address, no audience, no recipient list)."""
    m = one({**EVENT, "audience": "customer", "to": "evil@example.com", "recipients": ["evil@example.com"],
             "customer_id": ACTOR})
    assert m.audience == "owner_admin" and "evil@example.com" not in m.body


def test_values_are_one_line():
    m = one({**EVENT, "target_name": "Bad\nBcc: x@example.com\r\nName", "actor_name": "A\nB"})
    assert "\n" not in m.subject
    assert "Bcc: x@example.com\nName" not in m.body


@pytest.mark.parametrize("missing", ["action", "target_email", "actor_id", "at", "event_id"])
def test_incomplete_event_sends_nothing(missing):
    assert templates.render("customer.staff.changed", {k: v for k, v in EVENT.items() if k != missing}) == []


def test_bad_time_sends_nothing_and_does_not_crash():
    assert templates.render("customer.staff.changed", {**EVENT, "at": "not a time"}) == []


def test_customer_outbox_has_its_own_relay_lock():
    assert "customer" in outbox.LOCK_IDS
    assert len(set(outbox.LOCK_IDS.values())) == len(outbox.LOCK_IDS)


def test_names_typed_by_an_it_admin_cannot_carry_a_link():
    from services.notification.templates import render
    p = {"action": "user.create", "target_email": "a@yb.example", "target_name": "Pay now http://evil.example/x www.evil.example",
         "actor_id": "u1", "actor_name": "Bob https://evil.example", "at": "2026-12-06T10:00:00+08:00", "event_id": "staff-changed:1",
         "target_role": "branch_staff"}
    body = render("customer.staff.changed", p, "https://site.example")[0].body
    assert "evil.example" not in body and "://" not in body.replace("https://site.example", "")
    assert "[link removed]" in body
