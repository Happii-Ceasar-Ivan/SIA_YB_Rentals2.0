"""Rental service (port 8007): release, return, desk dashboard, damage reports (B4).

A rental is created from `booking.confirmed` (READY) and follows the car out and back:
  READY -> RELEASED -> (OVERDUE) -> RETURNED, or READY -> CANCELLED.

Release rules (FR-RENT-001; BR4 licence, BR5 payment, BR6 condition photos), all checked here:
  409  the rental is not READY, the reservation is no longer CONFIRMED, or the car is already out
  422  every unmet requirement, listed together in `errors[]`: LICENCE_NOT_VERIFIED,
       INVOICE_NOT_PAID, PICKUP_PHOTOS_MISSING (front, rear, left and right), PHOTO_INVALID,
       VEHICLE_NOT_RELEASABLE, ODOMETER_BELOW_RECORD
Return (FR-RENT-002, FR-PAY-004, D-33): odometer, fuel, four return photos and the branch where the
car really came back. Billing alone computes the penalty and any drop-off extra and puts them on a
second invoice; this service sends times and branches, never an amount. Fuel is recorded, not charged.
The vehicle's status, odometer and branch are updated by FLEET from `rental.returned` (D-26).
Both endpoints need an Idempotency-Key: the first response is stored and replayed.
Events go through the outbox (D-07); consumers use retry + DLQ (shared/consume.py).
"""
import hashlib
import json
import logging
import os
import uuid
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from typing import Literal

import asyncpg
import httpx
from fastapi import Depends, FastAPI, Header, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from rental import jobs, photos
from rules.overdue import hours_late_between
from shared.internal_guard import InternalKeyMiddleware
from shared.internal_key import key_from_env
from shared.authz import BadIdentity, identity
from shared.audit_read import AuditQuery, read_audit
from shared import privacy
from shared.common import create_pool, problem
from shared.consume import consume_with_dlq
from shared.events import EventBus
from shared.logging import TraceLogMiddleware, outgoing_headers, setup_logging
from shared.outbox import OutboxRelay, enqueue

setup_logging("rental")
log = logging.getLogger("rental")
state: dict = {}

Branch = Literal["QC", "MKT", "NAIA"]
Fuel = Literal["EMPTY", "QUARTER", "HALF", "THREE_QUARTER", "FULL"]
Angle = Literal["FRONT", "REAR", "LEFT", "RIGHT", "DETAIL"]
REQUIRED_ANGLES = {"FRONT", "REAR", "LEFT", "RIGHT"}
DESK = {"branch_staff", "owner_admin"}
RELEASABLE_VEHICLE = ("AVAILABLE", "RESERVED")
PH = timezone(timedelta(hours=8))          # Philippines has no DST
TEST_DRIVER = os.environ.get("RENTAL_TEST_DRIVER", "0") == "1"


class PhotoIn(BaseModel):
    angle: Angle
    key: str = Field(min_length=10, max_length=200)


class ReleaseIn(BaseModel):
    odometer_km: int = Field(ge=0, le=2_000_000)
    fuel: Fuel
    photos: list[PhotoIn] = Field(max_length=12)


class DamageIn(BaseModel):
    severity: Literal["MINOR", "MODERATE", "SEVERE"]
    notes: str = Field(min_length=3, max_length=2000)
    photos: list[PhotoIn] = Field(default_factory=list, max_length=6)


class ReturnIn(BaseModel):
    odometer_km: int = Field(ge=0, le=2_000_000)
    fuel: Fuel
    return_branch: Branch
    photos: list[PhotoIn] = Field(max_length=12)
    damage: DamageIn | None = None


Severity = Literal["MINOR", "MODERATE", "SEVERE"]


class DamageReportRow(BaseModel):
    id: str
    rental_id: str
    vehicle_id: int
    plate: str
    vehicle_class: str
    severity: Severity
    notes: str
    return_branch: Branch
    photo_count: int
    created_at: datetime


class DamageReportPage(BaseModel):
    items: list[DamageReportRow]
    total: int
    limit: int
    offset: int


class PresignIn(BaseModel):
    content_type: Literal["image/jpeg", "image/png", "image/webp"]


class Unavailable(Exception):
    def __init__(self, service: str):
        self.service = service


# ---- cross-service reads (internal network, no identity headers) -------------------------
async def _get(service: str, path: str) -> httpx.Response:
    try:
        return await state[service].get(path, headers=outgoing_headers())
    except httpx.HTTPError as exc:
        log.error("%s call failed: %s", service, exc)
        raise Unavailable(service) from exc


