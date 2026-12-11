"""Billing service (port 8002).

Webhook integrity (BR5, FR-PAY-002, D-32):
  * X-Timestamp = Unix seconds; X-Signature = hex(HMAC-SHA256(WEBHOOK_SECRET,
    "<X-Timestamp>." + raw request body)). The signature is checked with a constant-time
    compare BEFORE the body is parsed, then the timestamp must be within +-300 s of now.
    Missing/bad signature or a stale timestamp -> 401. The timestamp is inside the signed
    bytes, so it cannot be swapped to replay an old body.
  * gatewayRef idempotency: billing.payments.gateway_ref is UNIQUE. The payment row is
    inserted with ON CONFLICT DO NOTHING inside the same transaction that marks the
    invoice PAID and writes billing.payment.confirmed to the outbox, so a duplicate
    webhook can never apply a second effect or publish a second event.

Money (FR-PAY-001/005/006, D-31): every amount is computed here. The invoice total is
re-priced from the fleet rate card (rules.pricing) and must equal what booking charged;
lines are append-only; a waiver is a negative WAIVER line (owner_admin, reason, audit).
A cancelled/expired booking voids an unpaid invoice and refunds a paid one; a payment
for a VOID invoice, a second payment for a PAID invoice and a payment with the wrong
amount are refunded automatically. Card data is never received or stored
(FR-PAY-007): only gatewayRef, provider, amount and status.

Events go through the transactional outbox (D-07, shared/outbox.py).
"""
import asyncio
import json
import logging
import os
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from decimal import Decimal
from math import ceil
from typing import Literal

import httpx
from fastapi import Depends, FastAPI, Request
from pydantic import BaseModel, Field, ValidationError, condecimal, field_validator, model_validator

from rules.overdue import hours_late_between, penalty_amount
from rules.pricing import build_quote, return_charges
from shared.internal_guard import InternalKeyMiddleware
from shared.internal_key import key_from_env
from shared.authz import BadIdentity, can_read, identity
from shared.audit_read import AuditQuery, read_audit
from shared import privacy
from shared.common import create_pool, problem
from shared.consume import consume_with_dlq
from shared.events import EventBus
from shared.logging import TraceLogMiddleware, outgoing_headers, setup_logging, trace_headers
from shared.outbox import OutboxRelay, enqueue
from shared.purge import PurgeLoop
from billing.purge import run_purge
from shared.webhooks import fresh, internal_api_key, valid_signature

setup_logging("billing")

log = logging.getLogger("billing")
state: dict = {}

CANCELLATION_FEE = Decimal("0")       # D-28/D-31: amount OPEN; refund = paid - fee
REFUND_RETRY_S = 10.0                 # re-ask the gateway for a refund still PENDING after this
REFUND_TICK_S = 5.0
WAIVABLE = ("PENALTY", "DROPOFF")     # fees only; the rental itself is never waived
Branch = Literal["QC", "MKT", "NAIA"]
VehicleClass = Literal["ECONOMY_SEDAN", "FAMILY_SUV", "PREMIUM_VAN"]
PUBLIC_DETAILS = ("from", "to", "hours_late")
Money = condecimal(gt=0, max_digits=10, decimal_places=2)   # numeric(10,2)


class FleetUnavailable(Exception):
    pass


class InvoiceIn(BaseModel):
    """Booking -> billing. `amount` is what booking charged; billing re-prices and compares."""
    reservation_id: uuid.UUID
    amount: Decimal = Field(gt=0)
    customer_id: str | None = Field(default=None, max_length=64)   # B1-4 ownership
    branch: Branch                                                  # pickup branch
    return_branch: Branch
    vehicle_class: VehicleClass
    start: datetime
    end: datetime

    @model_validator(mode="after")
    def check_range(self):
        if self.start.tzinfo is None or self.end.tzinfo is None or self.end <= self.start:
            raise ValueError("start/end need a timezone and end > start")
        return self


class WebhookIn(BaseModel):
    type: Literal["payment"] = "payment"
    gatewayRef: str = Field(min_length=1, max_length=128)
    invoice_id: uuid.UUID
    amount: Money
    provider: str = Field(default="GCASH", max_length=16)
    status: str


class RefundWebhookIn(BaseModel):
    type: Literal["refund"]
    refund_id: uuid.UUID
    refundRef: str = Field(min_length=1, max_length=128)
    gatewayRef: str = Field(min_length=1, max_length=128)
    invoice_id: uuid.UUID
    amount: Money
    status: str


class WaiverIn(BaseModel):
    line_id: int = Field(gt=0)
    reason: str = Field(min_length=5, max_length=500)

    @field_validator("reason")
    @classmethod
    def strip(cls, v: str) -> str:
        v = v.strip()
        if len(v) < 5:
            raise ValueError("reason needs at least 5 characters")
        return v


class PenaltyIn(BaseModel):
    """Internal (B4 return flow): billing computes the penalty itself (BR2, FR-PAY-004)."""
    code: Literal["PENALTY"]
    hours_late: float = Field(gt=0, le=24 * 365)


# ---- helpers ---------------------------------------------------------------------------
def _money(v) -> float | None:
    return None if v is None else float(v)


async def _audit(conn, actor: str, action: str, entity_id: str, details: dict) -> None:
    await conn.execute(
        """INSERT INTO billing.audit_log (actor, action, entity, entity_id, details)
           VALUES ($1, $2, 'invoice', $3, $4::jsonb)""", actor, action, entity_id, json.dumps(details, default=str))


