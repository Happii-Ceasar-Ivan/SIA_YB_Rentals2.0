"""B5-3 reporting service (FR-RPT-001/002): a read model filled ONLY from events. It never reads another
service's schema. Dashboard and CSV are for owner_admin (fleet status also for fleet_admin).

Definitions (also in the B5 handoff):
  revenue       = payments with paid_at in the period (RESERVATION + RETURN kinds) - refunds completed in the period
  bookings      = reservations created / confirmed / cancelled in the period (by the event times)
  utilisation   = rented hours / available hours per branch and class, where rented hours are the time between
                  release and return (or now) inside the period, and available hours = vehicles x elapsed hours
                  of the period. Vehicles are grouped by their CURRENT branch and class; RETIRED are left out.
                  Maintenance time is NOT subtracted (the events carry no status times).
  overdue       = rentals marked overdue and not yet returned, right now
  outstanding   = RETURN invoices still unpaid (not void), right now
"""
import json
import logging
import os
from contextlib import asynccontextmanager
from datetime import date, datetime, timezone

import httpx
from fastapi import Depends, FastAPI, Query, Request
from fastapi.responses import Response

from reporting import util
from reporting.purge import run_purge
from shared.internal_guard import InternalKeyMiddleware
from shared.internal_key import key_from_env
from shared.authz import BadIdentity, identity
from shared.audit_read import AuditQuery, read_audit
from shared.common import create_pool, problem
from shared.consume import consume_with_dlq
from shared.events import EventBus
from shared.logging import TraceLogMiddleware, outgoing_headers, setup_logging
from shared.purge import PurgeLoop

setup_logging("reporting")
log = logging.getLogger("reporting")
state: dict = {}
BINDINGS = ["booking.created", "booking.confirmed", "booking.cancelled", "booking.expired", "booking.extended",
            "billing.payment.confirmed", "billing.refund.completed", "billing.invoice.voided",
            "rental.released", "rental.overdue", "rental.returned", "fleet.vehicle.upserted"]
BRANCHES = ("QC", "MKT", "NAIA")
MAX_CSV_ROWS = 100_000


def _ts(value):
    """ISO text -> aware datetime; None stays None."""
    return None if value in (None, "") else datetime.fromisoformat(str(value).replace("Z", "+00:00"))


def _now():
    return datetime.now(timezone.utc)


# ---- event handlers: every one is an idempotent upsert (delivery is at least once, maybe out of order) ----
async def h_created(c, p):
    await c.execute(
        """INSERT INTO reporting.bookings (reservation_id, vehicle_id, pickup_branch, return_branch, start_at, end_at,
                                           status, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', $7)
           ON CONFLICT (reservation_id) DO UPDATE SET
             vehicle_id = coalesce(reporting.bookings.vehicle_id, EXCLUDED.vehicle_id),
             pickup_branch = coalesce(reporting.bookings.pickup_branch, EXCLUDED.pickup_branch),
             return_branch = coalesce(reporting.bookings.return_branch, EXCLUDED.return_branch),
             start_at = coalesce(reporting.bookings.start_at, EXCLUDED.start_at),
             end_at = coalesce(reporting.bookings.end_at, EXCLUDED.end_at),
             created_at = coalesce(reporting.bookings.created_at, EXCLUDED.created_at)""",
        _uuid(p["reservation_id"]), p.get("vehicle_id"), p.get("pickup_branch"), p.get("return_branch"),
        _ts(p.get("start")), _ts(p.get("end")), _ts(p.get("created_at")))