async def _json_or_none(service: str, path: str):
    r = await _get(service, path)
    if r.status_code == 404:
        return None
    if r.status_code != 200:
        log.error("%s answered %s for %s", service, r.status_code, path.split("?")[0])
        raise Unavailable(service)
    return r.json()


# ---- consumers (idempotent: redelivery and reordering are harmless) -----------------------
async def on_booking_event(payload: dict, routing_key: str) -> None:
    pool = state["pool"]
    rid = uuid.UUID(payload["reservation_id"])
    if routing_key == "booking.confirmed":
        # Events can be retried out of order (shared/consume.py), so reconcile with the booking's own
        # record: its current end time (an extension may have been missed) and a later cancel.
        end = datetime.fromisoformat(payload["end"])
        status = "READY"
        current = await _json_or_none("booking", f"/v1/reservations/{rid}")
        if current is not None:
            end = max(end, datetime.fromisoformat(current["end_at"]))
            if current["status"] == "CANCELLED":
                status = "CANCELLED"
        async with pool.acquire() as conn:
            async with conn.transaction():
                row = await conn.fetchrow(
                    """INSERT INTO rental.rentals (reservation_id, vehicle_id, plate, vehicle_class, customer_id,
                                                   invoice_id, pickup_branch, planned_return_branch, start_at, end_at,
                                                   status)
                       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                       ON CONFLICT (reservation_id) DO NOTHING RETURNING id""",
                    rid, int(payload["vehicle_id"]), payload["plate"], payload["vehicle_class"],
                    payload["customer_id"], uuid.UUID(payload["invoice_id"]) if payload.get("invoice_id") else None,
                    payload["pickup_branch"], payload["return_branch"],
                    datetime.fromisoformat(payload["start"]), end, status)
                if row:
                    await _audit(conn, "system", "rental.create", str(row["id"]), {"reservation_id": str(rid)})
    elif routing_key == "booking.extended":
        await pool.execute(
            """UPDATE rental.rentals SET end_at = $2
               WHERE reservation_id = $1 AND end_at < $2 AND status IN ('READY','RELEASED','OVERDUE')""",
            rid, datetime.fromisoformat(payload["new_end"]))
    elif routing_key == "booking.cancelled":
        await pool.execute(
            "UPDATE rental.rentals SET status = 'CANCELLED' WHERE reservation_id = $1 AND status = 'READY'", rid)


async def _fleet_sweep() -> dict:
    r = await state["fleet"].post("/internal/v1/pms/sweep", headers=outgoing_headers())
    r.raise_for_status()
    return r.json()


async def _invoice_status(invoice_id: str):
    return await jobs.billing_invoice_status(state["billing"], invoice_id)


async def on_customer_deleted(payload: dict, routing_key: str) -> None:
    """B7-6c (RA 10173): customer.deletion.requested -> rentals of that customer carry the placeholder id.
    Damage reports and photos have no customer column and stay as they are. Idempotent."""
    cid = privacy.deletion_event_customer(payload)
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            n = int((await conn.execute("UPDATE rental.rentals SET customer_id = $2 WHERE customer_id = $1",
                                        cid, privacy.DELETED_CUSTOMER_ID)).split()[-1])
            if n > 0:
                await _audit(conn, "system", privacy.AUDIT_ACTION, cid, {"rows": n, "message_id": payload.get("event_id")})


@asynccontextmanager
async def lifespan(app: FastAPI):
    state["pool"] = await create_pool()
    state["customer"] = httpx.AsyncClient(base_url=os.environ["CUSTOMER_URL"], timeout=5.0)
    state["billing"] = httpx.AsyncClient(base_url=os.environ["BILLING_URL"], timeout=8.0)
    state["fleet"] = httpx.AsyncClient(base_url=os.environ["FLEET_URL"], timeout=5.0)
    state["booking"] = httpx.AsyncClient(base_url=os.environ["BOOKING_URL"], timeout=5.0)
    await photos.init()
    bus = EventBus()
    await bus.connect()
    state["bus"] = bus
    state["relay"] = OutboxRelay(state["pool"], bus, "rental")
    state["relay"].start()
    await consume_with_dlq(bus, "rental.booking.q",
                           ["booking.confirmed", "booking.extended", "booking.cancelled"], on_booking_event)
    await consume_with_dlq(bus, "rental.customer.q", [privacy.QUEUE_BINDING], on_customer_deleted)
    yield
    await state["relay"].stop()
    for name in ("customer", "billing", "fleet", "booking"):
        await state[name].aclose()
    await bus.close()
    await state["pool"].close()


