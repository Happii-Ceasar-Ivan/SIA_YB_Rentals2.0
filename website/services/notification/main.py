import asyncio
import hashlib
import json
import logging
import os
import re
import uuid
from contextlib import asynccontextmanager
from datetime import date
from typing import Optional

import aio_pika
import httpx
from fastapi import Depends, FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel

from notification import mailer, templates
from notification.purge import run_purge
from shared.internal_guard import InternalKeyMiddleware
from shared.internal_key import key_from_env
from shared.authz import BadIdentity, identity
from shared.audit_read import SERVICES, AuditQuery, manila_bounds, merge_page, read_audit
from shared import privacy
from shared.common import create_pool, problem
from shared.redact import mask, redact, redact_it, redact_owner
from shared.consume import consume_with_dlq, declare_retry_queues, inject_test_fault, retry_or_dead_letter
from shared.events import EventBus
from shared.purge import PurgeLoop
from shared.logging import (TraceLogMiddleware, mask_error, outgoing_headers, reset_context,
                            set_context_from_headers, setup_logging)

setup_logging("notification")

log = logging.getLogger("notification")
QUEUE = "notification.q"
DLQ = "notification.dlq"
# B6-7a: retries wait in `notification.q.wait.<n>` (RETRY_DELAYS_MS), the shared mechanism of shared/consume.py.
# Test stack only (docker-compose.test.yml): a payload key `_test_fail: {times, error}` makes the first
# `times` attempts raise `error` after the mails went out. Off (ignored) everywhere else.
TEST_FAULTS = os.environ.get("NOTIFICATION_TEST_FAULTS") == "1"

# B5-2: the dead-letter queues an it_admin may look at. The names are fixed here (never taken from the
# request), so the viewer cannot be pointed at any other queue.
DLQS = {"notification.dlq": QUEUE, "rental.booking.q.dlq": "rental.booking.q",
        "booking.rental.q.dlq": "booking.rental.q", "fleet.rental.q.dlq": "fleet.rental.q",
        "reporting.q.dlq": "reporting.q",
        # B6-7a: booking's and billing's older consumers now use consume_with_dlq too
        "booking.payment.q.dlq": "booking.payment.q", "booking.fleet.q.dlq": "booking.fleet.q",
        "billing.booking.q.dlq": "billing.booking.q",
        # B7-6c: the customer-deletion consumers (anonymise the customer id)
        "booking.customer.q.dlq": "booking.customer.q", "billing.customer.q.dlq": "billing.customer.q",
        "rental.customer.q.dlq": "rental.customer.q", "notification.customer.q.dlq": "notification.customer.q"}   # dead-letter queue -> the queue its messages came from
MAX_PEEK = 500
SITE_ORIGIN = os.environ.get("SITE_ORIGIN", "")

bus: EventBus | None = None
pool = None
customer_http: httpx.AsyncClient | None = None
audit_http: httpx.AsyncClient | None = None     # B6-5: calls to the other services' /internal/v1/audit
PEER_URLS: dict[str, str] = {}


def _message_id(message: aio_pika.abc.AbstractIncomingMessage) -> str:
    return message.message_id or hashlib.sha256(message.body).hexdigest()


async def _recipients(audience: str, payload: dict) -> list[tuple[str, str, str]]:
    """[(recipient_ref, address, first name)]. Addresses come from the customer service per event (not stored here)."""
    if audience == "customer":
        r = await customer_http.get(f"/internal/v1/users/{payload['customer_id']}/contact",
                                    headers=outgoing_headers())
        if r.status_code == 404:
            log.warning("no active customer for this event; no email", extra={"customer_id": payload["customer_id"]})
            return []
        r.raise_for_status()
        c = r.json()
        return [(str(payload["customer_id"]), c["email"], (c.get("name") or "").split(" ")[0] or "customer")]
    if audience not in ("fleet_admin", "owner_admin"):
        raise ValueError(f"unknown audience {audience!r}")
    r = await customer_http.get("/internal/v1/staff-contacts", params={"role": audience},
                                headers=outgoing_headers())
    r.raise_for_status()
    items = r.json()["items"]
    if not items and audience == "owner_admin":
        log.warning("no active owner_admin for a staff change alert; no email")     # not an error: do not retry
    return [(i["user_id"], i["email"], audience.replace("_", " ")) for i in items]


