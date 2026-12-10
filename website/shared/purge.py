"""B7X-3 retention purge helper (D-65, D-67). Used by every service that owns data with a retention limit.

One purge run = one transaction per (schema, job, UTC day): an advisory lock serialises two workers, a
`<schema>.job_runs` row (job 'purge' or 'purge_dry', run_hour = UTC midnight of the day) makes the day run once,
and ONE audit row with counts only (no ids, no personal values) is written with the deletes.

Safety:
- Dry run is the default (RETENTION_PURGE_DRY_RUN must be exactly "false", any case, to delete). A dry run counts
  with the same WHERE and deletes nothing; it claims 'purge_dry' only, so a later real run of the same day is free.
- Every age condition uses REF = LEAST(<job clock>, now()): a wrong or future job clock can only be more careful.
- The database role's RESTRICTIVE DELETE policies repeat the age rules against the DB clock (migrations), so even
  a bug here cannot delete a young row. A DELETE blocked by RLS removes 0 rows silently; counts show it.
- Deletes go in batches by primary key, at most `max_batches` per step; `capped` says the cap was hit.
"""
import asyncio
import json
import logging
import os
from datetime import datetime, timezone
from typing import Awaitable, Callable, NamedTuple

log = logging.getLogger("purge")

SCHEMAS = frozenset({"customer", "billing", "notification", "booking", "fleet", "reporting", "rental"})
# Reference time of every age condition: the job clock, never later than the database clock.
REF = "LEAST($1::timestamptz, now())"


class Step(NamedTuple):
    name: str
    table: str      # table name inside the schema
    pk: str         # primary key column
    where: str      # age condition; may use REF ($1)
    # Optional custom step (a multi-table cascade): async fn(conn, now, dry_run, batch, max_batches) ->
    # (counts dict, capped bool). When set, table/pk/where are ignored; the counts are merged by key.
    fn: Callable | None = None


def dry_run_default() -> bool:
    """True unless RETENTION_PURGE_DRY_RUN is the string "false" (any case)."""
    return os.environ.get("RETENTION_PURGE_DRY_RUN", "").strip().lower() != "false"


def interval_seconds() -> float:
    return float(os.environ.get("RETENTION_PURGE_INTERVAL_SECONDS", "3600"))


def floor_day(now: datetime) -> datetime:
    """UTC midnight of `now` (an hour boundary, so it passes the job_runs CHECK)."""
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    return now.astimezone(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)


async def run_db_purge(pool, schema: str, now: datetime, dry_run: bool, steps: list[Step],
                       batch: int = 500, max_batches: int = 20) -> dict:
    if schema not in SCHEMAS:
        raise ValueError(f"unknown purge schema {schema!r}")
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    slot = floor_day(now)
    job = "purge_dry" if dry_run else "purge"
    counts: dict[str, int] = {}
    failed: list[str] = []
    capped = False
    async with pool.acquire() as conn:
        async with conn.transaction():
            await conn.execute("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
                               f"{schema}.job:{job}:{slot.isoformat()}")
            if await conn.fetchval(f"SELECT 1 FROM {schema}.job_runs WHERE job = $1 AND run_hour = $2", job, slot):
                return {"skipped": True}
            for st in steps:
                tbl = f"{schema}.{st.table}"
                try:
                    async with conn.transaction():          # savepoint: one failing step does not stop the rest
                        if st.fn is not None:
                            step_counts, step_capped = await st.fn(conn, now, dry_run, batch, max_batches)
                            counts.update(step_counts)
                            capped = capped or step_capped
                            continue
                        if dry_run:
                            counts[st.name] = await conn.fetchval(
                                f"SELECT count(*) FROM {tbl} WHERE {st.where}", now)
                            continue
                        total = 0
                        for _ in range(max_batches):
                            status = await conn.execute(
                                f"DELETE FROM {tbl} WHERE {st.pk} IN "
                                f"(SELECT {st.pk} FROM {tbl} WHERE {st.where} LIMIT $2)", now, batch)
                            n = int(status.split()[-1])
                            total += n
                            if n < batch:
                                break
                        else:
                            if await conn.fetchval(
                                    f"SELECT EXISTS (SELECT 1 FROM {tbl} WHERE {st.where})", now):
                                capped = True
                        counts[st.name] = total
                except Exception as exc:  # noqa: BLE001 - recorded by step name, nothing else
                    failed.append(st.name)
                    log.error("purge step failed", extra={"schema": schema, "step": st.name,
                                                          "error": type(exc).__name__})
            result = {"dry_run": dry_run, "as_of": now.isoformat(), "counts": counts,
                      "capped": capped, "failed": failed}
            await conn.execute(
                f"""INSERT INTO {schema}.audit_log (actor, action, entity, entity_id, details)
                    VALUES ('system', $1, 'retention', $2, $3::jsonb)""",
                "retention.purge.dry_run" if dry_run else "retention.purge", slot.date().isoformat(),
                json.dumps(result))
            await conn.execute(
                f"INSERT INTO {schema}.job_runs (job, run_hour, result) VALUES ($1, $2, $3::jsonb)",
                job, slot, json.dumps(result))
            return result


class PurgeLoop:
    """Background task: calls `fn` (the service's purge function) at start-up and then every `interval` seconds."""

    def __init__(self, fn: Callable[[], Awaitable[dict]], interval: float | None = None):
        self.fn = fn
        self.interval = interval_seconds() if interval is None else interval
        self._task: asyncio.Task | None = None

    async def _loop(self) -> None:
        while True:
            try:
                r = await self.fn()
                if not r.get("skipped"):
                    log.info("retention purge", extra={"dry_run": r.get("dry_run"), "counts": r.get("counts"),
                                                       "capped": r.get("capped"), "failed": r.get("failed")})
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - keep the loop alive; tried again next interval
                log.error("retention purge failed: %s", type(exc).__name__)
            await asyncio.sleep(self.interval)

    def start(self) -> None:
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):
                pass