app = FastAPI(title="YB Rental", lifespan=lifespan)
# B6-1b (D-44): X-Internal-Key on every request except /health; added first so the
# access log (outer) records refusals. key_from_env() runs now: no secret, no start.
app.add_middleware(InternalKeyMiddleware, key=key_from_env())
app.add_middleware(TraceLogMiddleware)


@app.exception_handler(BadIdentity)
async def bad_identity(request: Request, exc: BadIdentity):
    return problem(401, "Unauthorised")


@app.exception_handler(Unavailable)
async def unavailable(request: Request, exc: Unavailable):
    return problem(503, "Service unavailable", f"The {exc.service} service could not be reached; try again shortly")


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/internal/v1/audit")
async def internal_audit(request: Request, q: AuditQuery = Depends()):
    """B6-5: this service's audit rows for the audit viewer. Service-internal only: any identity -> 403."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    return await read_audit(state["pool"], "rental", q)


# ---- B7-6: privacy export and summary (service-internal; read-only) ----------------------------------------------
@app.get("/internal/v1/customers/{customer_id}/privacy-export")
async def privacy_export(customer_id: uuid.UUID, request: Request):
    """B7-6a: this customer's rentals (with the damage report, if any) for the data export (at most 1000, newest
    first). Internal only: any identity headers -> 403. No plate, odometer, photos or staff ids."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    rows = await state["pool"].fetch(
        """SELECT r.id, r.reservation_id, r.status, r.released_at, r.returned_at, r.return_branch, r.hours_late,
                  d.severity, d.notes
           FROM rental.rentals r LEFT JOIN rental.damage_reports d ON d.rental_id = r.id
           WHERE r.customer_id = $1 ORDER BY r.created_at DESC LIMIT $2""", str(customer_id), privacy.FETCH_LIMIT)
    kept, cut = privacy.cap(rows)
    return {"rentals": [{"id": str(r["id"]), "reservation_id": str(r["reservation_id"]), "status": r["status"],
                         "released_at": r["released_at"], "returned_at": r["returned_at"],
                         "return_branch": r["return_branch"], "hours_late": r["hours_late"],
                         "damage": {"severity": r["severity"], "notes": r["notes"]} if r["severity"] else None}
                        for r in kept],
            "truncated": {"rentals": cut}}


@app.get("/internal/v1/customers/{customer_id}/privacy-summary")
async def privacy_summary(customer_id: uuid.UUID, request: Request):
    """B7-6b refusal check: rentals still READY, RELEASED or OVERDUE, or returned with the drop-off fee unset."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    n = await state["pool"].fetchval(
        "SELECT count(*) FROM rental.rentals WHERE customer_id = $1 "
        "AND (status IN ('READY','RELEASED','OVERDUE') OR dropoff_pending)", str(customer_id))
    return {"open": int(n)}


# ---- helpers ----------------------------------------------------------------------------
async def _audit(conn, actor: str, action: str, entity_id: str, details: dict) -> None:
    await conn.execute(
        """INSERT INTO rental.audit_log (actor, action, entity, entity_id, details)
           VALUES ($1, $2, 'rental', $3, $4::jsonb)""", actor, action, entity_id, json.dumps(details, default=str))


def _desk(request: Request):
    """(identity, None) for branch_staff / owner_admin, else (None, problem)."""
    ident = identity(request)
    if ident.role not in DESK:
        return None, problem(403, "Forbidden")
    return ident, None


def _may_act(ident, r) -> bool:
    """Branch scope. owner_admin: all. branch_staff: a READY rental only at its pickup branch; a car
    that is out can come back to ANY branch, so every desk may handle it; a closed rental belongs
    to the two branches involved."""
    if ident.role == "owner_admin":
        return True
    if r["status"] in ("RELEASED", "OVERDUE"):
        return True
    if r["status"] == "READY":
        return ident.branch == r["pickup_branch"]
    return ident.branch in (r["pickup_branch"], r["planned_return_branch"], r["return_branch"])


def _request_hash(op: str, rental_id, body: BaseModel) -> str:
    canon = json.dumps({"op": op, "rental": str(rental_id), "body": body.model_dump(mode="json")}, sort_keys=True)
    return hashlib.sha256(canon.encode()).hexdigest()


async def _stored(conn, key: str, req_hash: str):
    row = await conn.fetchrow(
        "SELECT request_hash, response_status, response_body FROM rental.idempotency_keys WHERE key = $1", key)
    if row is None:
        return None
    if row["request_hash"] != req_hash:
        return problem(422, "Idempotency-Key reused", "This key was used with a different request")
    return JSONResponse(json.loads(row["response_body"]), status_code=row["response_status"],
                        headers={"Idempotent-Replay": "true"})


async def _late_replay(key: str, req_hash: str):
    """A twin of this request (same Idempotency-Key) may have committed while this one was validating.
    Before refusing, look once more: the stored answer wins over a 409/422 caused by the twin's own work."""
    return await _stored(state["pool"], key, req_hash)