async def _rate_card() -> dict:
    """Fresh rate card from fleet (D-25); never cached for money."""
    try:
        r = await state["fleet"].get("/v1/rates", headers=outgoing_headers())
        r.raise_for_status()
        body = r.json()
    except (httpx.HTTPError, ValueError) as exc:
        log.error("fleet rate card unavailable: %s", exc)
        raise FleetUnavailable() from exc
    return {"daily": {(x["branch"], c["vehicle_class"]): Decimal(str(x["daily_rate"]))
                      for c in body["classes"] for x in c["rates"]},
            "hourly": {(x["branch"], c["vehicle_class"]): Decimal(str(x["overdue_hourly_rate"]))
                       for c in body["classes"] for x in c["rates"]},
            "fees": {frozenset((f["from"], f["to"])): None if f["fee"] is None else Decimal(str(f["fee"]))
                     for f in body["dropoff_fees"]}}


async def _recompute_total(conn, invoice_id) -> Decimal:
    """Invoice amount = sum of its charged lines (NULL lines are not charged)."""
    total = await conn.fetchval(
        "SELECT coalesce(sum(amount), 0) FROM billing.invoice_lines WHERE invoice_id = $1", invoice_id)
    await conn.execute("UPDATE billing.invoices SET amount = $2 WHERE id = $1", invoice_id, total)
    return total


async def _view(conn, inv, staff: bool) -> dict:
    lines = await conn.fetch(
        """SELECT id, code, quantity, unit_amount, amount, details, waives_line_id
           FROM billing.invoice_lines WHERE invoice_id = $1 ORDER BY id""", inv["id"])
    pays = await conn.fetch(
        "SELECT gateway_ref, amount, provider, received_at FROM billing.payments WHERE invoice_id = $1 ORDER BY id",
        inv["id"])
    refunds = await conn.fetch(
        """SELECT id, amount, reason, status, requested_at, completed_at
           FROM billing.refunds WHERE invoice_id = $1 ORDER BY requested_at""", inv["id"])
    out_lines = []
    for ln in lines:
        details = json.loads(ln["details"])
        keep = PUBLIC_DETAILS + (("reason",) if staff else ())
        item = {"id": ln["id"], "code": ln["code"], "quantity": ln["quantity"],
                "unit_amount": _money(ln["unit_amount"]), "amount": _money(ln["amount"])}
        item |= {k: details[k] for k in keep if k in details}
        if ln["waives_line_id"] is not None:
            item["waives_line_id"] = ln["waives_line_id"]
        out_lines.append(item)
    return {"invoice_id": str(inv["id"]), "reservation_id": str(inv["reservation_id"]), "currency": "PHP",
            "kind": inv["kind"], "amount": float(inv["amount"]), "status": inv["status"], "paid_at": inv["paid_at"],
            "voided_at": inv["voided_at"], "void_reason": inv["void_reason"], "lines": out_lines,
            "payments": [dict(p) | {"amount": float(p["amount"])} for p in pays],
            "refunds": [{"id": str(r["id"]), "amount": float(r["amount"]), "reason": r["reason"],
                         "status": r["status"], "requested_at": r["requested_at"],
                         "completed_at": r["completed_at"]} for r in refunds]}


async def _request_refund(conn, invoice_id, gateway_ref: str, amount: Decimal, reason: str) -> bool:
    """One refund row per payment (UNIQUE payment_gateway_ref). Returns True if created."""
    if amount <= 0:
        return False
    rid = await conn.fetchval(
        """INSERT INTO billing.refunds (invoice_id, payment_gateway_ref, amount, reason)
           VALUES ($1, $2, $3, $4) ON CONFLICT (payment_gateway_ref) DO NOTHING RETURNING id""",
        invoice_id, gateway_ref, amount, reason)
    if rid is not None:
        await _audit(conn, "system", "refund.request", str(invoice_id),
                     {"refund_id": str(rid), "gatewayRef": gateway_ref, "amount": str(amount), "reason": reason})
    return rid is not None


async def _refund_all(conn, invoice_id, reason: str) -> int:
    """Refund every payment of the invoice that has no refund yet (minus the cancellation
    fee for a customer cancel; the fee is 0 and OPEN, D-31)."""
    pays = await conn.fetch(
        """SELECT p.gateway_ref, p.amount FROM billing.payments p
           WHERE p.invoice_id = $1
             AND NOT EXISTS (SELECT 1 FROM billing.refunds r WHERE r.payment_gateway_ref = p.gateway_ref)
           ORDER BY p.id""", invoice_id)
    fee_left = CANCELLATION_FEE if reason == "CANCELLED" else Decimal(0)
    created = 0
    for p in pays:
        keep = min(fee_left, Decimal(p["amount"]))
        fee_left -= keep
        created += await _request_refund(conn, invoice_id, p["gateway_ref"], Decimal(p["amount"]) - keep, reason)
    return created


def _gw_auth() -> dict:
    """Server-to-server key for the mock gateway's /v1 API (derived from the shared secret)."""
    return {"Authorization": "Bearer " + internal_api_key(state["secret"])}


def _kick_refunds() -> None:
    state["refund_wake"].set()