async def h_confirmed(c, p):
    await c.execute(
        """INSERT INTO reporting.bookings (reservation_id, vehicle_id, vehicle_class, pickup_branch, return_branch,
                                           start_at, end_at, status, confirmed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'CONFIRMED', $8)
           ON CONFLICT (reservation_id) DO UPDATE SET
             vehicle_id = coalesce(EXCLUDED.vehicle_id, reporting.bookings.vehicle_id),
             vehicle_class = coalesce(EXCLUDED.vehicle_class, reporting.bookings.vehicle_class),
             pickup_branch = coalesce(EXCLUDED.pickup_branch, reporting.bookings.pickup_branch),
             return_branch = coalesce(EXCLUDED.return_branch, reporting.bookings.return_branch),
             start_at = coalesce(EXCLUDED.start_at, reporting.bookings.start_at),
             end_at = coalesce(EXCLUDED.end_at, reporting.bookings.end_at),
             status = CASE WHEN reporting.bookings.status IN ('CANCELLED','EXPIRED') THEN reporting.bookings.status
                           ELSE 'CONFIRMED' END,
             confirmed_at = coalesce(reporting.bookings.confirmed_at, EXCLUDED.confirmed_at)""",
        _uuid(p["reservation_id"]), p.get("vehicle_id"), p.get("vehicle_class"), p.get("pickup_branch"),
        p.get("return_branch"), _ts(p.get("start")), _ts(p.get("end")), _ts(p.get("confirmed_at")) or _now())


async def h_cancelled(c, p):
    await c.execute(
        """INSERT INTO reporting.bookings (reservation_id, vehicle_id, status, cancelled_at)
           VALUES ($1, $2, 'CANCELLED', $3)
           ON CONFLICT (reservation_id) DO UPDATE SET status = 'CANCELLED',
             cancelled_at = coalesce(reporting.bookings.cancelled_at, EXCLUDED.cancelled_at)""",
        _uuid(p["reservation_id"]), p.get("vehicle_id"), _ts(p.get("cancelled_at")) or _now())


async def h_expired(c, p):
    await c.execute(
        """INSERT INTO reporting.bookings (reservation_id, vehicle_id, status, cancelled_at)
           VALUES ($1, $2, 'EXPIRED', $3)
           ON CONFLICT (reservation_id) DO UPDATE SET
             status = CASE WHEN reporting.bookings.status = 'PENDING' THEN 'EXPIRED' ELSE reporting.bookings.status END,
             cancelled_at = CASE WHEN reporting.bookings.status = 'PENDING'
                                 THEN coalesce(reporting.bookings.cancelled_at, EXCLUDED.cancelled_at)
                                 ELSE reporting.bookings.cancelled_at END""",
        _uuid(p["reservation_id"]), p.get("vehicle_id"), _now())


async def h_extended(c, p):
    await c.execute(
        """INSERT INTO reporting.bookings (reservation_id, vehicle_id, status, end_at) VALUES ($1, $2, 'PENDING', $3)
           ON CONFLICT (reservation_id) DO UPDATE SET end_at = greatest(reporting.bookings.end_at, EXCLUDED.end_at)""",
        _uuid(p["reservation_id"]), p.get("vehicle_id"), _ts(p["new_end"]))


async def h_payment(c, p):
    await c.execute(
        """INSERT INTO reporting.payments (gateway_ref, invoice_id, reservation_id, kind, amount, paid_at)
           VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (gateway_ref) DO NOTHING""",
        str(p["gatewayRef"]), _uuid(p["invoice_id"]), _uuid(p["reservation_id"]), p.get("kind") or "RESERVATION",
        _dec(p["amount"]), _ts(p.get("paid_at")) or _now())
    if (p.get("kind") or "RESERVATION") == "RETURN":
        await c.execute("UPDATE reporting.return_invoices SET status = 'PAID' WHERE invoice_id = $1 AND status = 'OPEN'",
                        _uuid(p["invoice_id"]))


async def h_refund(c, p):
    await c.execute(
        """INSERT INTO reporting.refunds (refund_id, invoice_id, reservation_id, amount, reason, refunded_at,
                                          payment_gateway_ref)
           VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (refund_id) DO NOTHING""",
        _uuid(p["refund_id"]), _uuid(p["invoice_id"]), _uuid(p["reservation_id"]), _dec(p["amount"]),
        p.get("reason"), _ts(p.get("refunded_at")) or _now(), p.get("payment_gateway_ref"))