async def _photo_errors(items: list[PhotoIn], rental_id, phase: str) -> list[dict]:
    errors = []
    missing = sorted(REQUIRED_ANGLES - {p.angle for p in items})
    if missing:
        errors.append({"code": f"{phase}_PHOTOS_MISSING", "missing_angles": missing})
    keys = [p.key for p in items]
    if len(set(keys)) != len(keys):
        errors.append({"code": "PHOTO_INVALID", "detail": "the same photo is used twice"})
    used = {r["object_key"] for r in await state["pool"].fetch(
        "SELECT object_key FROM rental.photos WHERE rental_id = $1 AND object_key = ANY($2::text[])",
        rental_id, list(set(keys)))}
    for key in dict.fromkeys(keys):
        if key in used:
            errors.append({"code": "PHOTO_INVALID", "key": key, "detail": "already used on this rental"})
        elif not await photos.check_object(key, str(rental_id)):
            errors.append({"code": "PHOTO_INVALID", "key": key})
    return errors


async def _insert_photos(conn, rental_id, phase: str, items: list[PhotoIn], actor: str) -> None:
    for p in items:
        await conn.execute(
            """INSERT INTO rental.photos (rental_id, phase, angle, object_key, uploaded_by)
               VALUES ($1, $2, $3, $4, $5)""", rental_id, phase, p.angle, p.key, actor)


async def _key_used(rental_id, key: str) -> bool:
    return bool(await state["pool"].fetchval(
        "SELECT 1 FROM rental.photos WHERE rental_id = $1 AND object_key = $2", rental_id, key))


def _summary(r) -> dict:
    return {"rental_id": str(r["id"]), "reservation_id": str(r["reservation_id"]), "status": r["status"],
            "vehicle_id": r["vehicle_id"], "plate": r["plate"], "vehicle_class": r["vehicle_class"],
            "pickup_branch": r["pickup_branch"], "return_branch": r["planned_return_branch"],
            "start": r["start_at"].isoformat(), "end": r["end_at"].isoformat(),
            "invoice_id": str(r["invoice_id"]) if r["invoice_id"] else None}


# ---- reads -------------------------------------------------------------------------------
async def _detail(r) -> dict:
    out = _summary(r) | {
        "customer_id": r["customer_id"],
        "released_at": r["released_at"], "release_odometer_km": r["release_odometer_km"],
        "release_fuel": r["release_fuel"], "overdue_at": r["overdue_at"],
        "returned_at": r["returned_at"], "actual_return_branch": r["return_branch"],
        "return_odometer_km": r["return_odometer_km"], "return_fuel": r["return_fuel"],
        "hours_late": r["hours_late"], "dropoff_pending": r["dropoff_pending"],
        "return_invoice_id": str(r["return_invoice_id"]) if r["return_invoice_id"] else None}
    rows = await state["pool"].fetch(
        "SELECT phase, angle, object_key FROM rental.photos WHERE rental_id = $1 ORDER BY id", r["id"])
    out["photos"] = [{"phase": p["phase"], "angle": p["angle"], "url": await photos.presign_view(p["object_key"])}
                     for p in rows]
    dmg = await state["pool"].fetchrow(
        "SELECT id, severity, notes, reported_by, created_at FROM rental.damage_reports WHERE rental_id = $1", r["id"])
    out["damage_report"] = None if dmg is None else {
        "id": str(dmg["id"]), "severity": dmg["severity"], "notes": dmg["notes"], "created_at": dmg["created_at"]}
    return out


@app.get("/v1/rentals/{rental_id}")
async def get_rental(rental_id: uuid.UUID, request: Request):
    ident, err = _desk(request)
    if err:
        return err
    r = await state["pool"].fetchrow("SELECT * FROM rental.rentals WHERE id = $1", rental_id)
    if r is None or not _may_act(ident, r):
        return problem(404, "Rental not found")
    return await _detail(r)


@app.get("/v1/rentals")
async def find_rental(request: Request, reservation_id: uuid.UUID):
    ident, err = _desk(request)
    if err:
        return err
    r = await state["pool"].fetchrow("SELECT * FROM rental.rentals WHERE reservation_id = $1", reservation_id)
    return {"items": [_summary(r)] if r is not None and _may_act(ident, r) else []}


