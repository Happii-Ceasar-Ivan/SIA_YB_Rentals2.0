"""Fleet service (port 8006, D-25): branches, vehicle classes and the rate card.

Public reads: GET /v1/rates, GET /v1/branches. Booking calls GET /v1/rates on the internal
network when it quotes, so every price comes from this one card.
Vehicles (D-26): fleet.vehicles is the master. Every create/update bumps `version` and
writes `fleet.vehicle.upserted` (full row) to fleet.outbox in the same transaction (B3-4,
D-07); the relay publishes it; booking keeps its read
copy (same ids, used by the no_double_booking guard) in step and ignores older versions.
"""
import json
import logging
import uuid
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Literal

import asyncpg
from fastapi import Depends, FastAPI, Request
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field

from fleet.purge import run_purge
from rules.pms import pms_status
from rules.pricing import overdue_ladder
from shared.internal_guard import InternalKeyMiddleware
from shared.internal_key import key_from_env
from shared.authz import BadIdentity, identity
from shared.audit_read import AuditQuery, read_audit
from shared.common import create_pool, problem
from shared.consume import consume_with_dlq
from shared.events import EventBus
from shared.outbox import OutboxRelay, enqueue
from shared.purge import PurgeLoop
from shared.logging import TraceLogMiddleware, setup_logging

Branch = Literal["QC", "MKT", "NAIA"]
VehicleClass = Literal["ECONOMY_SEDAN", "FAMILY_SUV", "PREMIUM_VAN"]
VehicleStatus = Literal["AVAILABLE", "RESERVED", "RENTED", "MAINTENANCE", "OVERDUE", "RETIRED"]
VEHICLE_READERS = {"branch_staff", "fleet_admin", "owner_admin"}
VEHICLE_COLS = "id, plate, vehicle_class, branch, status, odometer_km, odometer_at_last_pms, version"
PMS_INTERVAL_KM = 30000
PMS_PREFILTER_KM = 28000      # rules/pms.py WARNING threshold; the sweep only looks at vehicles from here up
log = logging.getLogger("fleet")


class VehicleIn(BaseModel):
    plate: str = Field(pattern=r"^[A-Z0-9-]{2,12}$")
    vehicle_class: VehicleClass
    branch: Branch
    odometer_km: int = Field(default=0, ge=0, le=2_000_000)
    status: VehicleStatus = "AVAILABLE"


class MaintenanceIn(BaseModel):
    odometer_km: int | None = Field(default=None, ge=0, le=2_000_000)
    notes: str | None = Field(default=None, max_length=1000)


class VehiclePatch(BaseModel):
    branch: Branch | None = None
    status: VehicleStatus | None = None
    odometer_km: int | None = Field(default=None, ge=0, le=2_000_000)

class RateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    branch: Branch
    vehicle_class: VehicleClass
    daily_rate: Decimal = Field(gt=0, le=100000, max_digits=10, decimal_places=2)
    overdue_hourly_rate: Decimal = Field(gt=0, le=10000, max_digits=10, decimal_places=2)


class RatesPut(BaseModel):
    model_config = ConfigDict(extra="forbid")
    effective_from: date
    rates: list[RateIn] = Field(min_length=1, max_length=9)


