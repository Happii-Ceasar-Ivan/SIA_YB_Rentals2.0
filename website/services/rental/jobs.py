"""Hourly jobs: overdue detection, the PMS sweep, the pickup reminder and the unpaid-return reminder
(FR-RENT-003, FR-MAINT-001, FR-NOTIF-001, D-43, NFR-REL-002).

Exactly-once per hour: `rental.job_runs` has PRIMARY KEY (job, run_hour). `catch_up(now)` works out
every hour boundary from the last recorded run up to `now` and runs each missing hour once,
oldest first. After downtime it therefore catches up all missed hours, and two scheduler
processes (or a restart in the middle) cannot run an hour twice:
  * overdue: the check, the work and the job_runs row are ONE transaction behind an advisory lock
    per (job, hour). The second process waits, then sees the row and skips. A crash rolls back both, so the hour is retried.
  * pms: calls fleet's idempotent sweep first, then records the hour. A crash in between repeats the
    call (harmless) and never skips the hour.
  * reminder / return_reminder: same shape as overdue (one transaction per hour behind the lock); each
    rental also carries its own "done" stamp, so a rental is handled once whatever hour picks it up.
`now` is a parameter so tests can simulate time without sleeping. Only rows at or before `now` count
as "already done", so a simulated future hour never hides real hours.
"""
import json
import logging
from datetime import datetime, timedelta, timezone

from shared.logging import outgoing_headers
from shared.outbox import enqueue

log = logging.getLogger("jobs")
MAX_CATCH_UP_HOURS = 24 * 7      # a longer outage still runs one week of hours, newest last
# return_reminder last: it calls billing, and a failure there ends the tick after the other jobs ran.
JOBS = ("overdue", "pms", "reminder", "return_reminder")
RETURN_REMINDER_BATCH = 500      # per hour; the rest waits for the next hour (selection is not tied to one hour)


def floor_hour(t: datetime) -> datetime:
    return t.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)


async def mark_overdue(conn, cutoff: datetime) -> list[dict]:
    """RELEASED rentals whose end time is at or before `cutoff` become OVERDUE; one event each
    (message ids are per rental, so a replay of the same hour publishes nothing new)."""
    rows = await conn.fetch(
        """UPDATE rental.rentals SET status = 'OVERDUE', overdue_at = $1
           WHERE status = 'RELEASED' AND end_at <= $1
           RETURNING id, reservation_id, vehicle_id, customer_id, plate, vehicle_class, end_at,
                     pickup_branch, planned_return_branch, invoice_id, released_at""", cutoff)
    out = []
    for r in rows:
        # Fleet orders rental events by time: a rental released after the hour boundary (but already past
        # its end) must not get an overdue stamp older than its release.
        detected = max(cutoff, r["released_at"])
        payload = {"rental_id": str(r["id"]), "reservation_id": str(r["reservation_id"]),
                   "vehicle_id": r["vehicle_id"], "customer_id": r["customer_id"],
                   "plate": r["plate"], "vehicle_class": r["vehicle_class"],
                   "pickup_branch": r["pickup_branch"], "return_branch": r["planned_return_branch"],
                   "end_at": r["end_at"].isoformat(), "detected_at": detected.isoformat()}
        await enqueue(conn, "rental", "billing.overdue.detected", payload,
                      message_id=f"billing.overdue.detected:{r['id']}")
        await enqueue(conn, "rental", "rental.overdue", payload, message_id=f"rental.overdue:{r['id']}")
        await conn.execute(
            """INSERT INTO rental.audit_log (actor, action, entity, entity_id, details)
               VALUES ('system', 'rental.overdue', 'rental', $1, $2::jsonb)""",
            str(r["id"]), json.dumps({"detected_at": cutoff.isoformat(), "end_at": r["end_at"].isoformat()}))
        out.append(payload)
    return out


async def run_overdue_hour(pool, hour: datetime) -> bool:
    """True if this call ran the hour, False if it was already done. One transaction: an advisory
    lock on (job, hour) serialises two schedulers, then the check, the work and the job_runs row
    commit together (the PRIMARY KEY is the backstop)."""
    async with pool.acquire() as conn:
        async with conn.transaction():
            await conn.execute("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
                               f"rental.job:overdue:{hour.isoformat()}")
            if await conn.fetchval("SELECT 1 FROM rental.job_runs WHERE job = 'overdue' AND run_hour = $1", hour):
                return False
            marked = await mark_overdue(conn, hour)
            await conn.execute("INSERT INTO rental.job_runs (job, run_hour, result) VALUES ('overdue', $1, $2::jsonb)",
                               hour, json.dumps({"marked": len(marked)}))
            return True