async def _send_emails(message_id: str, routing_key: str, payload) -> None:
    """FR-NOTIF-001/002: one email per (event, template, recipient). The row is claimed before the send and
    marked SENT after it, so a redelivered event never mails twice (a crash in between re-sends once)."""
    for mail in templates.render(routing_key, payload, SITE_ORIGIN):
        for ref, address, first in await _recipients(mail.audience, payload):
            # One transaction with an advisory lock per (event, template, recipient): two deliveries of the
            # same event (relay republish, retry copy, DLQ replay) cannot both see PENDING and both send.
            async with pool.acquire() as conn:
                async with conn.transaction():
                    await conn.execute("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
                                       f"notification.email:{message_id}:{mail.template}:{ref}")
                    await conn.execute(
                        "INSERT INTO notification.emails(message_id, template, recipient_ref) VALUES ($1, $2, $3) "
                        "ON CONFLICT (message_id, template, recipient_ref) DO NOTHING", message_id, mail.template, ref)
                    status = await conn.fetchval(
                        "SELECT status FROM notification.emails WHERE message_id = $1 AND template = $2 AND recipient_ref = $3",
                        message_id, mail.template, ref)
                    if status == "SENT":
                        continue
                    await mailer.send(address, mail.subject, mail.body.replace("{name}", first))
                    await conn.execute(
                        "UPDATE notification.emails SET status = 'SENT', sent_at = now() "
                        "WHERE message_id = $1 AND template = $2 AND recipient_ref = $3",
                        message_id, mail.template, ref)
            log.info("email sent", extra={"template": mail.template, "message_id": message_id})


async def handle(message: aio_pika.abc.AbstractIncomingMessage):
    tokens = set_context_from_headers(message.headers)
    try:
        await _handle(message)
    finally:
        reset_context(tokens)


async def _handle(message: aio_pika.abc.AbstractIncomingMessage):
    headers = dict(message.headers or {})
    attempt = int(headers.get("x-retry", 0))
    message_id = _message_id(message)
    orig_rk = headers.get("x-original-routing-key") or message.routing_key or ""
    if isinstance(orig_rk, bytes):
        orig_rk = orig_rk.decode()
    try:
        payload = json.loads(message.body)
        if isinstance(payload, dict) and payload.get("poison") is True:
            raise ValueError("poison message")
        async with pool.acquire() as conn:
            await conn.execute(
                "INSERT INTO notification.deliveries(message_id, routing_key, payload) "
                "VALUES ($1, $2, $3::jsonb) ON CONFLICT (message_id) DO NOTHING",
                message_id, orig_rk, json.dumps(payload),
            )
        await _send_emails(message_id, orig_rk, payload)    # raises on failure: retry, then the DLQ
        inject_test_fault(payload, attempt, TEST_FAULTS)
        await message.ack()
        log.info("delivered", extra={"message_id": message_id, "routing_key": orig_rk})
        return
    except Exception as exc:
        error = mask_error(f"{type(exc).__name__}: {exc}")   # B6-7a: masked and capped before it is stored
        try:
            async with pool.acquire() as conn:
                await conn.execute(
                    "INSERT INTO notification.failures(message_id, routing_key, attempt, error) "
                    "VALUES ($1, $2, $3, $4)",
                    message_id, orig_rk, attempt, error,
                )
            # next wait queue, or notification.dlq after the last retry; returns once the broker confirmed it
            await retry_or_dead_letter(bus, message, QUEUE, attempt, orig_rk, error,
                                       message_id=message_id, dlq=DLQ)
            await message.ack()  # only after republish succeeded
        except Exception:
            log.exception("failure handling failed; requeueing")
            await message.nack(requeue=True)


