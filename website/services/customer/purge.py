"""B7X-3: retention purge of the customer schema (D-65, D-67). Dry-run by default."""
from datetime import datetime, timezone

from shared.purge import REF, Step, dry_run_default, run_db_purge

D30 = f"{REF} - interval '30 days'"

STEPS = [
    Step("refresh_tokens", "refresh_tokens", "id",
         f"expires_at < {D30} AND coalesce(used_at, expires_at) < {D30} AND coalesce(revoked_at, expires_at) < {D30}"),
    Step("password_resets", "password_resets", "token_hash",
         f"expires_at < {D30} AND coalesce(used_at, expires_at) < {D30}"),
    # consents only 3 years after the account deletion request; a live account's consents are never purged
    Step("consents", "consents", "id",
         "user_id IN (SELECT u.id FROM customer.users u JOIN customer.deletion_requests d ON d.user_id = u.id "
         f"WHERE u.status = 'DELETED' AND d.requested_at < {REF} - interval '3 years')"),
    Step("audit_log", "audit_log", "id", f"occurred_at < {REF} - interval '2 years'"),
]


async def run_purge(pool, now: datetime | None = None, dry_run: bool | None = None,
                    batch: int = 500, max_batches: int = 20) -> dict:
    return await run_db_purge(pool, "customer", now or datetime.now(timezone.utc),
                              dry_run_default() if dry_run is None else dry_run, STEPS, batch, max_batches)
