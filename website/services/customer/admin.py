"""Dev/ops CLI to create staff and admin accounts (no public endpoint does this in B1).

  docker compose exec -T customer python -m customer.admin create-staff \
      --email desk.qc@ybrental.example --name "Desk QC" --mobile 09171234567 \
      --role branch_staff --branch QC   < password-on-stdin

The password is read from stdin (never from argv, so it does not show in the process
list) and is never printed. The account must enrol TOTP at its first login.

B6 (user decision on review finding M1): this CLI is the ONLY way to create or change an `owner_admin`
account. The admin API (/api/v1/admin/users) refuses to create one, promote to it, or change, reset, disable
or enable one (403); owner_admin rows stay visible there, read-only.
"""
import argparse
import asyncio
import sys

from customer import crypto
from shared.common import create_pool

STAFF_ROLES = ("branch_staff", "fleet_admin", "owner_admin", "it_admin")


async def create_staff(a: argparse.Namespace, password: str) -> str:
    pool = await create_pool(attempts=3)
    try:
        pw_hash = await crypto.hash_password(password)
        async with pool.acquire() as conn:
            async with conn.transaction():
                uid = await conn.fetchval(
                    """INSERT INTO customer.users (email, password_hash, role, branch) VALUES ($1, $2, $3, $4)
                       ON CONFLICT (email) DO NOTHING RETURNING id""",
                    a.email.lower(), pw_hash, a.role, a.branch if a.role == "branch_staff" else None)
                if uid is None:
                    sys.exit("admin: email already registered")
                await conn.execute(
                    """INSERT INTO customer.profiles (user_id, full_name, mobile_enc, key_id)
                       VALUES ($1, $2, $3, $4)""",
                    uid, a.name, crypto.encrypt(a.mobile, f"profiles.mobile:{uid}"), crypto.KEY_ID)
                await conn.execute(
                    """INSERT INTO customer.audit_log (actor, action, entity, entity_id, details)
                       VALUES ('cli', 'user.create_staff', 'user', $1, jsonb_build_object('role', $2::text))""",
                    str(uid), a.role)
        return str(uid)
    finally:
        await pool.close()


def main() -> None:
    p = argparse.ArgumentParser(prog="customer.admin")
    sub = p.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("create-staff")
    c.add_argument("--email", required=True)
    c.add_argument("--name", required=True)
    c.add_argument("--mobile", required=True)
    c.add_argument("--role", required=True, choices=STAFF_ROLES)
    c.add_argument("--branch", choices=["QC", "MKT", "NAIA"])   # D-24: branch code
    a = p.parse_args()
    if (a.role == "branch_staff") != bool(a.branch):
        sys.exit("admin: --branch is required for branch_staff and only for branch_staff")
    password = sys.stdin.readline().rstrip("\r\n")
    if not 12 <= len(password) <= 128:
        sys.exit("admin: password must be 12-128 characters (read from stdin)")
    print(asyncio.run(create_staff(a, password)))


if __name__ == "__main__":
    main()