@asynccontextmanager
async def lifespan(app: FastAPI):
    global bus, pool, customer_http, audit_http
    pool = await create_pool()
    customer_http = httpx.AsyncClient(base_url=os.environ["CUSTOMER_URL"], timeout=5.0)
    audit_http = httpx.AsyncClient(timeout=5.0)
    PEER_URLS.update({"booking": os.environ["BOOKING_URL"], "billing": os.environ["BILLING_URL"],
                      "customer": os.environ["CUSTOMER_URL"], "fleet": os.environ["FLEET_URL"],
                      "rental": os.environ["RENTAL_URL"], "reporting": os.environ["REPORTING_URL"]})
    bus = EventBus()
    await bus.connect()
    await bus.channel.set_qos(prefetch_count=10)
    await declare_retry_queues(bus, QUEUE, dlq=DLQ)
    queue = await bus.declare_queue(QUEUE, ["booking.#", "billing.#", "rental.overdue", "rental.returned",
                                            "rental.pickup.reminder", "rental.return.reminder",
                                            "fleet.maintenance.warning",
                                            "fleet.maintenance.due", "fleet.damage.reported",
                                            "customer.staff.changed"])
    await queue.consume(handle)
    await consume_with_dlq(bus, "notification.customer.q", [privacy.QUEUE_BINDING], on_customer_deleted)
    purge_loop = PurgeLoop(lambda: run_purge(pool))      # B7X-3: dry-run unless RETENTION_PURGE_DRY_RUN=false
    purge_loop.start()
    try:
        yield
    finally:
        await purge_loop.stop()
        await bus.close()
        await customer_http.aclose()
        await audit_http.aclose()
        await pool.close()


app = FastAPI(title="notification", lifespan=lifespan)
# B6-1b (D-44): X-Internal-Key on every request except /health; added first so the
# access log (outer) records refusals. key_from_env() runs now: no secret, no start.
app.add_middleware(InternalKeyMiddleware, key=key_from_env())
app.add_middleware(TraceLogMiddleware)


@app.exception_handler(RequestValidationError)
async def validation_problem(request: Request, exc: RequestValidationError):
    # Field + message only, never the submitted value (same shape as the customer service).
    errors = [{"field": ".".join(str(p) for p in e["loc"][1:]), "msg": e["msg"]} for e in exc.errors()]
    return problem(422, "Invalid request", "One or more fields are invalid", errors=errors)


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
    return await read_audit(pool, "notification", q)


