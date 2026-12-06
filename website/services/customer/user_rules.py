"""B6-6: the self-protection and last-admin rules for PATCH /v1/admin/users/{id} (stdlib only)."""


def admin_change_allowed(caller_id: str, target: dict, new_role: str, new_status: str,
                         other_active_admins: int) -> str | None:
    """target: {id, role, status}. Returns the 409 title when the change is refused, else None."""
    if target["id"] == caller_id and (new_status == "DISABLED" or new_role != "it_admin"):
        return "You cannot disable or demote your own account"
    removes_admin = (target["role"] == "it_admin" and target["status"] == "ACTIVE"
                     and (new_status == "DISABLED" or new_role != "it_admin"))
    if removes_admin and other_active_admins == 0:
        return "At least one active IT admin must remain"
    return None
