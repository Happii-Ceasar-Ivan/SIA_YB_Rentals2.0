"""B6-6: self-protection and last-admin rules (pure)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "services"))

from customer.user_rules import admin_change_allowed as allowed  # noqa: E402

ME, OTHER = "a" * 8, "b" * 8


def admin(uid, status="ACTIVE"):
    return {"id": uid, "role": "it_admin", "status": status}


def test_self_disable_refused():
    assert allowed(ME, admin(ME), "it_admin", "DISABLED", 3) == "You cannot disable or demote your own account"


def test_self_demote_refused():
    assert allowed(ME, admin(ME), "owner_admin", "ACTIVE", 3) == "You cannot disable or demote your own account"


def test_last_admin_cannot_be_disabled_or_demoted():
    msg = "At least one active IT admin must remain"
    assert allowed(ME, admin(OTHER), "it_admin", "DISABLED", 0) == msg
    assert allowed(ME, admin(OTHER), "fleet_admin", "ACTIVE", 0) == msg


def test_normal_cases_pass():
    assert allowed(ME, admin(OTHER), "it_admin", "DISABLED", 1) is None          # another admin remains
    assert allowed(ME, admin(ME), "it_admin", "ACTIVE", 0) is None               # no change of role/status
    staff = {"id": OTHER, "role": "fleet_admin", "status": "ACTIVE"}
    assert allowed(ME, staff, "owner_admin", "DISABLED", 0) is None              # not an admin: no last-admin rule
    assert allowed(ME, admin(OTHER, "DISABLED"), "it_admin", "ACTIVE", 0) is None   # enabling is always fine