# ---- refunds: ask the gateway, retry until its signed webhook confirms -----------------
async def refund_pass() -> int:
    rows = await state["pool"].fetch(
        """UPDATE billing.refunds SET attempts = attempts + 1, last_attempt_at = now()
           WHERE id IN (SELECT id FROM billing.refunds
                        WHERE status = 'PENDING'
                          AND (last_attempt_at IS NULL OR last_attempt_at < now() - make_interval(secs => $1))
                        ORDER BY requested_at LIMIT 20 FOR UPDATE SKIP LOCKED)
           RETURNING id, invoice_id, payment_gateway_ref, amount""", REFUND_RETRY_S)
    for r in rows:
        try:
            resp = await state["gw"].post("/v1/refunds", headers=trace_headers() | _gw_auth(), json={
                "refund_id": str(r["id"]), "gatewayRef": r["payment_gateway_ref"],
                "invoice_id": str(r["invoice_id"]), "amount": str(r["amount"])})
            if resp.status_code >= 300:
                log.error("gateway refused refund", extra={"refund_id": str(r["id"]), "status": resp.status_code})
        except httpx.HTTPError as exc:
            log.error("refund call failed: %s", exc, extra={"refund_id": str(r["id"])})
    return len(rows)


async def _refund_worker() -> None:
    while True:
        state["refund_wake"].clear()
        try:
            await refund_pass()
        except Exception:
            log.exception("refund pass failed")
        try:
            await asyncio.wait_for(state["refund_wake"].wait(), REFUND_TICK_S)
        except asyncio.TimeoutError:
            pass


# ---- booking.cancelled / booking.expired -> void or refund ---------------------------
async def on_booking_closed(evt: dict, routing_key: str) -> None:
    """B6-7a: runs under consume_with_dlq (raises -> retries -> billing.booking.q.dlq; a malformed event
    is parked there too instead of being dropped). `routing_key` is the original one (kept across retries
    and replay), so booking.expired stays HOLD_EXPIRED. close_invoice is idempotent by state."""
    reservation_id = uuid.UUID(evt["reservation_id"])
    reason = "HOLD_EXPIRED" if routing_key == "booking.expired" else "CANCELLED"
    created = await close_invoice(reservation_id, reason)
    if created:
        _kick_refunds()


async def on_customer_deleted(payload: dict, routing_key: str) -> None:
    """B7-6c (RA 10173): customer.deletion.requested -> invoices of that customer carry the placeholder id.
    Only the owner column changes: amounts, lines, payments and refunds are never touched. Idempotent. app.customer_id
    is NOT set (the RESTRICTIVE scope policy would refuse the placeholder)."""
    cid = privacy.deletion_event_customer(payload)
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            n = int((await conn.execute("UPDATE billing.invoices SET customer_id = $2 WHERE customer_id = $1",
                                        cid, privacy.DELETED_CUSTOMER_ID)).split()[-1])
            if n > 0:
                await _audit(conn, "system", privacy.AUDIT_ACTION, cid, {"rows": n, "message_id": payload.get("event_id")})


async def close_invoice(reservation_id: uuid.UUID, reason: str) -> int:
    """Idempotent by state: PENDING -> VOID; PAID -> refunds; VOID/REFUNDED -> nothing new.
    Returns the number of refunds created."""
    created = 0
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            inv = await conn.fetchrow(
                """SELECT id, reservation_id, status, customer_id FROM billing.invoices
                   WHERE reservation_id = $1 AND kind = 'RESERVATION' FOR UPDATE""",
                reservation_id)
            if inv is None:
                log.warning("no invoice for closed reservation", extra={"reservation_id": str(reservation_id)})
                return 0
            if inv["status"] == "PENDING":
                await conn.execute(
                    "UPDATE billing.invoices SET status = 'VOID', voided_at = now(), void_reason = $2 WHERE id = $1",
                    inv["id"], reason)
                await _audit(conn, "system", "invoice.void", str(inv["id"]), {"reason": reason})
                await enqueue(conn, "billing", "billing.invoice.voided",
                              {"invoice_id": str(inv["id"]), "reservation_id": str(reservation_id),
                               "customer_id": inv["customer_id"], "reason": reason},
                              message_id=f"billing.invoice.voided:{inv['id']}")
                created = await _refund_all(conn, inv["id"], "INVOICE_VOID")   # e.g. a mismatched payment
            elif inv["status"] == "PAID":
                created = await _refund_all(conn, inv["id"], reason)
    state["relay"].kick()
    return created


# ---- app -------------------------------------------------------------------------------
@asynccontextmanager
async def lifespan(app: FastAPI):
    state["pool"] = await create_pool()
    state["secret"] = os.environ["WEBHOOK_SECRET"].encode()
    state["fleet"] = httpx.AsyncClient(base_url=os.environ["FLEET_URL"], timeout=5.0)
    state["gw"] = httpx.AsyncClient(base_url=os.environ["MOCK_GATEWAY_URL"], timeout=5.0)
    state["refund_wake"] = asyncio.Event()
    bus = EventBus()
    await bus.connect()
    state["bus"] = bus
    state["relay"] = OutboxRelay(state["pool"], bus, "billing")
    state["relay"].start()
    # B6-7a: same queue, same (no) arguments as before; the DLQ is a separate queue fed by republish.
    await consume_with_dlq(bus, "billing.booking.q", ["booking.cancelled", "booking.expired"], on_booking_closed)
    await consume_with_dlq(bus, "billing.customer.q", [privacy.QUEUE_BINDING], on_customer_deleted)
    worker = asyncio.create_task(_refund_worker())
    purge_loop = PurgeLoop(lambda: run_purge(state["pool"]))   # B7X-3: dry-run unless RETENTION_PURGE_DRY_RUN=false
    purge_loop.start()
    yield
    await purge_loop.stop()
    worker.cancel()
    await state["relay"].stop()
    await state["fleet"].aclose()
    await state["gw"].aclose()
    await bus.close()
    await state["pool"].close()