async def h_voided(c, p):
    inv = _uuid(p["invoice_id"])
    await c.execute("INSERT INTO reporting.voided_invoices (invoice_id) VALUES ($1) ON CONFLICT DO NOTHING", inv)
    await c.execute("UPDATE reporting.return_invoices SET status = 'VOID' WHERE invoice_id = $1 AND status = 'OPEN'", inv)


async def h_released(c, p):
    await c.execute(
        """INSERT INTO reporting.rentals (rental_id, reservation_id, vehicle_id, pickup_branch, released_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (rental_id) DO UPDATE SET released_at = coalesce(reporting.rentals.released_at, EXCLUDED.released_at),
             pickup_branch = coalesce(reporting.rentals.pickup_branch, EXCLUDED.pickup_branch)""",
        _uuid(p["rental_id"]), _uuid(p["reservation_id"]), p["vehicle_id"], p.get("branch"), _ts(p["released_at"]))


async def h_overdue(c, p):
    await c.execute(
        """INSERT INTO reporting.rentals (rental_id, reservation_id, vehicle_id, pickup_branch, overdue_at)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (rental_id) DO UPDATE SET overdue_at = coalesce(reporting.rentals.overdue_at, EXCLUDED.overdue_at)""",
        _uuid(p["rental_id"]), _uuid(p["reservation_id"]), p["vehicle_id"], p.get("pickup_branch"),
        _ts(p.get("detected_at")) or _now())


async def h_returned(c, p):
    await c.execute(
        """INSERT INTO reporting.rentals (rental_id, reservation_id, vehicle_id, returned_at, return_branch, hours_late,
                                          damage_severity)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (rental_id) DO UPDATE SET returned_at = EXCLUDED.returned_at, return_branch = EXCLUDED.return_branch,
             hours_late = EXCLUDED.hours_late, damage_severity = EXCLUDED.damage_severity""",
        _uuid(p["rental_id"]), _uuid(p["reservation_id"]), p["vehicle_id"], _ts(p["returned_at"]), p.get("return_branch"),
        p.get("hours_late"), p.get("damage_severity"))
    if p.get("return_invoice_id"):
        inv = _uuid(p["return_invoice_id"])
        st = str(p.get("return_invoice_status") or "").upper()
        await c.execute(
            """INSERT INTO reporting.return_invoices (invoice_id, reservation_id, amount, status, issued_at)
               VALUES ($1, $2, $3, CASE WHEN $5 = 'VOID' OR EXISTS (SELECT 1 FROM reporting.voided_invoices WHERE invoice_id = $1) THEN 'VOID'
                                        WHEN $5 = 'PAID' OR EXISTS (SELECT 1 FROM reporting.payments WHERE invoice_id = $1 AND kind = 'RETURN')
                                        THEN 'PAID' ELSE 'OPEN' END, $4)
               ON CONFLICT (invoice_id) DO NOTHING""",
            inv, _uuid(p["reservation_id"]), _dec(p.get("return_invoice_amount") or 0), _ts(p["returned_at"]), st)


async def h_vehicle(c, p):
    await c.execute(
        """INSERT INTO reporting.vehicles (vehicle_id, plate, vehicle_class, branch, status, version)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (vehicle_id) DO UPDATE SET plate = EXCLUDED.plate, vehicle_class = EXCLUDED.vehicle_class,
             branch = EXCLUDED.branch, status = EXCLUDED.status, version = EXCLUDED.version, updated_at = now()
           WHERE reporting.vehicles.version < EXCLUDED.version""",
        int(p["id"]), p["plate"], p["vehicle_class"], p["branch"], p["status"], int(p["version"]))


HANDLERS = {"booking.created": h_created, "booking.confirmed": h_confirmed, "booking.cancelled": h_cancelled,
            "booking.expired": h_expired, "booking.extended": h_extended,
            "billing.payment.confirmed": h_payment, "billing.refund.completed": h_refund,
            "billing.invoice.voided": h_voided, "rental.released": h_released, "rental.overdue": h_overdue,
            "rental.returned": h_returned, "fleet.vehicle.upserted": h_vehicle}


def _uuid(v):
    import uuid
    return uuid.UUID(str(v))


def _dec(v):
    from decimal import Decimal
    return Decimal(str(v))


