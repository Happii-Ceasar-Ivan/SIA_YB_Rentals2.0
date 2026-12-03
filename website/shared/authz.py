"""Authorisation helper used by every service (B1-4, FR-AUTH-006).

Identity comes ONLY from headers the gateway sets after verifying the JWT
(X-User-Id, X-User-Role, X-User-Branch). The gateway never forwards client-sent
copies (header allowlist), so a browser cannot forge them.

A request with no identity headers did not come through an authenticated gateway
route: it is service-internal (consumers, the POC tests on the 127.0.0.1 ports).
TEMPORARY (B0/B1): the service ports are published on 127.0.0.1 for the POC tests;
B6 removes them so only the gateway can reach the services.

Rule set (deny by default):
  customer      -> only records they own
  branch_staff  -> only records of their own branch
  fleet_admin, owner_admin -> all branches
  it_admin      -> no customer records
Callers answer a denied read with 404 (do not reveal that the record exists).
"""
import re
from dataclasses import dataclass

from fastapi import Request

ROLES = {"customer", "branch_staff", "fleet_admin", "owner_admin", "it_admin"}
STAFF = {"branch_staff", "fleet_admin", "owner_admin", "it_admin"}
ALL_BRANCHES = {"fleet_admin", "owner_admin"}
_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


@dataclass(frozen=True)
class Identity:
    user_id: str | None
    role: str | None
    branch: str | None

    @property
    def internal(self) -> bool:
        return self.user_id is None and self.role is None

    @property
    def is_customer(self) -> bool:
        return self.role == "customer"


class BadIdentity(Exception):
    """Identity headers present but malformed: treat as a gateway bug, refuse."""


def identity(request: Request) -> Identity:
    uid = request.headers.get("x-user-id")
    role = request.headers.get("x-user-role")
    branch = request.headers.get("x-user-branch") or None
    if uid is None and role is None:
        return Identity(None, None, None)
    if not uid or not _UUID.match(uid) or role not in ROLES:
        raise BadIdentity()
    if role == "branch_staff" and not branch:
        raise BadIdentity()
    return Identity(uid, role, branch if role == "branch_staff" else None)


def can_read(ident: Identity, owner_id: str | None, branch: str | None) -> bool:
    """May `ident` read a customer record owned by `owner_id` at `branch`?"""
    if ident.internal:
        return True
    if ident.role == "customer":
        return owner_id is not None and owner_id == ident.user_id
    if ident.role == "branch_staff":
        return branch is not None and branch == ident.branch
    return ident.role in ALL_BRANCHES


async def scope_to_customer(conn, ident: Identity) -> None:
    """Inside a transaction: limit RLS-scoped tables to this customer (SET LOCAL)."""
    if ident.is_customer:
        await conn.execute("SELECT set_config('app.customer_id', $1, true)", ident.user_id)