app = FastAPI(title="YB Billing", lifespan=lifespan)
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


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/internal/v1/audit")
async def internal_audit(request: Request, q: AuditQuery = Depends()):
    """B6-5: this service's audit rows for the audit viewer. Service-internal only: any identity -> 403."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    return await read_audit(state["pool"], "billing", q)


# ---- B7-6: privacy export and summary (service-internal; read-only) ----------------------------------------------
@app.get("/internal/v1/customers/{customer_id}/privacy-export")
async def privacy_export(customer_id: uuid.UUID, request: Request):
    """B7-6a: this customer's invoices with lines, payments and refunds for the data export (at most 1000 invoices,
    newest first). Internal only: any identity headers -> 403. No gateway reference, provider or staff ids."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    cid = str(customer_id)
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            await conn.execute("SELECT set_config('app.customer_id', $1, true)", cid)     # RLS as a second guard
            invs = await conn.fetch(
                """SELECT id, reservation_id, kind, amount, status, created_at, paid_at FROM billing.invoices
                   WHERE customer_id = $1 ORDER BY created_at DESC LIMIT $2""", cid, privacy.FETCH_LIMIT)
            kept, cut = privacy.cap(invs)
            ids = [r["id"] for r in kept]
            lines = await conn.fetch("SELECT invoice_id, code, amount FROM billing.invoice_lines "
                                     "WHERE invoice_id = ANY($1::uuid[]) ORDER BY id", ids)
            pays = await conn.fetch("SELECT invoice_id, amount, received_at FROM billing.payments "
                                    "WHERE invoice_id = ANY($1::uuid[]) ORDER BY id", ids)
            refs = await conn.fetch("SELECT invoice_id, amount, status, requested_at, completed_at FROM billing.refunds "
                                    "WHERE invoice_id = ANY($1::uuid[]) ORDER BY requested_at", ids)

    def of(rows, inv, fields):
        return [{f: (float(r[f]) if f == "amount" and r[f] is not None else r[f]) for f in fields}
                for r in rows if r["invoice_id"] == inv]
    return {"invoices": [{"id": str(i["id"]), "reservation_id": str(i["reservation_id"]), "kind": i["kind"],
                          "amount": float(i["amount"]), "status": i["status"], "created_at": i["created_at"],
                          "paid_at": i["paid_at"],
                          "lines": of(lines, i["id"], ("code", "amount")),
                          "payments": of(pays, i["id"], ("amount", "received_at")),
                          "refunds": of(refs, i["id"], ("amount", "status", "requested_at", "completed_at"))}
                         for i in kept],
            "truncated": {"invoices": cut}}


