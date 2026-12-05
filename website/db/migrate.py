"""One-shot migration runner (the `migrate` compose service).

Applies website/db/migrations/<folder>/NNN_*.sql in order: `_cluster` first, then one
folder per service schema. Each file runs in its own transaction and is recorded in
public.schema_migrations with its SHA-256; a changed, already-applied file stops the run
(migrations are append-only: fix forward with a new numbered file).
Afterwards the service roles get LOGIN + their password from the environment.

Env: MIGRATE_DATABASE_URL (admin DSN), BOOKING_DB_PASSWORD, BILLING_DB_PASSWORD,
NOTIFICATION_DB_PASSWORD, CUSTOMER_DB_PASSWORD, FLEET_DB_PASSWORD, RENTAL_DB_PASSWORD, REPORTING_DB_PASSWORD. Values are never printed.
"""
import asyncio
import hashlib
import os
import re
import sys
from pathlib import Path

import asyncpg

MIGRATIONS = Path(__file__).resolve().parent / "migrations"
ORDER = ["_cluster", "customer", "fleet", "booking", "billing", "notification", "rental", "reporting"]
FILE_RE = re.compile(r"^\d{3}_[a-z0-9_]+\.sql$")
ROLE_PASSWORDS = {"booking_svc": "BOOKING_DB_PASSWORD",
                  "billing_svc": "BILLING_DB_PASSWORD",
                  "notification_svc": "NOTIFICATION_DB_PASSWORD",
                  "customer_svc": "CUSTOMER_DB_PASSWORD",
                  "fleet_svc": "FLEET_DB_PASSWORD",
                  "rental_svc": "RENTAL_DB_PASSWORD",
                  "reporting_svc": "REPORTING_DB_PASSWORD"}
LOCK_ID = 802_101  # pg advisory lock: one migrator at a time


def plan() -> list[tuple[str, Path]]:
    folders = [d.name for d in MIGRATIONS.iterdir() if d.is_dir()]
    unknown = sorted(set(folders) - set(ORDER))
    if unknown:
        sys.exit(f"migrate: unknown migration folder(s) {unknown}; add them to ORDER")
    files = []
    for folder in ORDER:
        for f in sorted((MIGRATIONS / folder).glob("*.sql")):
            if not FILE_RE.match(f.name):
                sys.exit(f"migrate: bad file name {folder}/{f.name} (want NNN_name.sql)")
            files.append((folder, f))
    return files


async def main() -> None:
    conn = await asyncpg.connect(os.environ["MIGRATE_DATABASE_URL"])
    try:
        await conn.execute("SELECT pg_advisory_lock($1)", LOCK_ID)
        await conn.execute("""CREATE TABLE IF NOT EXISTS public.schema_migrations (
            folder text NOT NULL, filename text NOT NULL, sha256 text NOT NULL,
            applied_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (folder, filename))""")
        applied = {(r["folder"], r["filename"]): r["sha256"]
                   for r in await conn.fetch("SELECT folder, filename, sha256 FROM public.schema_migrations")}
        for folder, path in plan():
            sql = path.read_text(encoding="utf-8")
            digest = hashlib.sha256(sql.encode()).hexdigest()
            key = (folder, path.name)
            if key in applied:
                if applied[key] != digest:
                    sys.exit(f"migrate: {folder}/{path.name} changed after it was applied")
                continue
            async with conn.transaction():
                await conn.execute(sql)
                await conn.execute("INSERT INTO public.schema_migrations (folder, filename, sha256) "
                                   "VALUES ($1, $2, $3)", folder, path.name, digest)
            print(f"migrate: applied {folder}/{path.name}", flush=True)
        for role, env in ROLE_PASSWORDS.items():
            password = os.environ.get(env, "")
            if len(password) < 16:
                sys.exit(f"migrate: {env} is missing or shorter than 16 characters")
            stmt = await conn.fetchval("SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', $1::text, $2::text)",
                                       role, password)
            await conn.execute(stmt)
        print("migrate: done", flush=True)
    finally:
        await conn.close()


if __name__ == "__main__":
    asyncio.run(main())