class FeeIn(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    from_: Branch = Field(alias="from")
    to: Branch
    fee: Decimal = Field(ge=0, le=100000, max_digits=10, decimal_places=2)


class FeesPut(BaseModel):
    model_config = ConfigDict(extra="forbid")
    effective_from: date
    fees: list[FeeIn] = Field(min_length=1, max_length=3)


class _FeeConflict(Exception):
    def __init__(self, a: str, b: str, effective_from: date):
        self.a, self.b, self.effective_from = a, b, effective_from


class _RateConflict(Exception):
    def __init__(self, rate: "RateIn", effective_from: date):
        self.rate, self.effective_from = rate, effective_from


MANILA = timezone(timedelta(hours=8))


def _manila_today() -> date:
    return datetime.now(MANILA).date()


setup_logging("fleet")
state: dict = {}


@asynccontextmanager
async def lifespan(app: FastAPI):
    state["pool"] = await create_pool()
    bus = EventBus()
    await bus.connect()
    state["bus"] = bus
    state["relay"] = OutboxRelay(state["pool"], bus, "fleet")
    state["relay"].start()
    await consume_with_dlq(bus, "fleet.rental.q", ["rental.released", "rental.overdue", "rental.returned"],
                           _on_rental_event)
    state["purge"] = PurgeLoop(lambda: run_purge(state["pool"]))      # B7X-3: dry-run unless RETENTION_PURGE_DRY_RUN=false
    state["purge"].start()
    yield
    await state["purge"].stop()
    await state["relay"].stop()
    await bus.close()
    await state["pool"].close()


app = FastAPI(title="YB Fleet", lifespan=lifespan)
# B6-1b (D-44): X-Internal-Key on every request except /health; added first so the
# access log (outer) records refusals. key_from_env() runs now: no secret, no start.
app.add_middleware(InternalKeyMiddleware, key=key_from_env())
app.add_middleware(TraceLogMiddleware)


@app.exception_handler(BadIdentity)
async def bad_identity(request: Request, exc: BadIdentity):
    return problem(401, "Unauthorised")


def _json(body) -> Response:
    return Response(json.dumps(body, separators=(",", ":")), media_type="application/json")


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/internal/v1/audit")
async def internal_audit(request: Request, q: AuditQuery = Depends()):
    """B6-5: this service's audit rows for the audit viewer. Service-internal only: any identity -> 403."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    return await read_audit(state["pool"], "fleet", q)


@app.get("/v1/rates")
async def rates():
    """B7: a rate per (branch, class), newest row effective today. The class-level numbers are the
    lowest across branches (the "from" price). The rental itself is priced at the pickup branch."""
    async with state["pool"].acquire() as conn:
        classes = await conn.fetch(
            "SELECT code, model, seats, transmissions FROM fleet.vehicle_classes ORDER BY sort_order")
        branch_rates = await conn.fetch(
            """SELECT b.code AS branch, c.code AS vehicle_class, r.effective_from, r.daily_rate, r.overdue_hourly_rate
               FROM fleet.branches b CROSS JOIN fleet.vehicle_classes c
               JOIN LATERAL (SELECT effective_from, daily_rate, overdue_hourly_rate
                             FROM fleet.branch_rates br
                             WHERE br.branch = b.code AND br.vehicle_class = c.code
                               AND br.effective_from <= $1
                             ORDER BY effective_from DESC LIMIT 1) r ON true
               ORDER BY b.sort_order, c.sort_order""", _manila_today())
        fees = await conn.fetch(
            """SELECT f.branch_a, f.branch_b, f.fee, f.effective_from FROM (
                 SELECT DISTINCT ON (branch_a, branch_b) branch_a, branch_b, fee, effective_from
                 FROM fleet.dropoff_fees WHERE effective_from <= $1
                 ORDER BY branch_a, branch_b, effective_from DESC) f
               JOIN fleet.branches a ON a.code = f.branch_a JOIN fleet.branches b ON b.code = f.branch_b
               ORDER BY least(a.sort_order, b.sort_order), greatest(a.sort_order, b.sort_order)""", _manila_today())
        order = {r["code"]: r["sort_order"] for r in await conn.fetch("SELECT code, sort_order FROM fleet.branches")}
    pairs = []
    for f in fees:  # list each pair once, in branch display order (QC, MKT, NAIA)
        a, b = sorted((f["branch_a"], f["branch_b"]), key=order.get)
        pairs.append({"from": a, "to": b, "fee": None if f["fee"] is None else float(f["fee"]),
                      "effective_from": f["effective_from"].isoformat()})
    by_class: dict[str, list] = {}
    for r in branch_rates:          # already in branch order; a (branch, class) with no row is left out
        by_class.setdefault(r["vehicle_class"], []).append(r)
    out = []
    for c in classes:
        rows = by_class.get(c["code"])
        if not rows:                # no priceable branch for this class
            continue
        hourly = min(r["overdue_hourly_rate"] for r in rows)
        out.append({"vehicle_class": c["code"], "model": c["model"], "seats": c["seats"],
                    "transmissions": list(c["transmissions"]),
                    "daily_rate": float(min(r["daily_rate"] for r in rows)),
                    "overdue_hourly_rate": float(hourly), "overdue_ladder": overdue_ladder(hourly),
                    "rates": [{"branch": r["branch"], "daily_rate": float(r["daily_rate"]),
                               "overdue_hourly_rate": float(r["overdue_hourly_rate"]),
                               "effective_from": r["effective_from"].isoformat()} for r in rows]})
    return _json({
        "effective_from": max(r["effective_from"] for r in branch_rates).isoformat() if branch_rates else None,
        "currency": "PHP",
        "classes": out,
        "dropoff_fees": pairs,
    })


def _rate_json(daily, hourly, effective_from=None) -> dict:
    out = {"daily_rate": float(daily), "overdue_hourly_rate": float(hourly)}
    return out if effective_from is None else {"effective_from": effective_from.isoformat()} | out


@app.put("/v1/rates")
async def put_rates(body: RatesPut, request: Request):
    """FR-ADM-003 / BR8: owner schedules rates from a future Manila date; append-only, one audit row per new row."""
    ident = identity(request)
    if ident.role != "owner_admin":
        return problem(403, "Forbidden")
    if body.effective_from <= _manila_today():
        return problem(422, "effective_from must be after today (Asia/Manila)")
    pairs = [(r.branch, r.vehicle_class) for r in body.rates]
    if len(set(pairs)) != len(pairs):
        return problem(422, "Each branch and class may appear once")
    scheduled, unchanged = [], []
    try:
        async with state["pool"].acquire() as conn:
            async with conn.transaction():
                for r in body.rates:
                    before = await conn.fetchrow(
                        """SELECT effective_from, daily_rate, overdue_hourly_rate FROM fleet.branch_rates
                           WHERE branch = $1 AND vehicle_class = $2 AND effective_from < $3
                           ORDER BY effective_from DESC LIMIT 1""", r.branch, r.vehicle_class, body.effective_from)
                    prev = None if before is None else _rate_json(
                        before["daily_rate"], before["overdue_hourly_rate"], before["effective_from"])
                    item = {"branch": r.branch, "vehicle_class": r.vehicle_class} | _rate_json(
                        r.daily_rate, r.overdue_hourly_rate)
                    new = await conn.fetchrow(
                        """INSERT INTO fleet.branch_rates (branch, vehicle_class, effective_from, daily_rate,
                                                           overdue_hourly_rate)
                           VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING branch""",
                        r.branch, r.vehicle_class, body.effective_from, r.daily_rate, r.overdue_hourly_rate)
                    if new is None:     # the natural key exists: same values = a repeat, different = conflict
                        cur = await conn.fetchrow(
                            """SELECT daily_rate, overdue_hourly_rate FROM fleet.branch_rates
                               WHERE branch = $1 AND vehicle_class = $2 AND effective_from = $3""",
                            r.branch, r.vehicle_class, body.effective_from)
                        if (cur["daily_rate"], cur["overdue_hourly_rate"]) != (r.daily_rate, r.overdue_hourly_rate):
                            raise _RateConflict(r, body.effective_from)
                        unchanged.append(item)
                        continue
                    await _audit(conn, ident.user_id, "rate.schedule",
                                 f"{r.branch}:{r.vehicle_class}:{body.effective_from.isoformat()}",
                                 {"effective_from": body.effective_from.isoformat(), "before": prev,
                                  "after": _rate_json(r.daily_rate, r.overdue_hourly_rate)}, entity="rate")
                    scheduled.append(item | {"previous": prev})
    except _RateConflict as c:
        return problem(409, "A different rate is already scheduled for that date",
                       branch=c.rate.branch, vehicle_class=c.rate.vehicle_class,
                       effective_from=c.effective_from.isoformat())
    except (asyncpg.InsufficientPrivilegeError, asyncpg.exceptions.DataError):
        return problem(422, "Rate not accepted")
    return _json({"effective_from": body.effective_from.isoformat(), "currency": "PHP",
                  "scheduled": scheduled, "unchanged": unchanged})


def _fee_json(fee, effective_from=None) -> dict:
    out = {"fee": None if fee is None else float(fee)}
    return out if effective_from is None else {"effective_from": effective_from.isoformat()} | out


@app.put("/v1/rates/dropoff-fees")
async def put_dropoff_fees(body: FeesPut, request: Request):
    """B7X-1 / FR-ADM-003 / BR8: owner schedules drop-off fees from a future Manila date; append-only,
    one audit row per new row. A pair is symmetric: either order is accepted, stored as branch_a < branch_b."""
    ident = identity(request)
    if ident.role != "owner_admin":
        return problem(403, "Forbidden")
    if body.effective_from <= _manila_today():
        return problem(422, "effective_from must be after today (Asia/Manila)")
    items = []
    for f in body.fees:
        if f.from_ == f.to:
            return problem(422, "A drop-off fee needs two different branches")
        a, b = sorted((f.from_, f.to))
        items.append((a, b, f.fee))
    if len({(a, b) for a, b, _ in items}) != len(items):
        return problem(422, "Each branch pair may appear once")
    order = {"QC": 1, "MKT": 2, "NAIA": 3}      # display order (D-24), for the response only
    scheduled, unchanged = [], []
    try:
        async with state["pool"].acquire() as conn:
            async with conn.transaction():
                for a, b, fee in items:
                    before = await conn.fetchrow(
                        """SELECT effective_from, fee FROM fleet.dropoff_fees
                           WHERE branch_a = $1 AND branch_b = $2 AND effective_from < $3
                           ORDER BY effective_from DESC LIMIT 1""", a, b, body.effective_from)
                    prev = None if before is None else _fee_json(before["fee"], before["effective_from"])
                    x, y = sorted((a, b), key=order.get)
                    item = {"from": x, "to": y, "fee": float(fee)}
                    new = await conn.fetchrow(
                        """INSERT INTO fleet.dropoff_fees (branch_a, branch_b, effective_from, fee)
                           VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING branch_a""",
                        a, b, body.effective_from, fee)
                    if new is None:     # the natural key exists: same value = a repeat, different = conflict
                        cur = await conn.fetchval(
                            """SELECT fee FROM fleet.dropoff_fees
                               WHERE branch_a = $1 AND branch_b = $2 AND effective_from = $3""",
                            a, b, body.effective_from)
                        if cur != fee:
                            raise _FeeConflict(x, y, body.effective_from)
                        unchanged.append(item)
                        continue
                    await _audit(conn, ident.user_id, "dropoff_fee.schedule",
                                 f"{a}:{b}:{body.effective_from.isoformat()}",
                                 {"effective_from": body.effective_from.isoformat(), "before": prev,
                                  "after": _fee_json(fee)}, entity="dropoff_fee")
                    scheduled.append(item | {"previous": prev})
    except _FeeConflict as c:
        return problem(409, "A different drop-off fee is already scheduled for that date",
                       **{"from": c.a, "to": c.b, "effective_from": c.effective_from.isoformat()})
    except (asyncpg.InsufficientPrivilegeError, asyncpg.exceptions.DataError):
        return problem(422, "Drop-off fee not accepted")
    return _json({"effective_from": body.effective_from.isoformat(), "currency": "PHP",
                  "scheduled": scheduled, "unchanged": unchanged})


@app.get("/v1/branches")
async def branches():
    rows = await state["pool"].fetch(
        """SELECT code, name, address, district, hours, phone, lat, lng
           FROM fleet.branches ORDER BY sort_order""")
    return _json([dict(r) | {"lat": float(r["lat"]), "lng": float(r["lng"])} for r in rows])


# ---- Vehicles (FR-FLEET-001/002, D-26) ----
def _since_pms(row) -> int:
    return row["odometer_km"] - row["odometer_at_last_pms"]


def _public(row) -> dict:
    since = _since_pms(row)
    return {k: row[k] for k in ("id", "plate", "vehicle_class", "branch", "status", "odometer_km",
                                "odometer_at_last_pms")} | {"since_pms_km": since, "pms_status": pms_status(since)}


async def _audit(conn, actor: str, action: str, entity_id: str, details: dict, entity: str = "vehicle") -> None:
    await conn.execute(
        """INSERT INTO fleet.audit_log (actor, action, entity, entity_id, details)
           VALUES ($1, $2, $3, $4, $5::jsonb)""", actor, action, entity, entity_id, json.dumps(details))


async def _enqueue(conn, row, suffix: str = "") -> None:
    """Inside the caller's transaction (D-07). Booking applies only newer versions."""
    await enqueue(conn, "fleet", "fleet.vehicle.upserted", dict(row),
                  message_id=f"fleet.vehicle.upserted:{row['id']}:{row['version']}{suffix}")


async def _block_if_due(conn, row):
    """FR-MAINT-001 / BR3. Call inside the transaction that holds the vehicle row lock.
    A DUE vehicle that is AVAILABLE or RESERVED goes to MAINTENANCE; the due event is sent once
    per service interval. Returns the (possibly updated) row."""
    state_now = pms_status(_since_pms(row))
    if state_now == "WARNING":
        # B5 (FR-NOTIF-002): one warning per service interval (the message id repeats until the PMS counter resets).
        await enqueue(conn, "fleet", "fleet.maintenance.warning",
                      {"vehicle_id": row["id"], "plate": row["plate"], "branch": row["branch"],
                       "odometer_km": row["odometer_km"], "odometer_at_last_pms": row["odometer_at_last_pms"],
                       "since_pms_km": _since_pms(row)},
                      message_id=f"fleet.maintenance.warning:{row['id']}:{row['odometer_at_last_pms']}")
        return row
    if state_now != "DUE" or row["status"] not in ("AVAILABLE", "RESERVED"):
        return row
    new = await conn.fetchrow(
        f"""UPDATE fleet.vehicles SET status = 'MAINTENANCE', version = version + 1, updated_at = now()
            WHERE id = $1 RETURNING {VEHICLE_COLS}""", row["id"])
    await _audit(conn, "system", "vehicle.pms_blocked", str(row["id"]),
                 {"from": row["status"], "odometer_km": new["odometer_km"],
                  "odometer_at_last_pms": new["odometer_at_last_pms"]})
    await enqueue(conn, "fleet", "fleet.maintenance.due",
                  {"vehicle_id": new["id"], "plate": new["plate"], "branch": new["branch"],
                   "odometer_km": new["odometer_km"], "odometer_at_last_pms": new["odometer_at_last_pms"],
                   "since_pms_km": _since_pms(new)},
                  message_id=f"fleet.maintenance.due:{new['id']}:{new['odometer_at_last_pms']}")
    await _enqueue(conn, new)
    return new


async def _maintenance_body(conn, row) -> dict:
    recs = await conn.fetch(
        """SELECT id, kind, odometer_km, notes, recorded_by, performed_at FROM fleet.maintenance_records
           WHERE vehicle_id = $1 ORDER BY performed_at DESC, id DESC LIMIT 50""", row["id"])
    since = _since_pms(row)
    return {"vehicle_id": row["id"], "odometer_km": row["odometer_km"],
            "odometer_at_last_pms": row["odometer_at_last_pms"], "since_pms_km": since,
            "pms_status": pms_status(since), "next_pms_due_at_km": row["odometer_at_last_pms"] + PMS_INTERVAL_KM,
            "records": [dict(r) | {"performed_at": r["performed_at"].isoformat()} for r in recs]}


@app.get("/v1/vehicles")
async def list_vehicles(request: Request, branch: str | None = None, vehicle_class: str | None = None,
                        status: str | None = None):
    ident = identity(request)
    if not ident.internal and ident.role not in VEHICLE_READERS:
        return problem(403, "Forbidden")
    rows = await state["pool"].fetch(
        f"""SELECT {VEHICLE_COLS} FROM fleet.vehicles
            WHERE ($1::text IS NULL OR branch = $1) AND ($2::text IS NULL OR vehicle_class = $2)
              AND ($3::text IS NULL OR status = $3) ORDER BY id""", branch, vehicle_class, status)
    return {"items": [_public(r) for r in rows]}


@app.post("/v1/vehicles", status_code=201)
async def create_vehicle(body: VehicleIn, request: Request):
    ident = identity(request)
    if ident.role != "fleet_admin":
        return problem(403, "Forbidden")
    async with state["pool"].acquire() as conn:
        try:
            async with conn.transaction():
                row = await conn.fetchrow(
                    f"""INSERT INTO fleet.vehicles (plate, vehicle_class, branch, odometer_km, status)
                        VALUES ($1, $2, $3, $4, $5) RETURNING {VEHICLE_COLS}""",
                    body.plate, body.vehicle_class, body.branch, body.odometer_km, body.status)
                await _audit(conn, ident.user_id, "vehicle.create", str(row["id"]), body.model_dump())
                await _enqueue(conn, row)
        except asyncpg.exceptions.UniqueViolationError:
            return problem(409, "Plate already exists", plate=body.plate)
    state["relay"].kick()
    return _public(row)


@app.patch("/v1/vehicles/{vehicle_id}")
async def update_vehicle(vehicle_id: int, body: VehiclePatch, request: Request):
    """Move between branches, change status (incl. RETIRED), record the odometer."""
    ident = identity(request)
    if ident.role != "fleet_admin":
        return problem(403, "Forbidden")
    changes = body.model_dump(exclude_none=True)
    if not changes:
        return problem(422, "Nothing to change")
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            old = await conn.fetchrow(f"SELECT {VEHICLE_COLS} FROM fleet.vehicles WHERE id = $1 FOR UPDATE",
                                      vehicle_id)
            if old is None:
                return problem(404, "Vehicle not found")
            if "odometer_km" in changes and changes["odometer_km"] < old["odometer_km"]:
                return problem(422, "Odometer cannot go backwards", odometer_km=old["odometer_km"])
            new_odo = changes.get("odometer_km", old["odometer_km"])
            if (changes.get("status") in ("AVAILABLE", "RESERVED")
                    and pms_status(new_odo - old["odometer_at_last_pms"]) == "DUE"):
                return problem(409, "PMS due", "Record the preventive maintenance before putting this vehicle in service",
                               odometer_km=new_odo, odometer_at_last_pms=old["odometer_at_last_pms"])
            row = await conn.fetchrow(
                f"""UPDATE fleet.vehicles SET branch = coalesce($2, branch), status = coalesce($3, status),
                           odometer_km = coalesce($4, odometer_km), version = version + 1, updated_at = now()
                    WHERE id = $1 RETURNING {VEHICLE_COLS}""",
                vehicle_id, body.branch, body.status, body.odometer_km)
            await _audit(conn, ident.user_id, "vehicle.update", str(vehicle_id),
                         {"before": {k: old[k] for k in changes}, "after": changes})
            await _enqueue(conn, row)
            row = await _block_if_due(conn, row)
    state["relay"].kick()
    return _public(row)


@app.post("/internal/v1/vehicles/resync")
async def resync():
    """Republish every vehicle (repairs booking's read copy after a lost event). Not routed."""
    run = uuid.uuid4().hex[:12]   # a resync re-sends the same versions, so it needs its own ids
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            rows = await conn.fetch(f"SELECT {VEHICLE_COLS} FROM fleet.vehicles ORDER BY id")
            for r in rows:
                await _enqueue(conn, r, f":resync-{run}")
    state["relay"].kick()
    return {"published": len(rows)}


# ---- Maintenance (FR-MAINT-001/002, BR3) ----
@app.get("/v1/vehicles/{vehicle_id}/maintenance")
async def get_maintenance(vehicle_id: int, request: Request):
    ident = identity(request)
    if not ident.internal and ident.role not in VEHICLE_READERS:
        return problem(403, "Forbidden")
    async with state["pool"].acquire() as conn:
        row = await conn.fetchrow(f"SELECT {VEHICLE_COLS} FROM fleet.vehicles WHERE id = $1", vehicle_id)
        if row is None:
            return problem(404, "Vehicle not found")
        return await _maintenance_body(conn, row)


@app.post("/v1/vehicles/{vehicle_id}/maintenance", status_code=201)
async def record_maintenance(vehicle_id: int, body: MaintenanceIn, request: Request):
    """The service was done: kilometres since PMS restart from this odometer."""
    ident = identity(request)
    if ident.role != "fleet_admin":
        return problem(403, "Forbidden")
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            old = await conn.fetchrow(f"SELECT {VEHICLE_COLS} FROM fleet.vehicles WHERE id = $1 FOR UPDATE",
                                      vehicle_id)
            if old is None:
                return problem(404, "Vehicle not found")
            odo = old["odometer_km"] if body.odometer_km is None else body.odometer_km
            if odo < old["odometer_km"]:
                return problem(422, "Odometer cannot go backwards", odometer_km=old["odometer_km"])
            row = await conn.fetchrow(
                f"""UPDATE fleet.vehicles SET odometer_km = $2, odometer_at_last_pms = $2,
                           status = CASE WHEN status = 'MAINTENANCE' THEN 'AVAILABLE' ELSE status END,
                           version = version + 1, updated_at = now()
                    WHERE id = $1 RETURNING {VEHICLE_COLS}""", vehicle_id, odo)
            await conn.execute(
                """INSERT INTO fleet.maintenance_records (vehicle_id, odometer_km, notes, recorded_by)
                   VALUES ($1, $2, $3, $4)""", vehicle_id, odo, body.notes, ident.user_id)
            await _audit(conn, ident.user_id, "vehicle.pms_recorded", str(vehicle_id),
                         {"odometer_km": odo, "status_before": old["status"], "status_after": row["status"]})
            await _enqueue(conn, row)
            out = await _maintenance_body(conn, row)
    state["relay"].kick()
    return out


@app.get("/internal/v1/vehicles/{vehicle_id}")
async def internal_vehicle(vehicle_id: int, request: Request):
    """Service-to-service read incl. PMS fields. Not routed by the gateway; refuses user identities."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    row = await state["pool"].fetchrow(f"SELECT {VEHICLE_COLS} FROM fleet.vehicles WHERE id = $1", vehicle_id)
    if row is None:
        return problem(404, "Vehicle not found")
    return _public(row)


@app.post("/internal/v1/pms/sweep")
async def pms_sweep(request: Request):
    """Block every AVAILABLE/RESERVED vehicle whose PMS is DUE. Idempotent. Not routed."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    # Only vehicles near or past the limit can need blocking (coarse prefilter; rules.pms decides): the
    # hourly job must stay cheap however many vehicles there are.
    ids = [r["id"] for r in await state["pool"].fetch(
        """SELECT id FROM fleet.vehicles WHERE status IN ('AVAILABLE', 'RESERVED')
           AND odometer_km - odometer_at_last_pms >= $1 ORDER BY id""", PMS_PREFILTER_KM)]
    blocked = 0
    async with state["pool"].acquire() as conn:
        for vid in ids:
            async with conn.transaction():
                row = await conn.fetchrow(f"SELECT {VEHICLE_COLS} FROM fleet.vehicles WHERE id = $1 FOR UPDATE", vid)
                if row is not None and (await _block_if_due(conn, row))["version"] != row["version"]:
                    blocked += 1
    if blocked:
        state["relay"].kick()
    rows = await state["pool"].fetch(
        f"SELECT {VEHICLE_COLS} FROM fleet.vehicles WHERE odometer_km - odometer_at_last_pms >= $1", PMS_PREFILTER_KM)
    return {"blocked": blocked, "warning": sum(1 for r in rows if pms_status(_since_pms(r)) == "WARNING")}


# ---- Rental events (B4): rental -> fleet status, odometer, branch ----
_EVENT_TIME = {"released": "released_at", "overdue": "detected_at", "returned": "returned_at"}


def _when(value: str) -> datetime:
    t = datetime.fromisoformat(value)
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


async def _on_rental_event(payload: dict, routing_key: str) -> None:
    """Idempotent: an event not newer than the last applied one (rental_event_at) is ignored,
    so duplicates and reordering are harmless. Unknown vehicle: raise (retry, then DLQ)."""
    kind = routing_key.rsplit(".", 1)[-1]
    if kind not in _EVENT_TIME:
        raise ValueError(f"unexpected routing key {routing_key!r}")
    vid = int(payload["vehicle_id"])
    at = _when(payload[_EVENT_TIME[kind]])
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow(
                f"SELECT {VEHICLE_COLS}, rental_event_at FROM fleet.vehicles WHERE id = $1 FOR UPDATE", vid)
            if row is None:
                raise LookupError(f"vehicle {vid} not found")
            if row["rental_event_at"] is not None and at <= row["rental_event_at"]:
                log.info("rental event ignored (not newer)", extra={"vehicle_id": vid, "kind": kind})
                return
            status, odo, branch = row["status"], row["odometer_km"], row["branch"]
            if kind == "released":
                odo = max(odo, int(payload["odometer_km"]))
                if status in ("AVAILABLE", "RESERVED"):
                    status = "RENTED"
            elif kind == "overdue":
                if status == "RENTED":
                    status = "OVERDUE"
            else:
                odo = max(odo, int(payload["odometer_km"]))
                branch = payload.get("return_branch") or branch
                if status in ("RENTED", "OVERDUE"):
                    status = "AVAILABLE"
            changed = kind == "returned" or (status, odo, branch) != (row["status"], row["odometer_km"], row["branch"])
            new = await conn.fetchrow(
                f"""UPDATE fleet.vehicles SET status = $2, odometer_km = $3, branch = $4, rental_event_at = $5,
                           version = version + $6, updated_at = CASE WHEN $6 = 1 THEN now() ELSE updated_at END
                    WHERE id = $1 RETURNING {VEHICLE_COLS}""", vid, status, odo, branch, at, 1 if changed else 0)
            if changed:
                await _audit(conn, "system", f"vehicle.rental_{kind}", str(vid),
                             {"rental_id": payload.get("rental_id"),
                              "before": {"status": row["status"], "odometer_km": row["odometer_km"],
                                         "branch": row["branch"]},
                              "after": {"status": status, "odometer_km": odo, "branch": branch}})
                await _enqueue(conn, new)
                if kind == "returned":
                    await _block_if_due(conn, new)
    if changed:
        state["relay"].kick()