@app.get("/internal/v1/customers/{customer_id}/privacy-summary")
async def privacy_summary(customer_id: uuid.UUID, request: Request):
    """B7-6b refusal check: open = invoices still PENDING plus refunds still PENDING on this customer's invoices."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    cid = str(customer_id)
    inv = await state["pool"].fetchval(
        "SELECT count(*) FROM billing.invoices WHERE customer_id = $1 AND status = 'PENDING'", cid)
    ref = await state["pool"].fetchval(
        "SELECT count(*) FROM billing.refunds f JOIN billing.invoices i ON i.id = f.invoice_id "
        "WHERE i.customer_id = $1 AND f.status = 'PENDING'", cid)
    return {"open": int(inv) + int(ref)}


@app.get("/internal/v1/ping")
async def ping():
    """Used by TC-11: one DB round trip, like a minimal real internal call."""
    await state["pool"].fetchval("SELECT 1")
    return {"pong": True}


@app.get("/internal/v1/invoices/{invoice_id}/status")
async def invoice_status(invoice_id: uuid.UUID, request: Request):
    """B6-7b (D-43): read-only, for rental's return_reminder job. Billing is the source of truth for
    whether a RETURN invoice is still payable. No customer data, no lines."""
    if not identity(request).internal:
        return problem(403, "Forbidden")      # service-to-service only, like the other /internal routes
    inv = await state["pool"].fetchrow("SELECT status, kind, amount FROM billing.invoices WHERE id = $1", invoice_id)
    if inv is None:
        return problem(404, "Invoice not found")
    return {"status": inv["status"], "kind": inv["kind"], "amount": float(inv["amount"])}


@app.post("/internal/v1/invoices", status_code=201)
async def create_invoice(body: InvoiceIn):
    """Booking -> billing. Billing re-prices the booking itself and refuses a different amount."""
    card = await _rate_card()
    try:
        total, quote = build_quote(daily_rate=card["daily"][(body.branch, body.vehicle_class)], pickup=body.branch,
                                   return_branch=body.return_branch, start=body.start, end=body.end,
                                   fees=card["fees"])
    except (KeyError, ValueError) as exc:
        return problem(422, "Cannot price this booking", str(exc))
    if total != body.amount:
        log.error("invoice amount mismatch", extra={"reservation_id": str(body.reservation_id),
                                                    "sent": str(body.amount), "computed": str(total)})
        return problem(422, "Amount mismatch", f"booking sent {body.amount}, billing computed {total}")
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            row = await conn.fetchrow(
                """INSERT INTO billing.invoices (reservation_id, amount, customer_id, branch)
                   VALUES ($1, $2, $3, $4) ON CONFLICT (reservation_id, kind) DO NOTHING
                   RETURNING id, reservation_id, amount, status""",
                body.reservation_id, total, body.customer_id, body.branch)
            if row is None:   # same reservation again: return the existing invoice unchanged
                row = await conn.fetchrow(
                    """SELECT id, reservation_id, amount, status FROM billing.invoices
                       WHERE reservation_id = $1 AND kind = 'RESERVATION'""",
                    body.reservation_id)
            else:
                for ln in quote["lines"]:
                    details = {k: ln[k] for k in ("from", "to") if k in ln}
                    if ln["code"] == "RENTAL":
                        details["vehicle_class"] = body.vehicle_class
                    await conn.execute(
                        """INSERT INTO billing.invoice_lines (invoice_id, code, quantity, unit_amount, amount, details)
                           VALUES ($1, $2, $3, $4, $5, $6::jsonb)""",
                        row["id"], ln["code"], ln.get("quantity", 1),
                        None if ln.get("unit_amount") is None else Decimal(str(ln["unit_amount"])),
                        None if ln["amount"] is None else Decimal(str(ln["amount"])), json.dumps(details))
                if await _recompute_total(conn, row["id"]) != total:   # total = sum of its lines
                    raise RuntimeError("invoice total differs from its lines")
                await _audit(conn, "system", "invoice.create", str(row["id"]),
                             {"reservation_id": str(body.reservation_id), "amount": str(total)})
    return {"invoice_id": str(row["id"]), "reservation_id": str(row["reservation_id"]),
            "amount": float(row["amount"]), "status": row["status"]}


async def _rental_line(conn, invoice_id):
    return await conn.fetchrow(
        "SELECT id, details FROM billing.invoice_lines WHERE invoice_id = $1 AND code = 'RENTAL'", invoice_id)


@app.post("/internal/v1/invoices/{invoice_id}/lines", status_code=201)
async def add_penalty_line(invoice_id: uuid.UUID, body: PenaltyIn):
    """B4 return flow: overdue penalty (BR2) computed here from the invoice's vehicle class.
    B3 allows it on a PENDING invoice only; settling fees after payment is decided in B4."""
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            inv = await conn.fetchrow("SELECT * FROM billing.invoices WHERE id = $1 FOR UPDATE", invoice_id)
            if inv is None:
                return problem(404, "Invoice not found")
            if inv["status"] != "PENDING":
                return problem(409, "Invoice not open", invoice_status=inv["status"])
            rental = await _rental_line(conn, invoice_id)
            if rental is None:
                return problem(409, "Invoice has no lines", "Created before B3; it cannot take new lines")
            vclass = json.loads(rental["details"]).get("vehicle_class")
            hourly = (await _rate_card())["hourly"].get((inv["branch"], vclass))   # B4/B7: the invoice's (pickup) branch
            if hourly is None:
                return problem(422, "Unknown vehicle class", str(vclass))
            amount = penalty_amount(body.hours_late, hourly)
            await conn.execute(
                """INSERT INTO billing.invoice_lines (invoice_id, code, quantity, unit_amount, amount, details)
                   VALUES ($1, 'PENALTY', $2, $3, $4, $5::jsonb)""",
                invoice_id, ceil(body.hours_late), hourly, amount,
                json.dumps({"hours_late": body.hours_late}))
            total = await _recompute_total(conn, invoice_id)
            await _audit(conn, "system", "invoice.penalty", str(invoice_id),
                         {"hours_late": body.hours_late, "amount": str(amount), "total": str(total)})
            inv = await conn.fetchrow("SELECT * FROM billing.invoices WHERE id = $1", invoice_id)
            return await _view(conn, inv, staff=True)


class ReturnInvoiceIn(BaseModel):
    """Rental -> billing at return (D-33). Times and branches only: billing computes every amount."""
    reservation_id: uuid.UUID
    rental_id: uuid.UUID
    end_at: datetime            # the (possibly extended) agreed end time
    returned_at: datetime       # the rental service's own clock at return
    pickup_branch: Branch
    planned_return_branch: Branch
    return_branch: Branch

    @model_validator(mode="after")
    def check_tz(self):
        if self.end_at.tzinfo is None or self.returned_at.tzinfo is None:
            raise ValueError("end_at and returned_at need a timezone")
        return self


@app.post("/internal/v1/return-invoices", status_code=201)
async def create_return_invoice(body: ReturnInvoiceIn, request: Request):
    """FR-RENT-002 / FR-PAY-004 / D-33: penalty and drop-off extra found at return go on a second
    invoice (kind RETURN), so the paid booking invoice never changes. Nothing due -> no invoice.
    Idempotent per reservation: a repeated call returns the same invoice."""
    if not identity(request).internal:
        return problem(403, "Forbidden")      # service-to-service only, like the other /internal routes
    hours = hours_late_between(body.end_at, body.returned_at)
    if hours > 24 * 365:
        return problem(422, "Implausible lateness", f"{hours} hours")
    card = await _rate_card()
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            base = await conn.fetchrow(
                """SELECT * FROM billing.invoices WHERE reservation_id = $1 AND kind = 'RESERVATION'
                   FOR UPDATE""", body.reservation_id)
            if base is None:
                return problem(409, "No booking invoice", "The reservation has no invoice to settle against")
            rental = await _rental_line(conn, base["id"])
            if rental is None:
                return problem(409, "Invoice has no lines", "Created before B3; it cannot be settled at return")
            vclass = json.loads(rental["details"]).get("vehicle_class")
            key = (base["branch"], vclass)           # B7: the pickup branch stored on the invoice
            if key not in card["hourly"]:
                return problem(422, "Unknown vehicle class", str(vclass))
            charged = await conn.fetchval(
                "SELECT coalesce(sum(amount), 0) FROM billing.invoice_lines WHERE invoice_id = $1 AND code = 'DROPOFF'",
                base["id"])
            booked_fee_set = await conn.fetchval(     # B7X-1: the booking invoice charged a real (non-NULL) fee
                "SELECT EXISTS (SELECT 1 FROM billing.invoice_lines WHERE invoice_id = $1 AND code = 'DROPOFF' "
                "AND amount IS NOT NULL)", base["id"])
            try:
                res = return_charges(pickup=body.pickup_branch, planned_return=body.planned_return_branch,
                                     actual_return=body.return_branch, fees=card["fees"],
                                     dropoff_already_charged=Decimal(charged), hours_late=hours,
                                     hourly_rate=card["hourly"][key], booked_fee_set=bool(booked_fee_set))
            except ValueError as exc:
                return problem(422, "Cannot price this return", str(exc))
            existing = await conn.fetchrow(
                "SELECT * FROM billing.invoices WHERE reservation_id = $1 AND kind = 'RETURN'", body.reservation_id)
            if existing is not None:      # same return again: the same invoice (pending flag re-derived)
                recorded = await conn.fetchval(
                    "SELECT quantity FROM billing.invoice_lines WHERE invoice_id = $1 AND code = 'PENALTY'",
                    existing["id"])
                return await _return_view(conn, existing, recorded or 0, res["dropoff_pending"])
            if not res["lines"]:
                return {"invoice_id": None, "amount": 0.0, "status": None, "hours_late": hours,
                        "dropoff_pending": res["dropoff_pending"], "lines": []}
            inv = await conn.fetchrow(
                """INSERT INTO billing.invoices (reservation_id, amount, customer_id, branch, kind, rental_id)
                   VALUES ($1, $2, $3, $4, 'RETURN', $5) RETURNING *""",
                body.reservation_id, res["total"], base["customer_id"], base["branch"], body.rental_id)
            for ln in res["lines"]:
                details = {k: ln[k] for k in ("from", "to", "hours_late") if k in ln}
                await conn.execute(
                    """INSERT INTO billing.invoice_lines (invoice_id, code, quantity, unit_amount, amount, details)
                       VALUES ($1, $2, $3, $4, $5, $6::jsonb)""",
                    inv["id"], ln["code"], ln["quantity"], ln["unit_amount"], ln["amount"], json.dumps(details))
            if await _recompute_total(conn, inv["id"]) != res["total"]:
                raise RuntimeError("return invoice total differs from its lines")
            await _audit(conn, "system", "invoice.return_create", str(inv["id"]),
                         {"reservation_id": str(body.reservation_id), "rental_id": str(body.rental_id),
                          "hours_late": hours, "amount": str(res["total"]), "return_branch": body.return_branch})
            inv = await conn.fetchrow("SELECT * FROM billing.invoices WHERE id = $1", inv["id"])
            return await _return_view(conn, inv, hours, res["dropoff_pending"])


async def _return_view(conn, inv, hours: int, pending: bool | None) -> dict:
    view = await _view(conn, inv, staff=True)
    return {"invoice_id": view["invoice_id"], "amount": view["amount"], "status": view["status"],
            "hours_late": hours, "dropoff_pending": pending, "lines": view["lines"]}


@app.get("/v1/invoices/{invoice_id}")
async def get_invoice(invoice_id: uuid.UUID, request: Request):
    ident = identity(request)
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            # Customers: RLS limits the read to their own invoices (SET LOCAL app.customer_id).
            await conn.execute("SELECT set_config('app.customer_id', $1, true)",
                               ident.user_id if ident.is_customer else "")
            inv = await conn.fetchrow("SELECT * FROM billing.invoices WHERE id = $1", invoice_id)
        if inv is None or not can_read(ident, inv["customer_id"], inv["branch"]):
            return problem(404, "Invoice not found")   # not found and not allowed look the same
        return await _view(conn, inv, staff=not ident.is_customer)


@app.post("/v1/invoices/{invoice_id}/checkout")
async def checkout(invoice_id: uuid.UUID, request: Request):
    """FR-PAY-001: start a gateway checkout for the customer's own PENDING invoice.
    The amount sent to the gateway is the invoice amount from this database."""
    ident = identity(request)
    if not ident.is_customer:
        return problem(403, "Forbidden")
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            await conn.execute("SELECT set_config('app.customer_id', $1, true)", ident.user_id)
            inv = await conn.fetchrow("SELECT * FROM billing.invoices WHERE id = $1", invoice_id)
    if inv is None or inv["customer_id"] != ident.user_id:
        return problem(404, "Invoice not found")
    if inv["status"] != "PENDING" or inv["amount"] <= 0:
        return problem(409, "Invoice cannot be paid", f"The invoice is {inv['status']}",
                       invoice_status=inv["status"])
    try:
        r = await state["gw"].post("/v1/checkout-sessions", headers=trace_headers() | _gw_auth(), json={
            "invoice_id": str(inv["id"]), "reservation_id": str(inv["reservation_id"]),
            "amount": str(inv["amount"]), "currency": "PHP"})
        r.raise_for_status()
        session = r.json()
    except (httpx.HTTPError, ValueError) as exc:
        log.error("checkout session failed: %s", exc)
        return problem(502, "Payment provider unavailable", "Try again in a moment")
    return {"checkout_url": session["checkout_url"], "expires_at": session["expires_at"],
            "invoice_id": str(inv["id"]), "amount": float(inv["amount"]), "currency": "PHP"}


@app.post("/v1/invoices/{invoice_id}/waivers")
async def waive_line(invoice_id: uuid.UUID, body: WaiverIn, request: Request):
    """FR-PAY-005: owner_admin waives one fee line (whole line), with a reason; audited.
    The waived amount is the line's own amount: the browser never sends an amount."""
    ident = identity(request)
    if ident.role != "owner_admin":
        return problem(403, "Forbidden")
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            inv = await conn.fetchrow("SELECT * FROM billing.invoices WHERE id = $1 FOR UPDATE", invoice_id)
            if inv is None:
                return problem(404, "Invoice not found")
            if inv["status"] != "PENDING":
                return problem(409, "Invoice not open", "Only an unpaid invoice can be changed",
                               invoice_status=inv["status"])
            line = await conn.fetchrow(
                "SELECT id, code, amount FROM billing.invoice_lines WHERE id = $1 AND invoice_id = $2",
                body.line_id, invoice_id)
            if line is None:
                return problem(404, "Line not found")
            if line["code"] not in WAIVABLE:
                return problem(422, "Line cannot be waived", "Only fee lines (PENALTY, DROPOFF) can be waived")
            if line["amount"] is None or line["amount"] <= 0:
                return problem(422, "Nothing to waive", "This line has no amount")
            if await conn.fetchval("SELECT 1 FROM billing.invoice_lines WHERE waives_line_id = $1", line["id"]):
                return problem(409, "Line already waived", line_id=line["id"])
            before = inv["amount"]
            await conn.execute(
                """INSERT INTO billing.invoice_lines (invoice_id, code, amount, details, waives_line_id, created_by)
                   VALUES ($1, 'WAIVER', $2, $3::jsonb, $4, $5)""",
                invoice_id, -line["amount"], json.dumps({"reason": body.reason}), line["id"], ident.user_id)
            total = await _recompute_total(conn, invoice_id)
            await _audit(conn, ident.user_id, "invoice.waiver", str(invoice_id),
                         {"line_id": line["id"], "line_code": line["code"], "amount": str(line["amount"]),
                          "reason": body.reason, "total_before": str(before), "total_after": str(total)})
            if total == 0 and inv["kind"] == "RETURN":
                # Everything on a return invoice was waived: nothing to pay (checkout refuses 0), so close it.
                await conn.execute(
                    """UPDATE billing.invoices SET status = 'VOID', voided_at = now(), void_reason = 'FULLY_WAIVED'
                       WHERE id = $1""", invoice_id)
                await _audit(conn, ident.user_id, "invoice.void", str(invoice_id), {"reason": "FULLY_WAIVED"})
            inv = await conn.fetchrow("SELECT * FROM billing.invoices WHERE id = $1", invoice_id)
            return await _view(conn, inv, staff=True)


