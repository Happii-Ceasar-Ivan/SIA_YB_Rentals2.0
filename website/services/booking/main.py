"""Booking service (port 8001).

No-double-booking guard (BR1), two layers:
  1. Redis lock  SET lock:vehicle:{id} <token> NX PX 5000  -- serialises contenders
     for one vehicle so most of them get a fast, clean 409 from the overlap check.
  2. PostgreSQL EXCLUDE constraint `no_double_booking` (db/init.sql) -- the real
     guarantee. Even if the lock expires or Redis is down, an overlapping insert
     fails with exclusion_violation and is turned into 409.
Idempotency-Key: the first response for a key is stored and replayed verbatim.

B2: prices come from the fleet service rate card (D-25) through rules.pricing; the
browser never sends a price. Unpaid holds expire after BOOKING_HOLD_MINUTES (D-28) and
become CANCELLED/HOLD_EXPIRED, so the no_double_booking filter is unchanged.
booking.vehicles is a read copy of fleet.vehicles (D-26), same ids, updated from
fleet.vehicle.upserted (only newer versions apply); MAINTENANCE/OVERDUE/RETIRED are never
offered (BR7).
B3 (D-07): every event is written to booking.outbox in the same transaction as the change
and published by the relay (shared/outbox.py); billing re-prices each invoice (D-31).
"""
import asyncio
import hashlib
import json
import logging
import os
import random
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from math import ceil
from typing import Literal

import asyncpg
import httpx
import redis.asyncio as aioredis
from fastapi import Depends, FastAPI, Header, Query, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field, model_validator

from rules.pricing import build_quote
from shared.internal_guard import InternalKeyMiddleware
from shared.internal_key import key_from_env
from shared.authz import BadIdentity, can_read, identity
from shared.audit_read import AuditQuery, read_audit
from shared import privacy
from shared.common import create_pool, problem
from shared.desk_lookup import check_q, parse_q
from shared.consume import consume_with_dlq
from shared.events import EventBus
from shared.outbox import OutboxRelay, enqueue
from shared.logging import TraceLogMiddleware, outgoing_headers, setup_logging

setup_logging("booking")

log = logging.getLogger("booking")
LOCK_TTL_MS = 5000
LOCK_WAIT_S = 3.0
HOLD_MINUTES = int(os.environ.get("BOOKING_HOLD_MINUTES", "15"))
HOLD_SWEEP_S = int(os.environ.get("BOOKING_HOLD_SWEEP_SECONDS", "60"))
RATE_CACHE_S = 30.0          # display rates on availability only; quotes always fetch fresh
NOT_OFFERED = ("MAINTENANCE", "OVERDUE", "RETIRED")   # BR7 (+ retired vehicles)
OPEN_STATUSES = ("PENDING_PAYMENT", "CONFIRMED")     # may be cancelled or extended
Branch = Literal["QC", "MKT", "NAIA"]
VehicleClass = Literal["ECONOMY_SEDAN", "FAMILY_SUV", "PREMIUM_VAN"]

# Release only if we still own the lock (token compare), atomically.
RELEASE_LUA = """
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
end
return 0
"""


class ReservationIn(BaseModel):
    vehicle_id: int = Field(gt=0)
    # B1: through the gateway the owner is the signed-in customer (X-User-Id) and any
    # value sent here is ignored. Only service-internal callers (no identity) send it.
    customer_id: str | None = Field(default=None, min_length=1, max_length=64)
    start: datetime
    end: datetime
    return_branch: Branch | None = None      # default: the vehicle's (pickup) branch

    @model_validator(mode="after")
    def check_range(self):
        if self.start.tzinfo is None or self.end.tzinfo is None:
            raise ValueError("start and end must include a timezone offset")
        if self.end <= self.start:
            raise ValueError("end must be after start")
        return self


class QuoteIn(BaseModel):
    vehicle_id: int = Field(gt=0)
    start: datetime
    end: datetime
    return_branch: Branch | None = None

    @model_validator(mode="after")
    def check_range(self):
        if self.start.tzinfo is None or self.end.tzinfo is None:
            raise ValueError("start and end must include a timezone offset")
        if self.end <= self.start:
            raise ValueError("end must be after start")
        return self


class ExtendIn(BaseModel):
    new_end: datetime

    @model_validator(mode="after")
    def check_tz(self):
        if self.new_end.tzinfo is None:
            raise ValueError("new_end must include a timezone offset")
        return self


state: dict = {}


class FleetUnavailable(Exception):
    pass


async def rate_card(fresh: bool = True) -> dict:
    """{'daily': {(branch, class): Decimal}, 'fees': {frozenset: Decimal|None}} from the fleet service.
    fresh=False may use a copy up to RATE_CACHE_S old (display only, never for money)."""
    cached = state.get("rates")
    if not fresh and cached and time.monotonic() - cached[0] < RATE_CACHE_S:
        return cached[1]
    try:
        r = await state["fleet"].get("/v1/rates", headers=outgoing_headers())
        r.raise_for_status()
        body = r.json()
    except (httpx.HTTPError, ValueError) as exc:
        log.error("fleet rate card unavailable: %s", exc)
        raise FleetUnavailable() from exc
    card = {"daily": {(x["branch"], c["vehicle_class"]): Decimal(str(x["daily_rate"]))
                      for c in body["classes"] for x in c["rates"]},
            "fees": {frozenset((f["from"], f["to"])): None if f["fee"] is None else Decimal(str(f["fee"]))
                     for f in body["dropoff_fees"]}}
    state["rates"] = (time.monotonic(), card)
    return card