async def run_pms_hour(pool, hour: datetime, fleet_sweep) -> bool:
    async with pool.acquire() as conn:
        if await conn.fetchval("SELECT 1 FROM rental.job_runs WHERE job = 'pms' AND run_hour = $1", hour):
            return False
    result = await fleet_sweep()           # raises on failure: the hour stays missing and is retried
    async with pool.acquire() as conn:
        fresh = await conn.fetchval(
            """INSERT INTO rental.job_runs (job, run_hour, result) VALUES ('pms', $1, $2::jsonb)
               ON CONFLICT (job, run_hour) DO NOTHING RETURNING 1""", hour, json.dumps(result))
    return bool(fresh)


async def mark_reminders(conn, hour: datetime) -> int:
    """B5 (FR-NOTIF-001): READY rentals that start within the next 24 h get one reminder event. The
    reminder_sent_at stamp and the outbox row commit together, so a rental is reminded once."""
    rows = await conn.fetch(
        """UPDATE rental.rentals SET reminder_sent_at = $1
           WHERE status = 'READY' AND reminder_sent_at IS NULL AND start_at > $1 AND start_at <= $1 + interval '24 hours'
             AND start_at > now()
           RETURNING id, reservation_id, vehicle_id, customer_id, plate, vehicle_class, pickup_branch, start_at""", hour)
    for r in rows:
        await enqueue(conn, "rental", "rental.pickup.reminder",
                      {"rental_id": str(r["id"]), "reservation_id": str(r["reservation_id"]),
                       "vehicle_id": r["vehicle_id"], "customer_id": r["customer_id"], "plate": r["plate"],
                       "vehicle_class": r["vehicle_class"], "pickup_branch": r["pickup_branch"],
                       "start_at": r["start_at"].isoformat()},
                      message_id=f"rental.pickup.reminder:{r['id']}")
    return len(rows)


async def run_reminder_hour(pool, hour: datetime) -> bool:
    """Same shape as run_overdue_hour: advisory lock per (job, hour), work and job_runs row in one transaction."""
    async with pool.acquire() as conn:
        async with conn.transaction():
            await conn.execute("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
                               f"rental.job:reminder:{hour.isoformat()}")
            if await conn.fetchval("SELECT 1 FROM rental.job_runs WHERE job = 'reminder' AND run_hour = $1", hour):
                return False
            n = await mark_reminders(conn, hour)
            await conn.execute("INSERT INTO rental.job_runs (job, run_hour, result) VALUES ('reminder', $1, $2::jsonb)",
                               hour, json.dumps({"reminded": n}))
            return True


async def billing_invoice_status(client, invoice_id: str):
    """GET billing /internal/v1/invoices/{id}/status -> {status, kind, amount}; None on 404; raises otherwise."""
    r = await client.get(f"/internal/v1/invoices/{invoice_id}/status", headers=outgoing_headers())
    if r.status_code == 404:
        return None
    r.raise_for_status()
    return r.json()


RETURN_REMINDER_STOP_AFTER = 5   # consecutive billing failures: billing is down, stop this hour (retried next hour)


async def _return_reminder_one(pool, hour: datetime, r, inv) -> str:
    """One rental in its own short transaction: claim (FOR UPDATE SKIP LOCKED + still unstamped), stamp, and the
    outbox row all commit together, so a second scheduler or a later hour never sends twice. Returns
    "reminded" | "skipped" | "taken" (already handled by someone else)."""
    async with pool.acquire() as conn:
        async with conn.transaction():
            mine = await conn.fetchval(
                """SELECT id FROM rental.rentals WHERE id = $1 AND return_reminder_sent_at IS NULL
                   FOR UPDATE SKIP LOCKED""", r["id"])
            if mine is None:
                return "taken"
            await conn.execute("UPDATE rental.rentals SET return_reminder_sent_at = $2 WHERE id = $1", r["id"], hour)
            if inv is None or inv.get("kind") != "RETURN" or inv.get("status") != "PENDING" or not inv.get("amount"):
                if inv is None:
                    log.error("return invoice not found in billing; reminder skipped",
                              extra={"rental_id": str(r["id"]), "invoice_id": str(r["return_invoice_id"])})
                return "skipped"
            await enqueue(conn, "rental", "rental.return.reminder",
                          {"rental_id": str(r["id"]), "reservation_id": str(r["reservation_id"]),
                           "customer_id": r["customer_id"], "return_invoice_id": str(r["return_invoice_id"]),
                           "amount": inv["amount"], "returned_at": r["returned_at"].isoformat()},
                          message_id=f"return-reminder:{r['return_invoice_id']}")
            return "reminded"