async def on_event(payload: dict, routing_key: str) -> None:
    handler = HANDLERS.get(routing_key)
    if handler is None:
        return
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            await handler(conn, payload)


# ---- lifecycle ----
@asynccontextmanager
async def lifespan(app: FastAPI):
    state["pool"] = await create_pool()
    bus = EventBus()
    await bus.connect()
    await bus.channel.set_qos(prefetch_count=20)
    state["bus"] = bus
    await consume_with_dlq(bus, "reporting.q", BINDINGS, on_event)
    # A fresh read model has no vehicles (events sent before this queue existed are gone): ask fleet to resend once.
    try:
        if not await state["pool"].fetchval("SELECT 1 FROM reporting.vehicles LIMIT 1"):
            async with httpx.AsyncClient(base_url=os.environ["FLEET_URL"], timeout=10.0) as c:
                await c.post("/internal/v1/vehicles/resync", headers=outgoing_headers())
    except Exception:
        log.warning("fleet resync at start failed; the fleet figures fill as vehicles change")
    state["purge"] = PurgeLoop(lambda: run_purge(state["pool"]))      # B7X-3: dry-run unless RETENTION_PURGE_DRY_RUN=false
    state["purge"].start()
    try:
        yield
    finally:
        await state["purge"].stop()
        await bus.close()
        await state["pool"].close()


app = FastAPI(title="YB Reporting", lifespan=lifespan)
# B6-1b (D-44): X-Internal-Key on every request except /health; added first so the
# access log (outer) records refusals. key_from_env() runs now: no secret, no start.
app.add_middleware(InternalKeyMiddleware, key=key_from_env())
app.add_middleware(TraceLogMiddleware)


@app.exception_handler(BadIdentity)
async def bad_identity(request: Request, exc: BadIdentity):
    return problem(401, "Unauthorised")


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/internal/v1/audit")
async def internal_audit(request: Request, q: AuditQuery = Depends()):
    """B6-5: this service's audit rows for the audit viewer. Service-internal only: any identity -> 403."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    return await read_audit(state["pool"], "reporting", q)


def _allowed(request: Request, *roles):
    """(identity, None) when the caller has one of `roles`; a service call without identity is refused too."""
    ident = identity(request)
    if ident.role not in roles:
        return None, problem(403, "Forbidden")
    return ident, None


def _window(d_from: date, d_to: date):
    try:
        return util.period(d_from, d_to), None
    except ValueError as exc:
        return None, problem(422, "Invalid period", str(exc))


UTIL_SQL = """
WITH win AS (SELECT $1::timestamptz AS ws, $2::timestamptz AS we_full, least($2::timestamptz, now()) AS we),
v AS (SELECT branch, vehicle_class, count(*) AS n FROM reporting.vehicles
      WHERE status <> 'RETIRED' AND ($3::text IS NULL OR branch = $3) GROUP BY 1, 2),
r AS (SELECT v.branch, v.vehicle_class,
             sum(greatest(0, extract(epoch FROM (least(coalesce(r.returned_at, win.we), win.we)
                                                  - greatest(r.released_at, win.ws)))) / 3600.0) AS rented
      FROM reporting.rentals r JOIN reporting.vehicles v ON v.vehicle_id = r.vehicle_id CROSS JOIN win
      WHERE r.released_at IS NOT NULL AND ($3::text IS NULL OR v.branch = $3) AND v.status <> 'RETIRED'
      GROUP BY 1, 2)
SELECT v.branch, v.vehicle_class, v.n AS vehicles, coalesce(r.rented, 0)::float8 AS rented_hours,
       (v.n * greatest(0, extract(epoch FROM (win.we - win.ws)) / 3600.0))::float8 AS available_hours