class RateNotSet(Exception):
    """No rate for this vehicle's (branch, class): it cannot be priced (R5)."""


def _quote(card: dict, vehicle, body) -> tuple[Decimal, dict]:
    try:
        daily = card["daily"][(vehicle["branch"], vehicle["vehicle_class"])]    # B7: the pickup branch's rate
    except KeyError:
        raise RateNotSet() from None
    return build_quote(daily_rate=daily, pickup=vehicle["branch"],
                       return_branch=body.return_branch or vehicle["branch"],
                       start=body.start, end=body.end, fees=card["fees"])


async def _audit(conn, actor: str, action: str, entity: str, entity_id: str, details: dict) -> None:
    await conn.execute(
        """INSERT INTO booking.audit_log (actor, action, entity, entity_id, details)
           VALUES ($1, $2, $3, $4, $5::jsonb)""", actor, action, entity, entity_id, json.dumps(details))


async def sweep_holds() -> list:
    """FR-BOOK-007 / D-28: unpaid holds older than HOLD_MINUTES -> CANCELLED (HOLD_EXPIRED)."""
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            rows = await conn.fetch(
                """UPDATE booking.reservations
                   SET status = 'CANCELLED', cancel_reason = 'HOLD_EXPIRED', cancelled_at = now()
                   WHERE status = 'PENDING_PAYMENT' AND created_at < now() - make_interval(mins => $1)
                   RETURNING id, vehicle_id, customer_id""", HOLD_MINUTES)
            for r in rows:
                await _audit(conn, "system", "reservation.expire", "reservation", str(r["id"]),
                             {"reason": "HOLD_EXPIRED"})
                await enqueue(conn, "booking", "booking.expired",
                              {"reservation_id": str(r["id"]), "vehicle_id": r["vehicle_id"],
                               "customer_id": r["customer_id"], "reason": "HOLD_EXPIRED"},
                              message_id=f"booking.expired:{r['id']}")
    state["relay"].kick()
    if rows:
        log.info("holds expired", extra={"count": len(rows)})
    return rows


async def _hold_sweeper() -> None:
    while True:
        await asyncio.sleep(HOLD_SWEEP_S)
        try:
            await sweep_holds()
        except Exception:  # keep the loop alive; the next sweep retries
            log.exception("hold sweep failed")


async def on_payment_confirmed(evt: dict, routing_key: str) -> None:
    """billing.payment.confirmed -> reservation CONFIRMED, publish booking.confirmed.
    B6-7a: runs under consume_with_dlq (raises -> retries -> booking.payment.q.dlq). Idempotent: the status
    guard and the outbox row (fixed message id) commit together, so a redelivery changes nothing."""
    log.info("payment confirmed", extra={"reservation_id": evt.get("reservation_id")})
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow(
                """UPDATE booking.reservations SET status = 'CONFIRMED'
                   WHERE id = $1 AND status = 'PENDING_PAYMENT'
                   RETURNING id, vehicle_id, customer_id""",
                uuid.UUID(evt["reservation_id"]),
            )
            if row:  # only the first delivery changes state (idempotent consumer)
                full = await conn.fetchrow(
                    """SELECT r.start_at, r.end_at, r.return_branch, r.invoice_id, r.dropoff_fee_pending,
                              v.branch, v.vehicle_class, v.plate
                       FROM booking.reservations r JOIN booking.vehicles v ON v.id = r.vehicle_id
                       WHERE r.id = $1""", row["id"])
                await enqueue(conn, "booking", "booking.confirmed",
                              {"reservation_id": str(row["id"]), "vehicle_id": row["vehicle_id"],
                               "customer_id": row["customer_id"], "gatewayRef": evt.get("gatewayRef"),
                               "start": full["start_at"].isoformat(), "end": full["end_at"].isoformat(),
                               "pickup_branch": full["branch"], "return_branch": full["return_branch"],
                               "vehicle_class": full["vehicle_class"], "plate": full["plate"],
                               "invoice_id": str(full["invoice_id"]) if full["invoice_id"] else None,
                               "dropoff_fee_pending": full["dropoff_fee_pending"],
                               "confirmed_at": datetime.now(timezone.utc).isoformat()},
                              message_id=f"booking.confirmed:{row['id']}")
    if row is None:
        status = await state["pool"].fetchval(
            "SELECT status FROM booking.reservations WHERE id = $1", uuid.UUID(evt["reservation_id"]))
        if status == "CANCELLED":
            # Paid after the hold expired or after a cancel: billing refunds it (D-31).
            log.warning("payment for a cancelled reservation; billing refunds it",
                        extra={"reservation_id": evt.get("reservation_id")})
    else:
        state["relay"].kick()


async def on_vehicle_upserted(v: dict, routing_key: str) -> None:
    """fleet.vehicle.upserted -> upsert the read copy (D-26). Idempotent; an older or equal
    version never overwrites a newer one, so redelivery and reordering are harmless.
    B6-7a: runs under consume_with_dlq. A malformed message (or a DB error) is retried, then parked in
    booking.fleet.q.dlq instead of being dropped; POST fleet /internal/v1/vehicles/resync still repairs."""
    await _upsert_copy(v)


async def _upsert_copy(v: dict) -> None:
    await state["pool"].execute(
                """INSERT INTO booking.vehicles (id, plate, vehicle_class, branch, odometer_km, status, version)
                   VALUES ($1, $2, $3, $4, $5, $6, $7)
                   ON CONFLICT (id) DO UPDATE SET plate = EXCLUDED.plate, vehicle_class = EXCLUDED.vehicle_class,
                       branch = EXCLUDED.branch, odometer_km = EXCLUDED.odometer_km, status = EXCLUDED.status,
                       version = EXCLUDED.version
                   WHERE booking.vehicles.version < EXCLUDED.version""",
                int(v["id"]), v["plate"], v["vehicle_class"], v["branch"], int(v["odometer_km"]),
                v["status"], int(v["version"]))