async def mark_return_reminders(pool, hour: datetime, invoice_status) -> dict:
    """B6-7b (D-43): returns whose RETURN invoice was issued at least 24 h before `hour` and not handled yet.
    B6 review M4: billing is called OUTSIDE any transaction (no row locks held during HTTP calls) and each rental
    is stamped/enqueued in its own short transaction (`_return_reminder_one`). Billing decides (source of truth):
    PENDING with amount > 0 -> publish `rental.return.reminder` with billing's CURRENT amount (a partial waiver
    lowers it). PAID / VOID / REFUNDED / not RETURN / not found (404) -> stamped as handled, nothing published.
    Any other billing failure for ONE invoice leaves it unstamped (retried next hour) and the others carry on;
    RETURN_REMINDER_STOP_AFTER failures in a row end the hour early (billing down). Batch bounded."""
    rows = await pool.fetch(
        """SELECT id, reservation_id, customer_id, return_invoice_id, returned_at FROM rental.rentals
           WHERE return_invoice_id IS NOT NULL AND return_reminder_sent_at IS NULL
             AND returned_at <= $1::timestamptz - interval '24 hours'
           ORDER BY returned_at LIMIT $2""", hour, RETURN_REMINDER_BATCH)
    sent = skipped = failed = streak = 0
    for r in rows:
        try:
            try:
                inv = await invoice_status(str(r["return_invoice_id"]))      # None = billing has no such invoice
            except Exception:  # noqa: BLE001 - once more: a 500 makes billing close the pooled keep-alive connection
                inv = await invoice_status(str(r["return_invoice_id"]))
        except Exception as exc:  # noqa: BLE001 - one bad invoice must not stop the others
            failed += 1
            streak += 1
            log.error("billing invoice status failed; reminder retried next hour",
                      extra={"rental_id": str(r["id"]), "invoice_id": str(r["return_invoice_id"]),
                             "error": type(exc).__name__})
            if streak >= RETURN_REMINDER_STOP_AFTER:
                break
            continue
        streak = 0
        outcome = await _return_reminder_one(pool, hour, r, inv)
        if outcome == "reminded":
            sent += 1
        elif outcome == "skipped":
            skipped += 1
    return {"reminded": sent, "skipped": skipped, "failed": failed}


async def run_return_reminder_hour(pool, hour: datetime, invoice_status) -> bool:
    """advisory lock per (job, hour) (session level, on one held connection: the second scheduler waits, then
    sees the job_runs row and skips), the work in short transactions, then the job_runs row. A crash before the
    row leaves the hour missing; the per-rental stamp keeps a rerun exactly-once."""
    async with pool.acquire() as lock_conn:
        lock = f"rental.job:return_reminder:{hour.isoformat()}"
        await lock_conn.execute("SELECT pg_advisory_lock(hashtextextended($1, 0))", lock)
        try:
            if await pool.fetchval("SELECT 1 FROM rental.job_runs WHERE job = 'return_reminder' AND run_hour = $1",
                                   hour):
                return False
            result = await mark_return_reminders(pool, hour, invoice_status)
            await pool.execute(
                "INSERT INTO rental.job_runs (job, run_hour, result) VALUES ('return_reminder', $1, $2::jsonb) "
                "ON CONFLICT (job, run_hour) DO NOTHING", hour, json.dumps(result))
            return True
        finally:
            await lock_conn.execute("SELECT pg_advisory_unlock(hashtextextended($1, 0))", lock)


async def missing_hours(pool, job: str, now: datetime) -> list[datetime]:
    now_h = floor_hour(now)
    last = await pool.fetchval("SELECT max(run_hour) FROM rental.job_runs WHERE job = $1 AND run_hour <= $2",
                               job, now_h)
    if last is None:
        return [now_h]
    hours, h = [], last + timedelta(hours=1)
    while h <= now_h:
        hours.append(h)
        h += timedelta(hours=1)
    return hours[-MAX_CATCH_UP_HOURS:]


async def catch_up(pool, now: datetime, fleet_sweep, jobs=JOBS, invoice_status=None) -> dict:
    """Run every missing hour of each job, oldest first. Returns how many hours each job ran.
    `invoice_status(invoice_id) -> {status, kind, amount} | None` (billing) is needed for return_reminder."""
    done = {}
    for job in jobs:
        ran = 0
        for hour in await missing_hours(pool, job, now):
            if job == "overdue":
                ok = await run_overdue_hour(pool, hour)
            elif job == "reminder":
                ok = await run_reminder_hour(pool, hour)
            elif job == "return_reminder":
                ok = await run_return_reminder_hour(pool, hour, invoice_status)
            else:
                ok = await run_pms_hour(pool, hour, fleet_sweep)
            ran += 1 if ok else 0
        done[job] = ran
    return done
