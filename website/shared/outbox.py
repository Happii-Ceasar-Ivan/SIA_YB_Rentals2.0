"""Transactional outbox + relay (D-07, NFR-REL-001).

A service writes its event with `enqueue()` inside the SAME database transaction as the
change, so a crash after commit can no longer lose the event. `OutboxRelay` runs in the
background of that service, reads only that service's own `<schema>.outbox`, publishes
unpublished rows in `seq` order with publisher confirms and then sets `published_at`.
Order is best effort: `seq` is taken at insert, not at commit, so a slow transaction can
commit after a later one was already published. Consumers must not rely on order (booking's
vehicle copy uses `version`, billing and booking consumers are idempotent by state).

Delivery is at-least-once: a crash between "broker confirmed" and "row marked" publishes
the row again. Every message keeps its stable `message_id`, and consumers deduplicate on
it (or are idempotent by state). Only one relay per schema publishes at a time (advisory
lock), so several uvicorn workers never publish the same rows at the same time.

B6-7b cleanup: the relay loop also deletes rows that were PUBLISHED more than
OUTBOX_RETENTION_DAYS ago (default 7; age measured on published_at), at most CLEANUP_BATCH rows
per pass, at start-up and then once every OUTBOX_CLEANUP_INTERVAL_SECONDS (default 3600; the
test stack shortens only the interval, never the retention). An unpublished row is never
deleted: the WHERE clause skips it and the database role's RESTRICTIVE delete policy refuses it
(migrations `NNN_b6_outbox_cleanup.sql`).
"""
import asyncio
import json
import logging
import os
import time

from shared.logging import current_traceparent, get_request_id

log = logging.getLogger("outbox")
CLEANUP_BATCH = 1000


def retention_seconds() -> float:
    return float(os.environ.get("OUTBOX_RETENTION_DAYS", "7")) * 86400


def cleanup_interval_seconds() -> float:
    return float(os.environ.get("OUTBOX_CLEANUP_INTERVAL_SECONDS", "3600"))


def cleanup_sql(schema: str) -> str:
    """$1 = retention in seconds, $2 = batch size. Only published rows older than the retention."""
    if schema not in LOCK_IDS:
        raise ValueError(f"unknown outbox schema {schema!r}")
    return (f"""DELETE FROM {schema}.outbox WHERE id IN (
                  SELECT id FROM {schema}.outbox
                  WHERE published_at IS NOT NULL AND published_at < now() - make_interval(secs => $1)
                  LIMIT $2)""")

# Schema names are constants (never user input); each has its own relay lock id.
LOCK_IDS = {"booking": 803_001, "billing": 803_002, "fleet": 803_003, "rental": 803_004,
            "customer": 803_005}


async def enqueue(conn, schema: str, routing_key: str, payload: dict, message_id: str) -> None:
    """Add an event to `schema`.outbox in the caller's open transaction.
    The same message_id twice keeps one row (the event is the same event)."""
    if schema not in LOCK_IDS:
        raise ValueError(f"unknown outbox schema {schema!r}")
    headers = {}
    tp, rid = current_traceparent(), get_request_id()
    if tp:
        headers["traceparent"] = tp
    if rid:
        headers["x-request-id"] = rid
    await conn.execute(
        f"""INSERT INTO {schema}.outbox (routing_key, payload, headers, message_id)
            VALUES ($1, $2::jsonb, $3::jsonb, $4) ON CONFLICT (message_id) DO NOTHING""",
        routing_key, json.dumps(payload, default=str), json.dumps(headers), message_id)


class OutboxRelay:
    def __init__(self, pool, bus, schema: str, interval: float = 1.0, batch: int = 100,
                 publish_timeout: float = 5.0):
        if schema not in LOCK_IDS:
            raise ValueError(f"unknown outbox schema {schema!r}")
        self.pool, self.bus, self.schema = pool, bus, schema
        self.interval, self.batch, self.publish_timeout = interval, batch, publish_timeout
        self._wake = asyncio.Event()
        self._task: asyncio.Task | None = None

    def kick(self) -> None:
        """Call after a commit that enqueued events: publish now instead of at the next tick."""
        self._wake.set()

    async def run_once(self) -> int:
        """Publish one batch. Returns how many rows were published."""
        s = self.schema
        published = 0
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                if not await conn.fetchval("SELECT pg_try_advisory_xact_lock($1)", LOCK_IDS[s]):
                    return 0          # another worker of this service is publishing
                rows = await conn.fetch(
                    f"""SELECT id, routing_key, payload, headers, message_id FROM {s}.outbox
                        WHERE published_at IS NULL ORDER BY seq LIMIT $1""", self.batch)
                for r in rows:
                    try:
                        await asyncio.wait_for(
                            self.bus.publish(r["routing_key"], json.loads(r["payload"]),
                                             message_id=r["message_id"], headers=json.loads(r["headers"])),
                            self.publish_timeout)
                    except Exception as exc:   # broker down/slow: keep the row, keep the order
                        await conn.execute(
                            f"UPDATE {s}.outbox SET attempts = attempts + 1, last_error = $2 WHERE id = $1",
                            r["id"], f"{type(exc).__name__}: {exc}"[:500])
                        log.warning("outbox publish failed", extra={"schema": s, "message_id": r["message_id"]})
                        break
                    await conn.execute(f"UPDATE {s}.outbox SET published_at = now() WHERE id = $1", r["id"])
                    published += 1
        return published

    async def cleanup_once(self) -> int:
        """Delete one batch of published rows older than the retention. Returns how many."""
        status = await self.pool.execute(cleanup_sql(self.schema), retention_seconds(), CLEANUP_BATCH)
        return int(status.split()[-1])

    async def _loop(self) -> None:
        next_cleanup = 0.0                 # first pass right after start-up
        while True:
            if time.monotonic() >= next_cleanup:
                next_cleanup = time.monotonic() + cleanup_interval_seconds()
                try:
                    n = await self.cleanup_once()
                    if n:
                        log.info("outbox cleanup", extra={"schema": self.schema, "deleted": n})
                except Exception:          # never stops publishing; tried again next interval
                    log.exception("outbox cleanup failed", extra={"schema": self.schema})
            self._wake.clear()
            try:
                n = await self.run_once()
            except Exception:          # DB hiccup: keep the loop alive, retry next tick
                log.exception("outbox relay pass failed", extra={"schema": self.schema})
                n = 0
            if n >= self.batch:
                continue               # more waiting: go again without sleeping
            try:
                await asyncio.wait_for(self._wake.wait(), self.interval)
            except asyncio.TimeoutError:
                pass

    def start(self) -> None:
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):
                pass