# ---- webhooks --------------------------------------------------------------------------
@app.post("/v1/webhooks/payments")
async def payment_webhook(request: Request):
    raw = await request.body()
    ts = request.headers.get("X-Timestamp")
    if not valid_signature(state["secret"], raw, ts, request.headers.get("X-Signature")):
        log.warning("webhook rejected: bad signature")
        return problem(401, "Invalid signature", "X-Signature does not match X-Timestamp and the body")
    if not fresh(ts):
        log.warning("webhook rejected: timestamp outside the replay window")
        return problem(401, "Stale webhook", "X-Timestamp is outside the 5-minute window")
    try:
        kind = json.loads(raw).get("type", "payment")
        if kind == "refund":
            return await _refund_webhook(RefundWebhookIn.model_validate_json(raw))
        evt = WebhookIn.model_validate_json(raw)
    except (ValidationError, ValueError, AttributeError) as exc:
        detail = str(exc.errors(include_url=False)) if isinstance(exc, ValidationError) else "Body is not a JSON object"
        return problem(400, "Invalid webhook body", detail)
    if evt.status != "SUCCESS":
        return {"accepted": True, "ignored": f"status {evt.status}"}

    mismatch = refund = False
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            inv = await conn.fetchrow(
                "SELECT id, reservation_id, amount, status, customer_id, kind FROM billing.invoices WHERE id = $1 FOR UPDATE",
                evt.invoice_id)
            if inv is None:
                return problem(404, "Invoice not found")
            inserted = await conn.fetchval(
                """INSERT INTO billing.payments (invoice_id, gateway_ref, amount, provider)
                   VALUES ($1, $2, $3, $4) ON CONFLICT (gateway_ref) DO NOTHING RETURNING id""",
                evt.invoice_id, evt.gatewayRef, evt.amount, evt.provider)
            if inserted is None:
                return {"accepted": True, "duplicate": True, "gatewayRef": evt.gatewayRef}
            await _audit(conn, "gateway", "payment.received", str(inv["id"]),
                         {"gatewayRef": evt.gatewayRef, "amount": str(evt.amount), "provider": evt.provider})
            if inv["status"] in ("VOID", "REFUNDED"):
                # Paid after the booking was cancelled or the hold expired (D-31): refund it.
                refund = await _request_refund(conn, inv["id"], evt.gatewayRef, evt.amount, "INVOICE_VOID")
                result = {"accepted": True, "duplicate": False, "gatewayRef": evt.gatewayRef,
                          "invoice_status": inv["status"], "refund": "PENDING"}
            elif inv["status"] == "PAID":
                # A second payment (other gatewayRef) for a paid invoice: keep the record,
                # no state change or second event, and give the money back.
                refund = await _request_refund(conn, inv["id"], evt.gatewayRef, evt.amount, "DUPLICATE_PAYMENT")
                result = {"accepted": True, "duplicate": False, "already_paid": True,
                          "gatewayRef": evt.gatewayRef, "refund": "PENDING"}
            elif Decimal(inv["amount"]) != evt.amount:
                # Wrong amount: the payment row is kept for audit, the invoice stays
                # PENDING and the money goes back.
                mismatch = True
                refund = await _request_refund(conn, inv["id"], evt.gatewayRef, evt.amount, "AMOUNT_MISMATCH")
            else:
                await conn.execute(
                    "UPDATE billing.invoices SET status = 'PAID', paid_at = now() WHERE id = $1", evt.invoice_id)
                await enqueue(conn, "billing", "billing.payment.confirmed",
                              {"invoice_id": str(evt.invoice_id), "reservation_id": str(inv["reservation_id"]),
                               "customer_id": inv["customer_id"], "amount": float(evt.amount),
                               "kind": inv["kind"], "provider": evt.provider, "gatewayRef": evt.gatewayRef,
                               "paid_at": datetime.now(timezone.utc).isoformat()},
                              message_id=f"billing.payment.confirmed:{evt.gatewayRef}")
                result = {"accepted": True, "duplicate": False, "gatewayRef": evt.gatewayRef,
                          "invoice_status": "PAID"}
    state["relay"].kick()
    if refund:
        _kick_refunds()
    if mismatch:
        return problem(422, "Amount mismatch", f"invoice amount {inv['amount']} != paid {evt.amount}")
    return result