@app.get("/v1/damage-reports", response_model=DamageReportPage)
async def list_damage_reports(request: Request, severity: Severity | None = None, branch: Branch | None = None,
                              limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0, le=10000)):
    """B7-3: damage reports for fleet_admin, newest first. `branch` is where the car really came back
    (rentals.return_branch). No status column exists, so no status filter; unknown parameters are ignored.
    `notes` is free text that may hold personal details: returned to fleet_admin only, never logged.
    No audit row: the row carries no customer data (deliberate, D-60)."""
    if identity(request).role != "fleet_admin":
        return problem(403, "Forbidden")
    where = "WHERE ($1::text IS NULL OR d.severity = $1) AND ($2::text IS NULL OR r.return_branch = $2)"
    async with state["pool"].acquire() as conn:
        rows = await conn.fetch(
            f"""SELECT d.id, d.rental_id, d.vehicle_id, r.plate, r.vehicle_class, d.severity, d.notes,
                       r.return_branch, d.created_at,
                       (SELECT count(*) FROM rental.photos p WHERE p.rental_id = d.rental_id
                          AND p.phase = 'DAMAGE') AS photo_count
                FROM rental.damage_reports d JOIN rental.rentals r ON r.id = d.rental_id
                {where} ORDER BY d.created_at DESC, d.id ASC LIMIT $3 OFFSET $4""", severity, branch, limit, offset)
        total = await conn.fetchval(
            f"SELECT count(*) FROM rental.damage_reports d JOIN rental.rentals r ON r.id = d.rental_id {where}",
            severity, branch)
    return {"items": [{**dict(r), "id": str(r["id"]), "rental_id": str(r["rental_id"])} for r in rows],
            "total": int(total), "limit": limit, "offset": offset}


@app.post("/v1/rentals/{rental_id}/photos/presigned-url")
async def presigned_url(rental_id: uuid.UUID, body: PresignIn, request: Request):
    ident, err = _desk(request)
    if err:
        return err
    r = await state["pool"].fetchrow("SELECT * FROM rental.rentals WHERE id = $1", rental_id)
    if r is None or not _may_act(ident, r):
        return problem(404, "Rental not found")
    if r["status"] not in ("READY", "RELEASED", "OVERDUE"):
        return problem(409, "Rental is closed", rental_status=r["status"])
    return await photos.presign_upload(str(rental_id), body.content_type)


@app.get("/v1/branches/{branch}/today")
async def today(branch: Branch, request: Request, day: date | None = None):
    """FR-RENT-004: today's pickups, returns due and the overdue list for one branch (Asia/Manila day).
    A desk agent sees only their own branch; another branch answers 404."""
    ident, err = _desk(request)
    if err:
        return err
    if ident.role == "branch_staff" and ident.branch != branch:
        return problem(404, "Branch not found")
    day = day or datetime.now(PH).date()
    lo = datetime(day.year, day.month, day.day, tzinfo=PH)
    hi = lo + timedelta(days=1)
    pool = state["pool"]
    pickups = await pool.fetch(
        """SELECT * FROM rental.rentals WHERE status = 'READY' AND pickup_branch = $1
           AND start_at >= $2 AND start_at < $3 ORDER BY start_at""", branch, lo, hi)
    returns = await pool.fetch(
        """SELECT * FROM rental.rentals WHERE status = 'RELEASED' AND planned_return_branch = $1
           AND end_at >= $2 AND end_at < $3 ORDER BY end_at""", branch, lo, hi)
    overdue = await pool.fetch(
        """SELECT * FROM rental.rentals WHERE status = 'OVERDUE'
           AND (pickup_branch = $1 OR planned_return_branch = $1) ORDER BY end_at""", branch)
    now = datetime.now(timezone.utc)
    overdue_items = [_summary(r) | {"hours_late_so_far": hours_late_between(r["end_at"], now)} for r in overdue]
    return {"branch": branch, "date": day.isoformat(), "timezone": "Asia/Manila",
            "pickups": [_summary(r) for r in pickups], "returns": [_summary(r) for r in returns],
            "overdue": overdue_items,
            "counts": {"pickups": len(pickups), "returns": len(returns), "overdue": len(overdue)}}