# ---- B7-6: privacy export and summary (service-internal; read-only) ----------------------------------------------
@app.get("/internal/v1/customers/{customer_id}/privacy-export")
async def privacy_export(customer_id: uuid.UUID, request: Request):
    """B7-6a: the emails sent to this customer (template, status, times only: no address, no body) for the data
    export (at most 1000, newest first). Internal only: any identity headers -> 403."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    rows = await pool.fetch(
        "SELECT template, status, created_at, sent_at FROM notification.emails WHERE recipient_ref = $1 "
        "ORDER BY created_at DESC, id DESC LIMIT $2", str(customer_id), privacy.FETCH_LIMIT)
    kept, cut = privacy.cap(rows)
    return {"emails": [dict(r) for r in kept], "truncated": {"emails": cut}}


@app.get("/internal/v1/customers/{customer_id}/privacy-summary")
async def privacy_summary(customer_id: uuid.UUID, request: Request):
    """B7-6b refusal check: notification holds nothing that blocks a deletion."""
    if not identity(request).internal:
        return problem(403, "Forbidden")
    return {"open": 0}


async def _depth(name: str) -> int:
    ch = await bus.conn.channel()
    try:
        q = await ch.declare_queue(name, passive=True)
        return q.declaration_result.message_count
    finally:
        await ch.close()


@app.get("/v1/stats")
async def stats():
    async with pool.acquire() as conn:
        delivered = await conn.fetchval("SELECT count(*) FROM notification.deliveries")
        failed = await conn.fetchval("SELECT count(*) FROM notification.failures")
    return {"delivered": delivered, "failed_attempts": failed,
            "dlq_depth": await _depth(DLQ), "queue_depth": await _depth(QUEUE)}


@app.get("/v1/notifications")
async def notifications(limit: int = Query(20, ge=1, le=100)):
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            "SELECT id, message_id, routing_key, payload::text AS payload, delivered_at "
            "FROM notification.deliveries ORDER BY id DESC LIMIT $1", limit)
    return [{**dict(r), "payload": json.loads(r["payload"]),
             "delivered_at": r["delivered_at"].isoformat()} for r in rows]


@app.get("/v1/failures")
async def failures(message_id: str):
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            "SELECT id, message_id, routing_key, attempt, error, failed_at "
            "FROM notification.failures WHERE message_id = $1 ORDER BY attempt, id", message_id)
    return [{**dict(r), "failed_at": r["failed_at"].isoformat()} for r in rows]


class PublishRequest(BaseModel):
    routing_key: str
    payload: dict
    message_id: Optional[str] = None


@app.post("/internal/v1/test/publish")
async def test_publish(req: PublishRequest):
    mid = await bus.publish(req.routing_key, req.payload, message_id=req.message_id)
    return {"message_id": mid}


# ---- B5-2 (FR-NOTIF-003): dead-letter viewer and replay. it_admin only, audited, branch-blind ----
def _it_admin(request: Request):
    """Returns (identity, None) for an it_admin; (None, problem) otherwise. A call with no identity (a service
    or a test on the local port) is refused too: every look at a dead letter must name a person."""
    ident = identity(request)
    if ident.role != "it_admin":
        return None, problem(403, "Forbidden")
    return ident, None


def _view(m, queue: str) -> dict:
    h = dict(m.headers or {})
    def text(v):
        return v.decode() if isinstance(v, bytes) else v
    try:
        body = redact(json.loads(m.body))
    except ValueError:
        body = "[not JSON]"
    return {"message_id": _message_id(m), "queue": queue, "error": mask(text(h.get("x-error"))),
            "original_routing_key": text(h.get("x-original-routing-key")), "retries": int(h.get("x-retry", 0)),
            "body": body}


async def _peek(queue: str, upto: int) -> list:
    """Read up to `upto` messages and put them straight back (nack + requeue on a short-lived channel)."""
    ch = await bus.conn.channel()
    try:
        q = await ch.declare_queue(queue, passive=True)
        out = []
        for _ in range(upto):
            m = await q.get(no_ack=False, fail=False)
            if m is None:
                break
            out.append(m)
        views = [_view(m, queue) for m in out]
        for m in reversed(out):
            await m.nack(requeue=True)
        return views
    finally:
        await ch.close()


async def on_customer_deleted(payload: dict, routing_key: str) -> None:
    """B7-6c (RA 10173): customer.deletion.requested -> email log rows of that customer carry the placeholder.
    A role name is never a UUID, so this cannot touch staff rows or break UNIQUE (message_id, template, recipient_ref)
    for them. Idempotent."""
    cid = privacy.deletion_event_customer(payload)
    async with pool.acquire() as conn:
        async with conn.transaction():
            n = int((await conn.execute("UPDATE notification.emails SET recipient_ref = $2 WHERE recipient_ref = $1",
                                        cid, privacy.DELETED_CUSTOMER_ID)).split()[-1])
            if n > 0:
                await conn.execute(
                    "INSERT INTO notification.audit_log(actor, action, entity, entity_id, details) "
                    "VALUES ('system', $1, 'customer', $2, $3::jsonb)", privacy.AUDIT_ACTION, cid,
                    json.dumps({"rows": n, "message_id": payload.get("event_id")}))


async def _audit(actor: str, action: str, entity_id: str, details: dict) -> None:
    async with pool.acquire() as conn:
        await conn.execute(
            "INSERT INTO notification.audit_log(actor, action, entity, entity_id, details) VALUES ($1, $2, 'dlq', $3, $4::jsonb)",
            actor, action, entity_id, json.dumps(details))


@app.get("/v1/admin/dlq")
async def dlq_list(request: Request):
    ident, denied = _it_admin(request)
    if denied is not None:
        return denied
    items = []
    for name in DLQS:
        try:
            items.append({"queue": name, "depth": await _depth(name)})
        except Exception:                   # the queue does not exist yet (its service has not started)
            items.append({"queue": name, "depth": 0})
    return {"items": items}


@app.get("/v1/admin/dlq/{queue}/messages")
async def dlq_messages(queue: str, request: Request, limit: int = Query(20, ge=1, le=100), offset: int = Query(0, ge=0)):
    ident, denied = _it_admin(request)
    if denied is not None:
        return denied
    if queue not in DLQS:
        return problem(404, "Not found")
    if offset + limit > MAX_PEEK:
        return problem(422, "offset + limit must be at most %d" % MAX_PEEK)
    try:
        views = await _peek(queue, offset + limit)
    except Exception as exc:
        if "NOT_FOUND" not in str(exc):
            log.exception("dlq peek failed")
            return problem(503, "Broker unavailable")
        views = []                              # the queue does not exist yet: empty
    await _audit(ident.user_id, "dlq.peek", queue, {"limit": limit, "offset": offset})
    page = views[offset:offset + limit]
    return {"queue": queue, "items": page, "next_offset": offset + limit if len(views) > offset + limit else None}


class ReplayRequest(BaseModel):
    message_id: str


@app.post("/v1/admin/dlq/{queue}/replay")
async def dlq_replay(queue: str, body: ReplayRequest, request: Request):
    """Move one dead letter back to the queue it came from. The audit row is written first, the copy is
    acked only after the broker confirmed the publish: a crash in between can duplicate it (at least once),
    and every consumer deduplicates by state or message id, so the effect still happens once."""
    ident, denied = _it_admin(request)
    if denied is not None:
        return denied
    if queue not in DLQS:
        return problem(404, "Not found")
    target = DLQS[queue]
    ch = await bus.conn.channel(publisher_confirms=True)
    try:
        try:
            q = await ch.declare_queue(queue, passive=True)
        except Exception:
            return problem(404, "Queue does not exist yet")
        seen = []
        found = None
        for _ in range(MAX_PEEK):
            m = await q.get(no_ack=False, fail=False)
            if m is None:
                break
            if _message_id(m) == body.message_id:
                found = m
                break
            seen.append(m)
        for m in reversed(seen):
            await m.nack(requeue=True)
        if found is None:
            return problem(404, "Message not found in this queue")
        await _audit(ident.user_id, "dlq.replay", body.message_id, {"queue": queue, "target": target})
        h = {k: v for k, v in dict(found.headers or {}).items() if k not in ("x-error", "x-retry")}
        h["x-retry"] = 0
        h["x-replayed-by"] = ident.user_id
        out = aio_pika.Message(body=found.body, content_type=found.content_type or "application/json",
                               delivery_mode=aio_pika.DeliveryMode.PERSISTENT, message_id=_message_id(found), headers=h)
        await ch.default_exchange.publish(out, routing_key=target)
        await found.ack()
    finally:
        await ch.close()
    return {"replayed": True, "message_id": body.message_id, "queue": target}


# ---- B6-5 (FR-ADM-002): audit log viewer. it_admin and owner_admin, audited ----
AUDIT_VIEWERS = {"it_admin", "owner_admin"}
MAX_AUDIT_ROWS = 1000
MAX_AUDIT_DAYS = 366
_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def _admin(request: Request, roles=AUDIT_VIEWERS):
    """(identity, None) for one of `roles`; (None, problem) otherwise. No identity is refused too."""
    ident = identity(request)
    if ident.role not in roles:
        return None, problem(403, "Forbidden")
    return ident, None


async def _audit_row(actor: str, action: str, entity: str, entity_id: str, details: dict) -> None:
    async with pool.acquire() as conn:
        await conn.execute(
            "INSERT INTO notification.audit_log(actor, action, entity, entity_id, details) "
            "VALUES ($1, $2, $3, $4, $5::jsonb)", actor, action, entity, entity_id, json.dumps(details))


class AuditSourceDown(Exception):
    def __init__(self, service: str):
        self.service = service


async def _fetch_audit(service: str, q: AuditQuery) -> dict:
    if service == "notification":
        return await read_audit(pool, "notification", q)
    params = {k: (v.isoformat() if hasattr(v, "isoformat") else v)
              for k, v in q.model_dump(exclude_none=True).items()}
    try:
        r = await audit_http.get(f"{PEER_URLS[service]}/internal/v1/audit", params=params,
                                 headers=outgoing_headers())
    except httpx.HTTPError:
        raise AuditSourceDown(service) from None
    if r.status_code != 200:
        raise AuditSourceDown(service)
    return r.json()


async def _roles_of(ids: set[str]) -> dict[str, str]:
    """actor id -> current role, from the customer service (role only, nothing else). Missing -> absent."""
    if not ids:
        return {}
    r = await audit_http.post(f"{PEER_URLS['customer']}/internal/v1/users/roles", json={"ids": sorted(ids)},
                              headers=outgoing_headers())
    if r.status_code != 200:
        raise AuditSourceDown("customer")
    return r.json()["roles"]


@app.get("/v1/admin/audit")
async def audit_view(request: Request, service: str | None = None, actor: str | None = Query(None, max_length=64),
                     action: str | None = Query(None, max_length=64, pattern=r"^[a-z_.]+$"),
                     entity: str | None = Query(None, max_length=32, pattern=r"^[a-z_]+$"),
                     entity_id: str | None = Query(None, max_length=64),
                     date_from: date | None = Query(None, alias="from"), date_to: date | None = Query(None, alias="to"),
                     limit: int = Query(50, ge=1, le=100), offset: int = Query(0, ge=0)):
    ident, denied = _admin(request)
    if denied is not None:
        return denied
    errors = []
    if service is not None and service not in SERVICES:
        errors.append({"field": "service", "msg": "unknown service"})
    if offset + limit > MAX_AUDIT_ROWS:
        errors.append({"field": "offset", "msg": "offset + limit must be at most %d" % MAX_AUDIT_ROWS})
    if date_from and date_to:
        if date_from > date_to:
            errors.append({"field": "from", "msg": "must not be after to"})
        elif (date_to - date_from).days + 1 > MAX_AUDIT_DAYS:
            errors.append({"field": "to", "msg": "range is at most %d days" % MAX_AUDIT_DAYS})
    if errors:
        return problem(422, "Invalid request", "One or more fields are invalid", errors=errors)
    since, until = manila_bounds(date_from, date_to)
    q = AuditQuery(actor=actor, action=action, entity=entity, entity_id=entity_id, since=since, until=until,
                   upto=offset + limit)
    chosen = [service] if service else list(SERVICES)
    try:
        results = await asyncio.gather(*(_fetch_audit(s, q) for s in chosen))
        page, total = merge_page(dict(zip(chosen, results)), offset, limit)
        ids = {r["actor"] for r in page if r["actor"] and _UUID_RE.match(r["actor"])}
        ids |= {r["entity_id"] for r in page if r["entity"] == "user" and r["entity_id"] and _UUID_RE.match(r["entity_id"])}
        roles = await _roles_of(ids)
    except AuditSourceDown as exc:
        return problem(503, "Audit source unavailable", exc.service)
    except Exception:
        log.exception("audit view failed")
        return problem(503, "Audit source unavailable", "unknown")
    it_view = ident.role == "it_admin"
    items = []
    for r in page:
        actor_id = r["actor"]
        if not actor_id:
            actor_role = None
        elif _UUID_RE.match(actor_id):
            actor_role = roles.get(actor_id)
        else:
            actor_role = "system"                      # system, gateway, cli
        eid = r["entity_id"]
        if it_view:
            if actor_role == "customer":
                actor_id = None
            if r["entity"] == "user" and eid and roles.get(eid) == "customer":
                eid = None
        items.append({"service": r["service"], "id": r["id"], "at": r["at"], "actor_id": actor_id,
                      "actor_role": actor_role, "action": r["action"], "entity": r["entity"], "entity_id": eid,
                      "detail": (redact_it if it_view else redact_owner)(r["details"])})
    filters = {k: v for k, v in {"service": service, "actor": actor, "action": action, "entity": entity,
                                 "entity_id": entity_id, "from": date_from.isoformat() if date_from else None,
                                 "to": date_to.isoformat() if date_to else None}.items() if v}
    await _audit_row(ident.user_id, "audit.view", "audit", "query", {"filters": filters, "returned": len(items)})
    return {"items": items, "total": total, "limit": limit, "offset": offset}