async def _refund_webhook(evt: RefundWebhookIn):
    if evt.status != "REFUNDED":
        return {"accepted": True, "ignored": f"status {evt.status}"}
    async with state["pool"].acquire() as conn:
        async with conn.transaction():
            # Lock order everywhere: invoice, then refund.
            inv = await conn.fetchrow(
                "SELECT id, reservation_id, status, customer_id FROM billing.invoices WHERE id = $1 FOR UPDATE",
                evt.invoice_id)
            ref = await conn.fetchrow("SELECT * FROM billing.refunds WHERE id = $1 FOR UPDATE", evt.refund_id)
            if inv is None or ref is None or ref["invoice_id"] != inv["id"]:
                return problem(404, "Refund not found")
            if ref["payment_gateway_ref"] != evt.gatewayRef or Decimal(ref["amount"]) != evt.amount:
                log.error("refund webhook does not match the refund", extra={"refund_id": str(evt.refund_id)})
                return problem(422, "Refund mismatch")
            if ref["status"] == "REFUNDED":
                return {"accepted": True, "duplicate": True, "refund_id": str(ref["id"])}
            if await conn.fetchval("SELECT 1 FROM billing.refunds WHERE refund_ref = $1", evt.refundRef):
                return problem(409, "refundRef already used")
            await conn.execute(
                "UPDATE billing.refunds SET status = 'REFUNDED', refund_ref = $2, completed_at = now() WHERE id = $1",
                ref["id"], evt.refundRef)
            # REFUNDED only when every payment of the invoice has come back (a refunded
            # duplicate payment leaves the first payment, so the invoice stays PAID).
            kept = await conn.fetchval(
                """SELECT count(*) FROM billing.payments p WHERE p.invoice_id = $1 AND NOT EXISTS (
                       SELECT 1 FROM billing.refunds r
                       WHERE r.payment_gateway_ref = p.gateway_ref AND r.status = 'REFUNDED')""", inv["id"])
            status = inv["status"]
            if kept == 0 and status in ("PAID", "VOID"):
                status = "REFUNDED"
                await conn.execute("UPDATE billing.invoices SET status = 'REFUNDED' WHERE id = $1", inv["id"])
            await _audit(conn, "gateway", "refund.completed", str(inv["id"]),
                         {"refund_id": str(ref["id"]), "refundRef": evt.refundRef, "amount": str(ref["amount"])})
            await enqueue(conn, "billing", "billing.refund.completed",
                          {"refund_id": str(ref["id"]), "invoice_id": str(inv["id"]),
                           "reservation_id": str(inv["reservation_id"]), "customer_id": inv["customer_id"],
                           "amount": float(ref["amount"]), "reason": ref["reason"],
                           "refunded_at": datetime.now(timezone.utc).isoformat(),
                           "payment_gateway_ref": ref["payment_gateway_ref"]},
                          message_id=f"billing.refund.completed:{ref['id']}")
    state["relay"].kick()
    return {"accepted": True, "duplicate": False, "refund_id": str(ref["id"]), "invoice_status": status}