async def on_rental_event(payload: dict, routing_key: str) -> None:
    """rental.released -> ACTIVE; rental.returned -> COMPLETED. Idempotent by state; a return
    that overtakes a late release still ends COMPLETED. Emits no events. Raises to retry/DLQ."""
    rid = uuid.UUID(payload["reservation_id"])
    if routing_key == "rental.released":
        sql, action = ("UPDATE booking.reservations SET status = 'ACTIVE' "
                       "WHERE id = $1 AND status = 'CONFIRMED'", "reservation.activate")
    elif routing_key == "rental.returned":
        sql, action = ("UPDATE booking.reservations SET status = 'COMPLETED' "
                       "WHERE id = $1 AND status IN ('ACTIVE', 'CONFIRMED')", "reservation.complete")
    else:
        return
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            if await conn.execute(sql, rid) == "UPDATE 1":
                await _audit(conn, "system", action, "reservation", str(rid),
                             {"rental_id": payload.get("rental_id")})
            if routing_key == "rental.returned" and payload.get("return_invoice_id"):
                # B5: so the customer can find the second invoice (set once; a redelivery changes nothing)
                await conn.execute("UPDATE booking.reservations SET return_invoice_id = $2 "
                                   "WHERE id = $1 AND return_invoice_id IS NULL",
                                   rid, uuid.UUID(payload["return_invoice_id"]))


async def on_customer_deleted(payload: dict, routing_key: str) -> None:
    """B7-6c (RA 10173): customer.deletion.requested -> reservations of that customer carry the placeholder id.
    Idempotent: a replay finds no row. app.customer_id is NOT set (the RESTRICTIVE scope policy would refuse the
    placeholder). Status, vehicle and times are untouched, so no_double_booking is not affected."""
    cid = privacy.deletion_event_customer(payload)
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            n = int((await conn.execute("UPDATE booking.reservations SET customer_id = $2 WHERE customer_id = $1",
                                        cid, privacy.DELETED_CUSTOMER_ID)).split()[-1])
            if n > 0:
                await _audit(conn, "system", privacy.AUDIT_ACTION, "customer", cid,
                             {"rows": n, "message_id": payload.get("event_id")})


@asynccontextmanager
async def lifespan(app: FastAPI):
    state["pool"] = await create_pool()
    state["redis"] = aioredis.from_url(os.environ["REDIS_URL"])
    state["release"] = state["redis"].register_script(RELEASE_LUA)
    state["http"] = httpx.AsyncClient(base_url=os.environ["BILLING_URL"], timeout=5.0)
    state["fleet"] = httpx.AsyncClient(base_url=os.environ["FLEET_URL"], timeout=5.0)
    state["customer"] = httpx.AsyncClient(base_url=os.environ["CUSTOMER_URL"], timeout=5.0)    # B7-4: names only
    bus = EventBus()
    await bus.connect()
    state["bus"] = bus
    state["relay"] = OutboxRelay(state["pool"], bus, "booking")
    state["relay"].start()
    # B6-7a: same queues, same (no) arguments as before; the DLQ is a separate queue fed by republish.
    await consume_with_dlq(bus, "booking.payment.q", ["billing.payment.confirmed"], on_payment_confirmed)
    await consume_with_dlq(bus, "booking.fleet.q", ["fleet.vehicle.upserted"], on_vehicle_upserted)
    await consume_with_dlq(bus, "booking.rental.q", ["rental.released", "rental.returned"], on_rental_event)
    await consume_with_dlq(bus, "booking.customer.q", [privacy.QUEUE_BINDING], on_customer_deleted)
    sweeper = asyncio.create_task(_hold_sweeper())
    yield
    sweeper.cancel()
    await state["relay"].stop()
    await state["http"].aclose()
    await state["fleet"].aclose()
    await state["customer"].aclose()
    await state["redis"].aclose()
    await bus.close()
    await state["pool"].close()


app = FastAPI(title="YB Booking", lifespan=lifespan)
# B6-1b (D-44): X-Internal-Key on every request except /health; added first so the
# access log (outer) records refusals. key_from_env() runs now: no secret, no start.
app.add_middleware(InternalKeyMiddleware, key=key_from_env())
app.add_middleware(TraceLogMiddleware)


@app.exception_handler(BadIdentity)
async def bad_identity(request: Request, exc: BadIdentity):
    return problem(401, "Unauthorised")


@app.exception_handler(FleetUnavailable)
async def fleet_unavailable(request: Request, exc: FleetUnavailable):
    return problem(503, "Rates unavailable", "The rate card could not be loaded; try again shortly")