FROM v CROSS JOIN win LEFT JOIN r ON r.branch = v.branch AND r.vehicle_class = v.vehicle_class
ORDER BY v.branch, v.vehicle_class"""


@app.get("/v1/reports/dashboard")
async def dashboard(request: Request, date_from: date = Query(alias="from"), date_to: date = Query(alias="to"),
                    branch: str | None = Query(None, pattern="^(QC|MKT|NAIA)$")):
    ident, denied = _allowed(request, "owner_admin")
    if denied is not None:
        return denied
    win, bad = _window(date_from, date_to)
    if bad is not None:
        return bad
    ws, we = win
    pool = state["pool"]
    async with pool.acquire() as conn:
        async with conn.transaction(isolation="repeatable_read", readonly=True):
            created = "coalesce(created_at, confirmed_at, cancelled_at)"
            b = await conn.fetchrow(
                f"""SELECT count(*) FILTER (WHERE {created} >= $1 AND {created} < $2) AS created,
                           count(*) FILTER (WHERE confirmed_at >= $1 AND confirmed_at < $2) AS confirmed,
                           count(*) FILTER (WHERE status = 'CANCELLED' AND cancelled_at >= $1 AND cancelled_at < $2) AS cancelled,
                           count(*) FILTER (WHERE status = 'EXPIRED' AND cancelled_at >= $1 AND cancelled_at < $2) AS expired
                    FROM reporting.bookings WHERE ($3::text IS NULL OR pickup_branch = $3)""", ws, we, branch)
            pays = await conn.fetch(
                """SELECT p.kind, coalesce(sum(p.amount), 0) AS amount, count(*) AS n FROM reporting.payments p
                   WHERE p.paid_at >= $1 AND p.paid_at < $2 AND ($3::text IS NULL OR EXISTS
                         (SELECT 1 FROM reporting.bookings b WHERE b.reservation_id = p.reservation_id AND b.pickup_branch = $3))
                   GROUP BY p.kind""", ws, we, branch)
            refunded = await conn.fetchval(
                """SELECT coalesce(sum(f.amount), 0) FROM reporting.refunds f
                   WHERE f.refunded_at >= $1 AND f.refunded_at < $2 AND EXISTS (SELECT 1 FROM reporting.payments pp WHERE pp.gateway_ref = f.payment_gateway_ref) AND ($3::text IS NULL OR EXISTS
                         (SELECT 1 FROM reporting.bookings b WHERE b.reservation_id = f.reservation_id AND b.pickup_branch = $3))""",
                ws, we, branch)
            util_rows = await conn.fetch(UTIL_SQL, ws, we, branch)
            overdue = await conn.fetchval(
                """SELECT count(*) FROM reporting.rentals WHERE overdue_at IS NOT NULL AND returned_at IS NULL
                   AND ($1::text IS NULL OR pickup_branch = $1)""", branch)
            fleet = await conn.fetch(
                """SELECT branch, status, count(*) AS n FROM reporting.vehicles WHERE ($1::text IS NULL OR branch = $1)
                   GROUP BY 1, 2 ORDER BY 1, 2""", branch)
            out = await conn.fetchrow(
                """SELECT count(*) AS n, coalesce(sum(i.amount), 0) AS amount FROM reporting.return_invoices i
                   WHERE i.status = 'OPEN' AND ($1::text IS NULL OR EXISTS
                         (SELECT 1 FROM reporting.bookings b WHERE b.reservation_id = i.reservation_id AND b.pickup_branch = $1))""",
                branch)
    by_kind = {r["kind"]: r for r in pays}
    paid = sum((r["amount"] for r in pays), start=0)
    utilisation = []
    for r in util_rows:
        pct = util.utilisation_pct(r["rented_hours"], r["available_hours"])
        utilisation.append({"branch": r["branch"], "vehicle_class": r["vehicle_class"], "vehicles": r["vehicles"],
                            "rented_hours": round(r["rented_hours"], 2), "available_hours": round(r["available_hours"], 2),
                            "utilisation_pct": pct, "band": util.band(pct)})
    return {"period": {"from": date_from.isoformat(), "to": date_to.isoformat(), "timezone": "Asia/Manila"},
            "branch": branch,
            "bookings": {"created": b["created"], "confirmed": b["confirmed"], "cancelled": b["cancelled"],
                         "expired": b["expired"]},
            "revenue": {"paid": util.money(paid), "refunded": util.money(refunded), "net": util.money(paid - refunded),
                        "reservation": util.money(by_kind["RESERVATION"]["amount"]) if "RESERVATION" in by_kind else 0.0,
                        "return": util.money(by_kind["RETURN"]["amount"]) if "RETURN" in by_kind else 0.0,
                        "currency": "PHP"},
            "utilisation": utilisation,
            "overdue": {"count": overdue},
            "fleet_status": [{"branch": r["branch"], "status": r["status"], "count": r["n"]} for r in fleet],
            "outstanding_return_charges": {"count": out["n"], "amount": util.money(out["amount"])},
            "target_band_pct": [util.BAND_LOW, util.BAND_HIGH]}


@app.get("/v1/reports/fleet-status")
async def fleet_status(request: Request):
    ident, denied = _allowed(request, "owner_admin", "fleet_admin")
    if denied is not None:
        return denied
    rows = await state["pool"].fetch(
        "SELECT branch, vehicle_class, status, count(*) AS n FROM reporting.vehicles GROUP BY 1, 2, 3 ORDER BY 1, 2, 3")
    return {"items": [{"branch": r["branch"], "vehicle_class": r["vehicle_class"], "status": r["status"],
                       "count": r["n"]} for r in rows]}


@app.get("/v1/reports/export.csv")
async def export_csv(request: Request, type: str = Query(pattern="^(bookings|payments)$"),
                     date_from: date = Query(alias="from"), date_to: date = Query(alias="to")):
    """FR-RPT-002. Ids, dates, amounts, statuses, branches and class only: no customer id, name, contact or licence."""
    ident, denied = _allowed(request, "owner_admin")
    if denied is not None:
        return denied
    win, bad = _window(date_from, date_to)
    if bad is not None:
        return bad
    ws, we = win
    pool = state["pool"]
    if type == "bookings":
        header = ["reservation_id", "status", "vehicle_class", "pickup_branch", "return_branch", "start_at", "end_at",
                  "created_at", "confirmed_at", "cancelled_at"]
        rows = await pool.fetch(
            """SELECT reservation_id::text, status, vehicle_class, pickup_branch, return_branch, start_at, end_at,
                      created_at, confirmed_at, cancelled_at FROM reporting.bookings
               WHERE coalesce(created_at, confirmed_at, cancelled_at) >= $1 AND coalesce(created_at, confirmed_at, cancelled_at) < $2
               ORDER BY coalesce(created_at, confirmed_at, cancelled_at), reservation_id LIMIT $3""", ws, we, MAX_CSV_ROWS + 1)
    else:
        header = ["record_type", "reference", "invoice_id", "reservation_id", "kind", "amount", "occurred_at"]
        rows = await pool.fetch(
            """SELECT 'PAYMENT' AS record_type, gateway_ref AS reference, invoice_id::text, reservation_id::text, kind,
                      amount, paid_at AS occurred_at FROM reporting.payments WHERE paid_at >= $1 AND paid_at < $2
               UNION ALL
               SELECT 'REFUND', refund_id::text, invoice_id::text, reservation_id::text, 'REFUND', -amount, refunded_at
               FROM reporting.refunds f WHERE refunded_at >= $1 AND refunded_at < $2 AND EXISTS (SELECT 1 FROM reporting.payments pp WHERE pp.gateway_ref = f.payment_gateway_ref)
               ORDER BY occurred_at, reference LIMIT $3""", ws, we, MAX_CSV_ROWS + 1)
    if len(rows) > MAX_CSV_ROWS:
        return problem(422, "Too many rows", "Choose a shorter date range")
    async with pool.acquire() as conn:
        await conn.execute(
            "INSERT INTO reporting.audit_log(actor, action, entity, entity_id, details) VALUES ($1, 'report.export', 'csv', $2, $3::jsonb)",
            ident.user_id, type, json.dumps({"from": date_from.isoformat(), "to": date_to.isoformat(), "rows": len(rows)}))
    text = util.csv_text(header, [list(r.values()) for r in rows])
    return Response(text, media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="yb-{type}-{date_from}_{date_to}.csv"'})
