"""B7X-3: retention purge of the reporting schema (D-65, D-67). Dry-run by default."""
from datetime import datetime, timezone

from shared.purge import REF, Step, dry_run_default, run_db_purge

STEPS = [
    Step("audit_log", "audit_log", "id", f"occurred_at < {REF} - interval '2 years'"),
]


async def run_purge(pool, now: datetime | None = None, dry_run: bool | None = None,
                    batch: int = 500, max_batches: int = 20) -> dict:
    return await run_db_purge(pool, "reporting", now or datetime.now(timezone.utc),
                              dry_run_default() if dry_run is None else dry_run, STEPS, batch, max_batches)