@app.exception_handler(RateNotSet)
async def rate_not_set(request: Request, exc: RateNotSet):
    return problem(503, "Rate not set", "This vehicle has no rate at its branch yet; try again later")


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/internal/v1/audit")
async def internal_audit(request: Request, q: AuditQuery = Depends()):
    """B6-5: this service's audit rows for the audit viewer. Service-internal only: any identity -> 403."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    return await read_audit(state["pool"], "booking", q)


# ---- B7-6: privacy export and summary (service-internal; read-only) ----------------------------------------------
@app.get("/internal/v1/customers/{customer_id}/privacy-export")
async def privacy_export(customer_id: uuid.UUID, request: Request):
    """B7-6a: this customer's reservations for the data export (at most 1000, newest first). Internal only: any
    identity headers -> 403; never routed by the gateway. No plate, no staff ids."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    cid = str(customer_id)
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            await conn.execute("SELECT set_config('app.customer_id', $1, true)", cid)     # RLS as a second guard
            rows = await conn.fetch(
                """SELECT r.id, v.vehicle_class, v.branch AS pickup_branch, r.return_branch, r.start_at, r.end_at,
                          r.status, r.amount, r.created_at
                   FROM booking.reservations r JOIN booking.vehicles v ON v.id = r.vehicle_id
                   WHERE r.customer_id = $1 ORDER BY r.created_at DESC LIMIT $2""", cid, privacy.FETCH_LIMIT)
    kept, cut = privacy.cap(rows)
    return {"reservations": [{"id": str(r["id"]), "reference": str(r["id"])[:8],
                              "vehicle_class": r["vehicle_class"], "pickup_branch": r["pickup_branch"],
                              "return_branch": r["return_branch"], "start_at": r["start_at"], "end_at": r["end_at"],
                              "status": r["status"], "amount": float(r["amount"]), "created_at": r["created_at"]}
                             for r in kept],
            "truncated": {"reservations": cut}}


