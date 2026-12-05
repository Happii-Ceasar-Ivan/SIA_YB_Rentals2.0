import asyncio
import hashlib
import json
import logging
import os
import re
from contextlib import asynccontextmanager
from typing import Optional

import aio_pika
import httpx
from fastapi import FastAPI, Query, Request
from pydantic import BaseModel

from notification import mailer, templates
from shared.authz import BadIdentity, identity
from shared.common import create_pool, problem
from shared.events import EventBus
from shared.logging import (TraceLogMiddleware, outgoing_headers, reset_context, set_context_from_headers,
                            setup_logging)

setup_logging("notification")

log = logging.getLogger("notification")
QUEUE = "notification.q"
DLQ = "notification.dlq"
MAX_RETRIES = 3

# B5-2: the dead-letter queues an it_admin may look at. The names are fixed here (never taken from the
# request), so the viewer cannot be pointed at any other queue.
DLQS = {"notification.dlq": QUEUE, "rental.booking.q.dlq": "rental.booking.q",
        "booking.rental.q.dlq": "booking.rental.q", "fleet.rental.q.dlq": "fleet.rental.q",
        "reporting.q.dlq": "reporting.q"}              # dead-letter queue -> the queue its messages came from
MAX_PEEK = 500
SITE_ORIGIN = os.environ.get("SITE_ORIGIN", "")
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
_DIGITS = re.compile(r"\d{7,}")
_PERSONAL = re.compile(r"email|name|mobile|phone|address|licen[cs]e|password|token|secret", re.I)

bus: EventBus | None = None
pool = None
customer_http: httpx.AsyncClient | None = None


def _message_id(message: aio_pika.abc.AbstractIncomingMessage) -> str:
    return message.message_id or hashlib.sha256(message.body).hexdigest()


async def _republish(message, routing_key: str, headers: dict):
    out = aio_pika.Message(
        body=message.body,
        content_type=message.content_type or "application/json",
        delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
        message_id=_message_id(message),
        headers=headers,
    )
    await bus.channel.default_exchange.publish(out, routing_key=routing_key)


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
    r = await customer_http.get("/internal/v1/staff-contacts", params={"role": "fleet_admin"},
                                headers=outgoing_headers())
    r.raise_for_status()
    return [(i["user_id"], i["email"], "fleet admin") for i in r.json()["items"]]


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
        await message.ack()
        log.info("delivered", extra={"message_id": message_id, "routing_key": orig_rk})
        return
    except Exception as exc:
        error = f"{type(exc).__name__}: {exc}"
        try:
            async with pool.acquire() as conn:
                await conn.execute(
                    "INSERT INTO notification.failures(message_id, routing_key, attempt, error) "
                    "VALUES ($1, $2, $3, $4)",
                    message_id, orig_rk, attempt, error,
                )
            if attempt < MAX_RETRIES:
                await asyncio.sleep(0.2)
                await _republish(message, QUEUE, {
                    **headers, "x-retry": attempt + 1, "x-original-routing-key": orig_rk})
            else:
                await _republish(message, DLQ, {
                    **headers, "x-retry": attempt, "x-original-routing-key": orig_rk,
                    "x-error": error})
            await message.ack()  # only after republish succeeded
        except Exception:
            log.exception("failure handling failed; requeueing")
            await message.nack(requeue=True)


@asynccontextmanager
async def lifespan(app: FastAPI):
    global bus, pool, customer_http
    pool = await create_pool()
    customer_http = httpx.AsyncClient(base_url=os.environ["CUSTOMER_URL"], timeout=5.0)
    bus = EventBus()
    await bus.connect()
    await bus.channel.set_qos(prefetch_count=10)
    await bus.channel.declare_queue(DLQ, durable=True)
    queue = await bus.declare_queue(QUEUE, ["booking.#", "billing.#", "rental.overdue", "rental.returned",
                                            "rental.pickup.reminder", "fleet.maintenance.warning",
                                            "fleet.maintenance.due", "fleet.damage.reported"])
    await queue.consume(handle)
    try:
        yield
    finally:
        await bus.close()
        await customer_http.aclose()
        await pool.close()


app = FastAPI(title="notification", lifespan=lifespan)
app.add_middleware(TraceLogMiddleware)


@app.exception_handler(BadIdentity)
async def bad_identity(request: Request, exc: BadIdentity):
    return problem(401, "Unauthorised")


@app.get("/health")
async def health():
    return {"status": "ok"}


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


def _mask(text):
    """Error texts can embed an address or a number (an SMTP refusal names the recipient): hide them."""
    if not isinstance(text, str):
        return text
    return _DIGITS.sub("[number]", _EMAIL.sub("[email]", text))[:300]


def _redact(value):
    if isinstance(value, dict):
        return {k: ("[removed]" if _PERSONAL.search(k) else _redact(v)) for k, v in value.items()}
    if isinstance(value, str):
        return _mask(value)
    if isinstance(value, list):
        return [_redact(v) for v in value[:50]]
    return value


def _view(m, queue: str) -> dict:
    h = dict(m.headers or {})
    def text(v):
        return v.decode() if isinstance(v, bytes) else v
    try:
        body = _redact(json.loads(m.body))
    except ValueError:
        body = "[not JSON]"
    return {"message_id": _message_id(m), "queue": queue, "error": _mask(text(h.get("x-error"))),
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
