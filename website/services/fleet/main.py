"""Fleet service (port 8006, D-25): branches, vehicle classes and the rate card.

Public reads: GET /v1/rates, GET /v1/branches. Booking calls GET /v1/rates on the internal
network when it quotes, so every price comes from this one card.
Vehicles (D-26): fleet.vehicles is the master. Every create/update bumps `version` and
writes `fleet.vehicle.upserted` (full row) to fleet.outbox in the same transaction (B3-4,
D-07); the relay publishes it; booking keeps its read
copy (same ids, used by the no_double_booking guard) in step and ignores older versions.
"""
import json
import uuid
from contextlib import asynccontextmanager
from typing import Literal

import asyncpg
from fastapi import FastAPI, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field

from rules.pricing import overdue_ladder
from shared.authz import BadIdentity, identity
from shared.common import create_pool, problem
from shared.events import EventBus
from shared.outbox import OutboxRelay, enqueue
from shared.logging import TraceLogMiddleware, setup_logging

Branch = Literal["QC", "MKT", "NAIA"]
VehicleClass = Literal["ECONOMY_SEDAN", "FAMILY_SUV", "PREMIUM_VAN"]
VehicleStatus = Literal["AVAILABLE", "RESERVED", "RENTED", "MAINTENANCE", "OVERDUE", "RETIRED"]
VEHICLE_READERS = {"branch_staff", "fleet_admin", "owner_admin"}
VEHICLE_COLS = "id, plate, vehicle_class, branch, status, odometer_km, version"


class VehicleIn(BaseModel):
    plate: str = Field(pattern=r"^[A-Z0-9-]{2,12}$")
    vehicle_class: VehicleClass
    branch: Branch
    odometer_km: int = Field(default=0, ge=0, le=2_000_000)
    status: VehicleStatus = "AVAILABLE"


class VehiclePatch(BaseModel):
    branch: Branch | None = None
    status: VehicleStatus | None = None
    odometer_km: int | None = Field(default=None, ge=0, le=2_000_000)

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
    yield
    await state["relay"].stop()
    await bus.close()
    await state["pool"].close()


app = FastAPI(title="YB Fleet", lifespan=lifespan)
app.add_middleware(TraceLogMiddleware)


@app.exception_handler(BadIdentity)
async def bad_identity(request: Request, exc: BadIdentity):
    return problem(401, "Unauthorised")


def _json(body) -> Response:
    return Response(json.dumps(body, separators=(",", ":")), media_type="application/json")


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/v1/rates")
async def rates():
    async with state["pool"].acquire() as conn:
        classes = await conn.fetch(
            """SELECT c.code, c.model, c.seats, c.transmissions, r.effective_from,
                      r.daily_rate, r.overdue_hourly_rate
               FROM fleet.vehicle_classes c
               JOIN LATERAL (SELECT effective_from, daily_rate, overdue_hourly_rate
                             FROM fleet.rate_card rc
                             WHERE rc.vehicle_class = c.code AND rc.effective_from <= current_date
                             ORDER BY effective_from DESC LIMIT 1) r ON true
               ORDER BY c.sort_order""")
        fees = await conn.fetch(
            """SELECT f.branch_a, f.branch_b, f.fee FROM fleet.dropoff_fees f
               JOIN fleet.branches a ON a.code = f.branch_a JOIN fleet.branches b ON b.code = f.branch_b
               ORDER BY least(a.sort_order, b.sort_order), greatest(a.sort_order, b.sort_order)""")
        order = {r["code"]: r["sort_order"] for r in await conn.fetch("SELECT code, sort_order FROM fleet.branches")}
    pairs = []
    for f in fees:  # list each pair once, in branch display order (QC, MKT, NAIA)
        a, b = sorted((f["branch_a"], f["branch_b"]), key=order.get)
        pairs.append({"from": a, "to": b, "fee": None if f["fee"] is None else float(f["fee"])})
    return _json({
        "effective_from": max(r["effective_from"] for r in classes).isoformat() if classes else None,
        "currency": "PHP",
        "classes": [{"vehicle_class": r["code"], "model": r["model"], "seats": r["seats"],
                     "transmissions": list(r["transmissions"]), "daily_rate": float(r["daily_rate"]),
                     "overdue_hourly_rate": float(r["overdue_hourly_rate"]),
                     "overdue_ladder": overdue_ladder(r["overdue_hourly_rate"])} for r in classes],
        "dropoff_fees": pairs,
    })


@app.get("/v1/branches")
async def branches():
    rows = await state["pool"].fetch(
        """SELECT code, name, address, district, hours, phone, lat, lng
           FROM fleet.branches ORDER BY sort_order""")
    return _json([dict(r) | {"lat": float(r["lat"]), "lng": float(r["lng"])} for r in rows])


# ---- Vehicles (FR-FLEET-001/002, D-26) ----
def _public(row) -> dict:
    return {k: row[k] for k in ("id", "plate", "vehicle_class", "branch", "status", "odometer_km")}


async def _audit(conn, actor: str, action: str, entity_id: str, details: dict) -> None:
    await conn.execute(
        """INSERT INTO fleet.audit_log (actor, action, entity, entity_id, details)
           VALUES ($1, $2, 'vehicle', $3, $4::jsonb)""", actor, action, entity_id, json.dumps(details))


async def _enqueue(conn, row, suffix: str = "") -> None:
    """Inside the caller's transaction (D-07). Booking applies only newer versions."""
    await enqueue(conn, "fleet", "fleet.vehicle.upserted", dict(row),
                  message_id=f"fleet.vehicle.upserted:{row['id']}:{row['version']}{suffix}")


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
            row = await conn.fetchrow(
                f"""UPDATE fleet.vehicles SET branch = coalesce($2, branch), status = coalesce($3, status),
                           odometer_km = coalesce($4, odometer_km), version = version + 1, updated_at = now()
                    WHERE id = $1 RETURNING {VEHICLE_COLS}""",
                vehicle_id, body.branch, body.status, body.odometer_km)
            await _audit(conn, ident.user_id, "vehicle.update", str(vehicle_id),
                         {"before": {k: old[k] for k in changes}, "after": changes})
            await _enqueue(conn, row)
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