@app.get("/internal/v1/customers/{customer_id}/privacy-summary")
async def privacy_summary(customer_id: uuid.UUID, request: Request):
    """B7-6b refusal check: how many of this customer's reservations are still open."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    n = await state["pool"].fetchval(
        "SELECT count(*) FROM booking.reservations WHERE customer_id = $1 "
        "AND status IN ('PENDING_PAYMENT','CONFIRMED','ACTIVE')", str(customer_id))
    return {"open": int(n)}


@app.get("/v1/vehicles/availability")
async def availability(start: datetime, end: datetime, branch: str | None = None,
                       vehicle_class: str | None = None):
    if start.tzinfo is None or end.tzinfo is None or end <= start:
        return problem(400, "Invalid range", "start/end need timezone and end > start")
    rows = await state["pool"].fetch(
        """SELECT v.id, v.plate, v.vehicle_class, v.branch, v.look_code, v.paint_color, v.condition
           FROM booking.vehicles v
           WHERE ($3::text IS NULL OR v.branch = $3)
             AND ($4::text IS NULL OR v.vehicle_class = $4)
             AND v.status <> ALL($5::text[])
             AND NOT EXISTS (
               SELECT 1 FROM booking.reservations r
               WHERE r.vehicle_id = v.id AND r.status <> 'CANCELLED'
                 AND tstzrange(r.start_at, r.end_at, '[)') && tstzrange($1, $2, '[)'))
           ORDER BY v.id""",
        start, end, branch, vehicle_class, list(NOT_OFFERED),
    )
    daily = (await rate_card(fresh=False))["daily"]
    # Serialise directly: FastAPI's generic jsonable_encoder walking every row was
    # the largest per-request CPU cost on this read path (H2 remediation).
    rows = [r for r in rows if (r["branch"], r["vehicle_class"]) in daily]    # B7: no rate = not offered
    body = {"start": start.isoformat(), "end": end.isoformat(), "count": len(rows),
            "vehicles": [{"id": r["id"], "plate": r["plate"], "vehicle_class": r["vehicle_class"],
                          "branch": r["branch"], "daily_rate": float(daily[(r["branch"], r["vehicle_class"])]),
                          "look_code": r["look_code"], "paint_color": r["paint_color"], "condition": r["condition"]}
                         for r in rows]}
    return Response(json.dumps(body, separators=(",", ":")), media_type="application/json")


@app.get("/v1/vehicles/showcase")
async def showcase():
    """3D sample cars: public, display only. Exactly five fields per car (no id, status, odometer, branch or stock)."""
    rows = await state["pool"].fetch(
        """SELECT plate, vehicle_class, look_code, paint_color, condition
           FROM booking.vehicles
           WHERE look_code IS NOT NULL AND status <> 'RETIRED'
           ORDER BY id""")
    body = {"label": "sample cars", "count": len(rows),
            "cars": [{"plate": r["plate"], "vehicle_class": r["vehicle_class"], "look_code": r["look_code"],
                      "paint_color": r["paint_color"], "condition": r["condition"]} for r in rows]}
    return Response(json.dumps(body, separators=(",", ":")), media_type="application/json")


def _request_hash(body: ReservationIn) -> str:
    canon = json.dumps(body.model_dump(mode="json"), sort_keys=True)
    return hashlib.sha256(canon.encode()).hexdigest()


async def _stored(conn, key: str, req_hash: str):
    """Replay a stored idempotent response, or 422 if the key was reused with another body."""
    row = await conn.fetchrow(
        "SELECT request_hash, response_status, response_body FROM booking.idempotency_keys WHERE key = $1",
        key)
    if row is None:
        return None
    if row["request_hash"] != req_hash:
        return problem(422, "Idempotency-Key reused", "This key was used with a different request body")
    return JSONResponse(json.loads(row["response_body"]), status_code=row["response_status"],
                        headers={"Idempotent-Replay": "true"})


async def _acquire_lock(vehicle_id: int) -> str | None:
    token = uuid.uuid4().hex
    deadline = time.monotonic() + LOCK_WAIT_S
    while time.monotonic() < deadline:
        if await state["redis"].set(f"lock:vehicle:{vehicle_id}", token, nx=True, px=LOCK_TTL_MS):
            return token
        await asyncio.sleep(0.005 + random.random() * 0.015)
    return None


@app.post("/v1/reservations", status_code=201)
async def create_reservation(body: ReservationIn, request: Request,
                             idempotency_key: str | None = Header(default=None, max_length=128)):
    if not idempotency_key:
        return problem(400, "Missing Idempotency-Key", "Send an Idempotency-Key header")
    ident = identity(request)
    if not ident.internal:
        if not ident.is_customer:
            return problem(403, "Forbidden")
        body = body.model_copy(update={"customer_id": ident.user_id})
    elif body.customer_id is None:
        return problem(422, "Missing customer_id")
    pool: asyncpg.Pool = state["pool"]
    req_hash = _request_hash(body)

    # Fast path: replay before touching the lock.
    async with pool.acquire() as conn:
        replay = await _stored(conn, idempotency_key, req_hash)
        if replay is not None:
            return replay
        vehicle = await conn.fetchrow(
            "SELECT id, vehicle_class, branch, status FROM booking.vehicles WHERE id = $1", body.vehicle_id)
    if vehicle is None:
        return problem(404, "Vehicle not found", f"vehicle_id {body.vehicle_id} does not exist")
    if vehicle["status"] in NOT_OFFERED:
        return problem(409, "Vehicle not available", "This vehicle cannot be booked right now",
                       vehicle_id=body.vehicle_id)
    amount, quote = _quote(await rate_card(), vehicle, body)

    token = await _acquire_lock(body.vehicle_id)
    # If the lock is not obtained in time we still continue: the DB constraint is
    # the guarantee; the lock is only an optimisation. We record it for the results.
    lock_used = token is not None
    try:
        async with pool.acquire() as conn:
            replay = await _stored(conn, idempotency_key, req_hash)  # re-check under lock
            if replay is not None:
                return replay
            try:
                async with conn.transaction():
                    # RLS customer scope (B1-4): the insert must belong to this customer.
                    await conn.execute("SELECT set_config('app.customer_id', $1, true)",
                                       ident.user_id or "")
                    res = await conn.fetchrow(
                        """INSERT INTO booking.reservations (vehicle_id, customer_id, start_at, end_at, amount,
                                                           return_branch, dropoff_fee_pending)
                           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, status, amount, created_at""",
                        body.vehicle_id, body.customer_id, body.start, body.end, amount,
                        quote["return_branch"], quote["dropoff_fee_pending"])
                    resp = {"reservation_id": str(res["id"]), "status": res["status"],
                            "amount": float(res["amount"]), "vehicle_id": body.vehicle_id,
                            "start": body.start.isoformat(), "end": body.end.isoformat(),
                            "invoice_id": None, "pickup_branch": quote["pickup_branch"],
                            "return_branch": quote["return_branch"], "lines": quote["lines"],
                            "dropoff_fee_pending": quote["dropoff_fee_pending"],
                            "hold_expires_at": (res["created_at"] + timedelta(minutes=HOLD_MINUTES)).isoformat()}
                    await conn.execute(
                        """INSERT INTO booking.idempotency_keys (key, request_hash, response_status, response_body)
                           VALUES ($1, $2, 201, $3::jsonb)""",
                        idempotency_key, req_hash, json.dumps(resp))
                    # D-07: same transaction as the reservation (invoice_id is still null here).
                    await enqueue(conn, "booking", "booking.created",
                                  {**resp, "created_at": res["created_at"].isoformat()},
                                  message_id=f"booking.created:{resp['reservation_id']}")
            except asyncpg.exceptions.ExclusionViolationError:
                return problem(409, "Vehicle already booked",
                               "The vehicle has an overlapping reservation for these dates",
                               vehicle_id=body.vehicle_id, lock_used=lock_used)
            except asyncpg.exceptions.UniqueViolationError:
                # Same Idempotency-Key committed concurrently by another request.
                replay = await _stored(conn, idempotency_key, req_hash)
                if replay is not None:
                    return replay
                raise
    finally:
        if token:
            await state["release"](keys=[f"lock:vehicle:{body.vehicle_id}"], args=[token])

    # Outside the lock: synchronous Booking -> Billing call, then the event.
    t0 = time.perf_counter()
    billing_ms = None
    try:
        r = await state["http"].post("/internal/v1/invoices",
                                     json={"reservation_id": resp["reservation_id"], "amount": str(amount),
                                           "customer_id": body.customer_id, "branch": vehicle["branch"],
                                           "return_branch": quote["return_branch"],
                                           "vehicle_class": vehicle["vehicle_class"],
                                           "start": body.start.isoformat(), "end": body.end.isoformat()},
                                     headers=outgoing_headers())
        billing_ms = round((time.perf_counter() - t0) * 1000, 2)
        if r.status_code in (200, 201):
            resp["invoice_id"] = r.json()["invoice_id"]
            await pool.execute("UPDATE booking.reservations SET invoice_id = $2 WHERE id = $1",
                               uuid.UUID(resp["reservation_id"]), uuid.UUID(resp["invoice_id"]))
            await pool.execute(
                "UPDATE booking.idempotency_keys SET response_body = $2::jsonb WHERE key = $1",
                idempotency_key, json.dumps(resp))
        else:
            log.error("billing returned %s: %s", r.status_code, r.text)
    except httpx.HTTPError as exc:
        log.error("billing call failed: %s", exc)
    state["relay"].kick()
    headers = {"X-Billing-Latency-Ms": str(billing_ms)} if billing_ms is not None else {}
    return JSONResponse(resp, status_code=201, headers=headers)


@app.get("/v1/reservations/{reservation_id}")
async def get_reservation(reservation_id: uuid.UUID, request: Request):
    ident = identity(request)
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            # Customers: RLS limits the read to their own rows (SET LOCAL app.customer_id).
            await conn.execute("SELECT set_config('app.customer_id', $1, true)",
                               ident.user_id if ident.is_customer else "")
            row = await conn.fetchrow(
                RESERVATION_SELECT + " WHERE r.id = $1", reservation_id)
    # Not found and not allowed look the same (no existence leak).
    if row is None or not can_read(ident, row["customer_id"], row["branch"]):
        return problem(404, "Reservation not found")
    return _reservation(row)


RESERVATION_SELECT = """SELECT r.id, r.vehicle_id, r.customer_id, r.start_at, r.end_at, r.status, r.amount,
                          r.created_at, r.invoice_id, v.branch, v.vehicle_class, r.return_branch,
                          r.dropoff_fee_pending, r.cancel_reason, r.cancelled_at, r.return_invoice_id
                   FROM booking.reservations r JOIN booking.vehicles v ON v.id = r.vehicle_id"""


def _reservation(row) -> dict:
    hold = (row["created_at"] + timedelta(minutes=HOLD_MINUTES)) if row["status"] == "PENDING_PAYMENT" else None
    return dict(row) | {"id": str(row["id"]), "amount": float(row["amount"]),
                        "invoice_id": str(row["invoice_id"]) if row["invoice_id"] else None,
                        "return_invoice_id": str(row["return_invoice_id"]) if row["return_invoice_id"] else None,
                        "hold_expires_at": hold}


@app.post("/v1/quotes")
async def quote(body: QuoteIn):
    """FR-BOOK-003: server-computed price. Public: no customer data involved."""
    vehicle = await state["pool"].fetchrow(
        "SELECT id, vehicle_class, branch, status FROM booking.vehicles WHERE id = $1", body.vehicle_id)
    if vehicle is None:
        return problem(404, "Vehicle not found", f"vehicle_id {body.vehicle_id} does not exist")
    if vehicle["status"] in NOT_OFFERED:
        return problem(409, "Vehicle not available", "This vehicle cannot be booked right now",
                       vehicle_id=body.vehicle_id)
    _, q = _quote(await rate_card(), vehicle, body)
    return {"vehicle_id": body.vehicle_id, "vehicle_class": vehicle["vehicle_class"],
            "start": body.start.isoformat(), "end": body.end.isoformat()} | q


@app.get("/v1/reservations")
async def my_reservations(request: Request, mine: bool = False):
    """FR-BOOK-004: the signed-in customer's bookings (newest pickup first)."""
    ident = identity(request)
    if not ident.is_customer:
        return problem(403, "Forbidden")
    if not mine:
        return problem(400, "Unsupported query", "Only mine=true is supported")
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            await conn.execute("SELECT set_config('app.customer_id', $1, true)", ident.user_id)
            rows = await conn.fetch(RESERVATION_SELECT + " WHERE r.customer_id = $1"
                                    " ORDER BY r.start_at DESC LIMIT 200", ident.user_id)
    return {"items": [_reservation(r) for r in rows]}