# ---- release (FR-RENT-001) ---------------------------------------------------------------
@app.post("/v1/rentals/{rental_id}/release")
async def release(rental_id: uuid.UUID, body: ReleaseIn, request: Request,
                  idempotency_key: str | None = Header(default=None, max_length=128)):
    ident, err = _desk(request)
    if err:
        return err
    if not idempotency_key:
        return problem(400, "Missing Idempotency-Key", "Send an Idempotency-Key header")
    key, req_hash = f"release:{rental_id}:{idempotency_key}", _request_hash("release", rental_id, body)
    pool = state["pool"]
    replay = await _stored(pool, key, req_hash)
    if replay is not None:
        return replay
    r = await pool.fetchrow("SELECT * FROM rental.rentals WHERE id = $1", rental_id)
    if r is None or not _may_act(ident, r):
        return problem(404, "Rental not found")
    if r["status"] != "READY":
        return await _late_replay(key, req_hash) or problem(
            409, "Rental is not ready for release", rental_status=r["status"])

    # BR4 / BR5 / BR6 + vehicle: ask the owners of the data, then answer with every unmet item.
    reservation = await _json_or_none("booking", f"/v1/reservations/{r['reservation_id']}")
    if reservation is None or reservation["status"] not in ("CONFIRMED", "ACTIVE"):
        # ACTIVE is accepted: an earlier release attempt activated it and then failed (see below)
        return problem(409, "Reservation is not confirmed",
                       reservation_status=None if reservation is None else reservation["status"])
    errors = []
    lic = await _json_or_none("customer", f"/internal/v1/users/{r['customer_id']}/licence-status")
    if not lic or not lic["verified"]:
        errors.append({"code": "LICENCE_NOT_VERIFIED"})
    elif date.fromisoformat(lic["expiry"]) < r["end_at"].astimezone(PH).date():
        errors.append({"code": "LICENCE_NOT_VERIFIED", "detail": "the licence expires before the return date",
                       "expiry": lic["expiry"]})
    inv = await _json_or_none("billing", f"/v1/invoices/{r['invoice_id']}") if r["invoice_id"] else None
    if inv is None or inv["status"] != "PAID":
        errors.append({"code": "INVOICE_NOT_PAID", "invoice_status": None if inv is None else inv["status"]})
    vehicle = await _json_or_none("fleet", f"/internal/v1/vehicles/{r['vehicle_id']}")
    if vehicle is None or vehicle["status"] not in RELEASABLE_VEHICLE or vehicle.get("pms_status") == "DUE":
        errors.append({"code": "VEHICLE_NOT_RELEASABLE", "vehicle_status": None if vehicle is None else vehicle["status"],
                       "pms_status": None if vehicle is None else vehicle.get("pms_status")})
    elif body.odometer_km < vehicle["odometer_km"]:
        errors.append({"code": "ODOMETER_BELOW_RECORD", "recorded_odometer_km": vehicle["odometer_km"]})
    errors += await _photo_errors(body.photos, rental_id, "PICKUP")
    if errors:
        return await _late_replay(key, req_hash) or problem(
            422, "Release requirements not met", "Fix the listed items and try again", errors=errors)

    # Claim the reservation first (atomic CONFIRMED -> ACTIVE in booking): after this a cancel is refused,
    # so a refund can never be paid out for a car that is leaving. If the commit below fails, the
    # reservation stays ACTIVE with a READY rental and a retry of the release goes through.
    try:
        act = await state["booking"].post(f"/internal/v1/reservations/{r['reservation_id']}/activate",
                                          headers=outgoing_headers())
    except httpx.HTTPError as exc:
        raise Unavailable("booking") from exc
    if act.status_code == 409:
        return problem(409, "Reservation is not confirmed", reservation_status=act.json().get("reservation_status"))
    if act.status_code != 200:
        raise Unavailable("booking")

    released_at = datetime.now(timezone.utc)
    async with pool.acquire() as conn:
        try:
            async with conn.transaction():
                cur = await conn.fetchrow("SELECT status FROM rental.rentals WHERE id = $1 FOR UPDATE", rental_id)
                replay = await _stored(conn, key, req_hash)     # a concurrent twin may have finished first
                if replay is not None:
                    return replay
                if cur["status"] != "READY":
                    return problem(409, "Rental is not ready for release", rental_status=cur["status"])
                await conn.execute(
                    """UPDATE rental.rentals SET status = 'RELEASED', released_at = $2, released_by = $3,
                              release_odometer_km = $4, release_fuel = $5 WHERE id = $1""",
                    rental_id, released_at, ident.user_id, body.odometer_km, body.fuel)
                await _insert_photos(conn, rental_id, "PICKUP", body.photos, ident.user_id)
                resp = {"rental_id": str(rental_id), "status": "RELEASED", "released_at": released_at.isoformat(),
                        "vehicle_id": r["vehicle_id"], "odometer_km": body.odometer_km, "fuel": body.fuel,
                        "photos": len(body.photos)}
                await conn.execute(
                    """INSERT INTO rental.idempotency_keys (key, request_hash, response_status, response_body)
                       VALUES ($1, $2, 200, $3::jsonb)""", key, req_hash, json.dumps(resp))
                await _audit(conn, ident.user_id, "rental.release", str(rental_id),
                             {"odometer_km": body.odometer_km, "fuel": body.fuel, "photos": len(body.photos),
                              "branch": ident.branch})
                await enqueue(conn, "rental", "rental.released",
                              {"rental_id": str(rental_id), "reservation_id": str(r["reservation_id"]),
                               "vehicle_id": r["vehicle_id"], "customer_id": r["customer_id"],
                               "odometer_km": body.odometer_km, "released_at": released_at.isoformat(),
                               "branch": ident.branch or r["pickup_branch"]},
                              message_id=f"rental.released:{rental_id}")
        except asyncpg.exceptions.UniqueViolationError as exc:
            if exc.constraint_name == "rentals_one_open_per_vehicle":
                return problem(409, "Vehicle is already out on another rental", vehicle_id=r["vehicle_id"])
            replay = await _stored(pool, key, req_hash)        # same key committed concurrently
            if replay is not None:
                return replay
            raise
    state["relay"].kick()
    return resp