# ---- B7-4: desk booking lookup (read-only; GET /v1/branches/{branch}/bookings) -----------------------------------
NAME_CANDIDATE_CAP = 500        # name search looks at the 500 customers with the most recent reservations at this branch (cap, D-56)


class DeskBookingRow(BaseModel):
    id: uuid.UUID
    reference: str
    plate: str
    vehicle_class: str
    pickup_branch: str
    return_branch: str
    start_at: datetime
    end_at: datetime
    status: str
    amount: float
    customer_name: str | None


class DeskBookingPage(BaseModel):
    items: list[DeskBookingRow]
    total: int
    limit: int
    offset: int


class CustomerUnavailable(Exception):
    pass


def _need(ident, *roles: str):
    """Deny by default: the caller must be authenticated with one of `roles`."""
    if ident.internal:
        return problem(401, "Unauthorised")
    if ident.role not in roles:
        return problem(403, "Forbidden")
    return None


def _uuid_text(v: str) -> str | None:
    try:
        return str(uuid.UUID(v))
    except ValueError:
        return None


async def _customer_names(ids: list[str], q: str | None = None) -> dict[str, str]:
    """user id -> full name from the customer service (internal key). With q: only the names that contain q.
    Never logs ids, q or names. Any failure raises CustomerUnavailable."""
    if not ids:
        return {}
    body: dict = {"ids": ids}
    if q:
        body["q"] = q
    try:
        r = await state["customer"].post("/internal/v1/users/names", json=body, headers=outgoing_headers())
    except httpx.HTTPError:
        raise CustomerUnavailable() from None
    if r.status_code != 200:
        raise CustomerUnavailable()
    return r.json()["names"]


@app.get("/v1/branches/{branch}/bookings")
async def desk_booking_search(branch: Branch, request: Request, q: str = Query("", max_length=200),
                              limit: int = Query(20, ge=1, le=50), offset: int = Query(0, ge=0, le=1000)):
    """B7-4: find bookings at a branch by reference (UUID or 8+ hex prefix), plate or customer name. A reservation is
    in scope when its pickup branch (the vehicle's branch) OR its return branch is `branch`. branch_staff may only ask
    for their own branch (403 otherwise); fleet_admin and owner_admin any. One audit row per search, never with the text."""
    ident = identity(request)
    if (denied := _need(ident, "branch_staff", "fleet_admin", "owner_admin")) is not None:
        return denied
    if ident.role == "branch_staff" and branch != ident.branch:
        return problem(403, "Forbidden")
    text, bad = check_q(q)
    if text is None:
        return problem(422, "Invalid request", "One or more fields are invalid", errors=[{"field": "q", "msg": bad}])
    parsed = parse_q(text)
    scope = "(v.branch = $1 OR r.return_branch = $1)"
    join = "FROM booking.reservations r JOIN booking.vehicles v ON v.id = r.vehicle_id"
    try:
        async with state["pool"].acquire() as conn:           # app.customer_id is never set here: staff see the branch
            args: list = [branch]
            ors: list[str] = []
            if parsed.ref_prefix:
                args.append(parsed.ref_prefix)
                ors.append(f"r.id::text LIKE ${len(args)} || '%'")
            if parsed.plate_norm:
                args.append(parsed.plate_norm)
                ors.append(f"regexp_replace(upper(v.plate), '[^A-Z0-9]', '', 'g') LIKE '%' || ${len(args)} || '%'")
            if parsed.name_q:
                cands = await conn.fetch(
                    f"SELECT r.customer_id {join} WHERE {scope} AND r.customer_id ~ '^[0-9a-f-]{{36}}$' "
                    f"GROUP BY r.customer_id ORDER BY max(r.created_at) DESC, r.customer_id LIMIT {NAME_CANDIDATE_CAP}",
                    branch)
                matched = await _customer_names([c["customer_id"] for c in cands], parsed.name_q)
                args.append(list(matched))
                ors.append(f"r.customer_id = ANY(${len(args)}::text[])")
            where = f"{scope} AND ({' OR '.join(ors) if ors else 'false'})"
            rows = await conn.fetch(
                f"""SELECT r.id, v.plate, v.vehicle_class, v.branch, r.return_branch, r.start_at, r.end_at, r.status,
                           r.amount, r.customer_id {join} WHERE {where}
                    ORDER BY r.start_at DESC, r.id ASC LIMIT ${len(args) + 1} OFFSET ${len(args) + 2}""",
                *args, limit, offset)
            total = int(await conn.fetchval(f"SELECT count(*) {join} WHERE {where}", *args))
            names = await _customer_names(sorted({u for r in rows if (u := _uuid_text(r["customer_id"]))}))
            items = [DeskBookingRow(id=r["id"], reference=str(r["id"])[:8], plate=r["plate"],
                                    vehicle_class=r["vehicle_class"], pickup_branch=r["branch"],
                                    return_branch=r["return_branch"], start_at=r["start_at"], end_at=r["end_at"],
                                    status=r["status"], amount=float(r["amount"]),
                                    customer_name=names.get(_uuid_text(r["customer_id"]) or ""))
                     for r in rows]
            details = {"q_kind": parsed.kinds, "q_len": len(text), "results": total,
                       "names_returned": sum(1 for i in items if i.customer_name)}
            async with conn.transaction():                    # no audit row, no data
                await _audit(conn, ident.user_id, "reservation.search", "branch", branch, details)
    except CustomerUnavailable:
        return problem(503, "Customer lookup unavailable", "Names could not be loaded; try again shortly")
    except Exception:                                         # noqa: BLE001 - never log q, names or plates
        log.error("desk booking search failed")
        return problem(500, "Search failed")
    return DeskBookingPage(items=items, total=total, limit=limit, offset=offset)


async def _own_open_reservation(conn, ident, reservation_id):
    """Inside a transaction: lock the customer's reservation; (row, problem)."""
    await conn.execute("SELECT set_config('app.customer_id', $1, true)", ident.user_id)
    row = await conn.fetchrow(
        "SELECT id, vehicle_id, customer_id, status, end_at FROM booking.reservations WHERE id = $1 FOR UPDATE",
        reservation_id)
    if row is None or row["customer_id"] != ident.user_id:
        return None, problem(404, "Reservation not found")
    if row["status"] not in OPEN_STATUSES:
        return None, problem(409, "Reservation cannot be changed",
                             f"A {row['status']} reservation cannot be cancelled or extended",
                             reservation_status=row["status"])
    return row, None


STAFF_CANCEL_STATUSES = ("PENDING_PAYMENT", "CONFIRMED")
STAFF_EXTEND_STATUSES = ("PENDING_PAYMENT", "CONFIRMED", "ACTIVE")


async def _desk_reservation(conn, ident, reservation_id, allowed: tuple):
    """Inside a transaction: lock a reservation for a branch_staff agent; (row, problem).
    Only the pickup branch (booking.vehicles.branch) may act; any other branch gets 404."""
    await conn.execute("SELECT set_config('app.customer_id', '', true)")
    row = await conn.fetchrow(
        """SELECT r.id, r.vehicle_id, r.customer_id, r.status, r.end_at, v.branch
           FROM booking.reservations r JOIN booking.vehicles v ON v.id = r.vehicle_id
           WHERE r.id = $1 FOR UPDATE OF r""", reservation_id)
    if row is None or row["branch"] != ident.branch:
        return None, problem(404, "Reservation not found")
    if row["status"] not in allowed:
        return None, problem(409, "Reservation cannot be changed",
                             f"A {row['status']} reservation cannot be cancelled or extended",
                             reservation_status=row["status"])
    return row, None