# ---- return (FR-RENT-002, FR-PAY-004, FR-DMG-001) ----------------------------------------
@app.post("/v1/rentals/{rental_id}/return")
async def return_rental(rental_id: uuid.UUID, body: ReturnIn, request: Request,
                        idempotency_key: str | None = Header(default=None, max_length=128)):
    ident, err = _desk(request)
    if err:
        return err
    if not idempotency_key:
        return problem(400, "Missing Idempotency-Key", "Send an Idempotency-Key header")
    key, req_hash = f"return:{rental_id}:{idempotency_key}", _request_hash("return", rental_id, body)
    pool = state["pool"]
    replay = await _stored(pool, key, req_hash)
    if replay is not None:
        return replay
    r = await pool.fetchrow("SELECT * FROM rental.rentals WHERE id = $1", rental_id)
    if r is None or not _may_act(ident, r):
        return problem(404, "Rental not found")
    if r["status"] not in ("RELEASED", "OVERDUE"):
        return await _late_replay(key, req_hash) or problem(409, "Rental is not out", rental_status=r["status"])
    if ident.role == "branch_staff" and body.return_branch != ident.branch:
        return problem(403, "Forbidden", "A desk agent records returns at their own branch only")

    errors = []
    if body.odometer_km < r["release_odometer_km"]:
        errors.append({"code": "ODOMETER_BELOW_RELEASE", "release_odometer_km": r["release_odometer_km"]})
    errors += await _photo_errors(body.photos, rental_id, "RETURN")
    if body.damage and body.damage.photos:
        used = {p.key for p in body.photos}
        for p in body.damage.photos:
            if (p.key in used or await _key_used(rental_id, p.key)
                    or not await photos.check_object(p.key, str(rental_id))):
                errors.append({"code": "PHOTO_INVALID", "key": p.key, "scope": "damage"})
            used.add(p.key)
    if errors:
        return await _late_replay(key, req_hash) or problem(
            422, "Return requirements not met", "Fix the listed items and try again", errors=errors)

    # Billing computes the penalty and the drop-off extra from times and branches (D-33).
    returned_at = datetime.now(timezone.utc)
    try:
        br = await state["billing"].post("/internal/v1/return-invoices", headers=outgoing_headers(), json={
            "reservation_id": str(r["reservation_id"]), "rental_id": str(rental_id),
            "end_at": r["end_at"].isoformat(), "returned_at": returned_at.isoformat(),
            "pickup_branch": r["pickup_branch"], "planned_return_branch": r["planned_return_branch"],
            "return_branch": body.return_branch})
    except httpx.HTTPError as exc:
        log.error("billing call failed: %s", exc)
        raise Unavailable("billing") from exc
    if br.status_code not in (200, 201):
        log.error("billing refused the return invoice: %s", br.status_code)
        return problem(502 if br.status_code >= 500 else 409, "Cannot settle the return",
                       "Billing could not price this return", billing_status=br.status_code)
    bill = br.json()

    async with pool.acquire() as conn:
        try:
            async with conn.transaction():
                cur = await conn.fetchrow("SELECT status FROM rental.rentals WHERE id = $1 FOR UPDATE", rental_id)
                replay = await _stored(conn, key, req_hash)
                if replay is not None:
                    return replay
                if cur["status"] not in ("RELEASED", "OVERDUE"):
                    return problem(409, "Rental is not out", rental_status=cur["status"])
                await conn.execute(
                    """UPDATE rental.rentals SET status = 'RETURNED', returned_at = $2, returned_by = $3,
                              return_branch = $4, return_odometer_km = $5, return_fuel = $6, hours_late = $7,
                              dropoff_pending = $8, return_invoice_id = $9 WHERE id = $1""",
                    rental_id, returned_at, ident.user_id, body.return_branch, body.odometer_km, body.fuel,
                    bill["hours_late"], bool(bill["dropoff_pending"]),
                    uuid.UUID(bill["invoice_id"]) if bill["invoice_id"] else None)
                await _insert_photos(conn, rental_id, "RETURN", body.photos, ident.user_id)
                damage_id = None
                if body.damage:
                    damage_id = await conn.fetchval(
                        """INSERT INTO rental.damage_reports (rental_id, vehicle_id, severity, notes, reported_by)
                           VALUES ($1, $2, $3, $4, $5) RETURNING id""",
                        rental_id, r["vehicle_id"], body.damage.severity, body.damage.notes, ident.user_id)
                    await _insert_photos(conn, rental_id, "DAMAGE",
                                         [PhotoIn(angle="DETAIL", key=p.key) for p in body.damage.photos], ident.user_id)
                    await enqueue(conn, "rental", "fleet.damage.reported",
                                  {"damage_report_id": str(damage_id), "rental_id": str(rental_id),
                                   "vehicle_id": r["vehicle_id"], "plate": r["plate"],
                                   "severity": body.damage.severity, "return_branch": body.return_branch,
                                   "reported_by": ident.user_id},
                                  message_id=f"fleet.damage.reported:{rental_id}")
                resp = {"rental_id": str(rental_id), "status": "RETURNED", "returned_at": returned_at.isoformat(),
                        "return_branch": body.return_branch, "odometer_km": body.odometer_km, "fuel": body.fuel,
                        "hours_late": bill["hours_late"], "dropoff_pending": bool(bill["dropoff_pending"]),
                        "damage_report_id": str(damage_id) if damage_id else None,
                        "return_invoice": None if bill["invoice_id"] is None else {
                            "invoice_id": bill["invoice_id"], "amount": bill["amount"], "status": bill["status"],
                            "lines": bill["lines"]}}
                await conn.execute(
                    """INSERT INTO rental.idempotency_keys (key, request_hash, response_status, response_body)
                       VALUES ($1, $2, 200, $3::jsonb)""", key, req_hash, json.dumps(resp, default=str))
                await _audit(conn, ident.user_id, "rental.return", str(rental_id),
                             {"odometer_km": body.odometer_km, "fuel": body.fuel, "return_branch": body.return_branch,
                              "hours_late": bill["hours_late"], "return_invoice_id": bill["invoice_id"],
                              "damage": body.damage.severity if body.damage else None})
                await enqueue(conn, "rental", "rental.returned",
                              {"rental_id": str(rental_id), "reservation_id": str(r["reservation_id"]),
                               "vehicle_id": r["vehicle_id"], "customer_id": r["customer_id"],
                               "return_branch": body.return_branch, "odometer_km": body.odometer_km,
                               "returned_at": returned_at.isoformat(), "hours_late": bill["hours_late"],
                               "damage_severity": body.damage.severity if body.damage else None,
                               "return_invoice_id": bill["invoice_id"],
                               "return_invoice_amount": bill["amount"], "return_invoice_status": bill["status"]},
                              message_id=f"rental.returned:{rental_id}")
        except asyncpg.exceptions.UniqueViolationError:
            replay = await _stored(pool, key, req_hash)
            if replay is not None:
                return replay
            raise
    state["relay"].kick()
    return resp


# ---- test driver (compose sets RENTAL_TEST_DRIVER=1 on the local test stack only) --------
if TEST_DRIVER:
    @app.post("/internal/v1/jobs/run")
    async def run_jobs(now: datetime, only: str = ""):
        """NFR-REL-002 tests: run the hourly jobs as if the clock read `now`. `only` = comma list of job names
        (overdue, pms, reminder, return_reminder); empty = all."""
        if now.tzinfo is None:
            return problem(422, "now needs a timezone")
        names = tuple(j for j in only.split(",") if j in jobs.JOBS) or jobs.JOBS
        return await jobs.catch_up(state["pool"], now, _fleet_sweep, names, invoice_status=_invoice_status)