@app.post("/v1/reservations/{reservation_id}/cancel")
async def cancel_reservation(reservation_id: uuid.UUID, request: Request):
    """FR-BOOK-005: cancel unless ACTIVE/COMPLETED/CANCELLED (409). Fee: 0, OPEN (D-28)."""
    ident = identity(request)
    desk = ident.role == "branch_staff"
    if not (ident.is_customer or desk):
        return problem(403, "Forbidden")
    reason = "STAFF" if desk else "CUSTOMER"
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            if desk:
                row, err = await _desk_reservation(conn, ident, reservation_id, STAFF_CANCEL_STATUSES)
            else:
                row, err = await _own_open_reservation(conn, ident, reservation_id)
            if err is not None:
                return err
            await conn.execute(
                """UPDATE booking.reservations SET status = 'CANCELLED', cancel_reason = $2,
                          cancelled_at = now() WHERE id = $1""", reservation_id, reason)
            details = {"previous_status": row["status"]}
            event = {"reservation_id": str(reservation_id), "vehicle_id": row["vehicle_id"],
                     "customer_id": row["customer_id"], "previous_status": row["status"], "reason": reason,
                     "cancelled_at": datetime.now(timezone.utc).isoformat()}
            if desk:
                details["on_behalf_of"] = row["customer_id"]
                event["cancelled_by"] = ident.user_id
            await _audit(conn, ident.user_id, "reservation.cancel", "reservation", str(reservation_id), details)
            await enqueue(conn, "booking", "booking.cancelled", event,
                          message_id=f"booking.cancelled:{reservation_id}")
    state["relay"].kick()
    return {"reservation_id": str(reservation_id), "status": "CANCELLED", "cancel_reason": reason,
            "previous_status": row["status"], "cancellation_fee": 0, "cancellation_fee_status": "OPEN"}


@app.post("/v1/reservations/{reservation_id}/extend")
async def extend_reservation(reservation_id: uuid.UUID, body: ExtendIn, request: Request):
    """FR-BOOK-006: move end_at later; an overlap is refused by no_double_booking (409).
    Extension charge: 0, OPEN (D-28)."""
    ident = identity(request)
    desk = ident.role == "branch_staff"
    if not (ident.is_customer or desk):
        return problem(403, "Forbidden")
    async with state["pool"].acquire() as conn:
        try:
            async with conn.transaction():
                if desk:
                    row, err = await _desk_reservation(conn, ident, reservation_id, STAFF_EXTEND_STATUSES)
                else:
                    row, err = await _own_open_reservation(conn, ident, reservation_id)
                if err is not None:
                    return err
                if body.new_end <= row["end_at"]:
                    return problem(422, "new_end must be later than the current end",
                                   end=row["end_at"].isoformat())
                await conn.execute("UPDATE booking.reservations SET end_at = $2 WHERE id = $1",
                                   reservation_id, body.new_end)
                details = {"old_end": row["end_at"].isoformat(), "new_end": body.new_end.isoformat()}
                event = {"reservation_id": str(reservation_id), "vehicle_id": row["vehicle_id"],
                         "customer_id": row["customer_id"], "new_end": body.new_end.isoformat()}
                if desk:
                    details["on_behalf_of"] = row["customer_id"]
                    event["extended_by"] = ident.user_id
                await _audit(conn, ident.user_id, "reservation.extend", "reservation", str(reservation_id), details)
                await enqueue(conn, "booking", "booking.extended", event,
                              message_id=f"booking.extended:{reservation_id}:{body.new_end.isoformat()}")
        except asyncpg.exceptions.ExclusionViolationError:
            return problem(409, "Vehicle already booked",
                           "The vehicle has another reservation in the extra time", vehicle_id=row["vehicle_id"])
    state["relay"].kick()
    return {"reservation_id": str(reservation_id), "status": row["status"], "end": body.new_end.isoformat(),
            "extension_charge": 0, "extension_charge_status": "OPEN"}


@app.post("/internal/v1/reservations/{reservation_id}/activate")
async def activate_reservation(reservation_id: uuid.UUID, request: Request):
    """Rental release -> booking, BEFORE the rental commits (B4 review): CONFIRMED -> ACTIVE in one
    atomic UPDATE, so a cancel can no longer slip in while the car is leaving. Already ACTIVE is fine
    (a retry after a failed release); any other status is 409. Internal only (not routed)."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow(
                """UPDATE booking.reservations SET status = 'ACTIVE' WHERE id = $1 AND status = 'CONFIRMED'
                   RETURNING id""", reservation_id)
            if row is not None:
                await _audit(conn, "system", "reservation.activate", "reservation", str(reservation_id),
                             {"by": "rental.release"})
                return {"reservation_id": str(reservation_id), "status": "ACTIVE"}
            status = await conn.fetchval("SELECT status FROM booking.reservations WHERE id = $1", reservation_id)
    if status == "ACTIVE":
        return {"reservation_id": str(reservation_id), "status": "ACTIVE"}
    if status is None:
        return problem(404, "Reservation not found")
    return problem(409, "Reservation cannot be activated", reservation_status=status)


@app.post("/internal/v1/holds/sweep")
async def sweep_now():
    """Run the hold sweeper once (tests and ops). Not routed by the gateway."""
    return {"expired": len(await sweep_holds())}


@app.post("/internal/v1/bench/billing-call")
async def bench_billing_call(n: int = Query(200, ge=1, le=2000)):
    """TC-11: n sequential Booking -> Billing calls over a keep-alive connection
    (as a production gRPC channel would be). Latency measured inside Booking."""
    lat = []
    for _ in range(n):
        t0 = time.perf_counter()
        r = await state["http"].get("/internal/v1/ping", headers=outgoing_headers())
        r.raise_for_status()
        lat.append((time.perf_counter() - t0) * 1000)
    lat.sort()
    pct = lambda p: round(lat[min(len(lat) - 1, ceil(p / 100 * len(lat)) - 1)], 2)
    return {"n": n, "p50_ms": pct(50), "p95_ms": pct(95), "p99_ms": pct(99),
            "max_ms": round(lat[-1], 2), "mean_ms": round(sum(lat) / n, 2)}
