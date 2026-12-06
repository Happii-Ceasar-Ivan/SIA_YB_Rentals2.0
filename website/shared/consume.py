"""Consumer with retry / dead-letter (x-retry, DLQ), shared by every event consumer.

`consume_with_dlq(bus, queue, bindings, handler)` declares `<queue>`, `<queue>.dlq` and the wait queues
`<queue>.wait.1..N`. `handler(payload: dict, routing_key: str)` must be idempotent (delivery is at least once).
If it raises, the message is republished with `x-retry` + 1 into `<queue>.wait.<n>`, where it waits
RETRY_DELAYS_MS[n-1] (per-message expiry) and is then dead-lettered by the broker back to `<queue>`; after the
last retry it goes to `<queue>.dlq` with the masked error text. The original is acked only after the broker
confirmed that publish (the bus channel uses publisher confirms), so nothing is lost; a failing message never
loops forever and never holds up the others while it waits.

B6-7a: the wait queues replace the old in-line pause (0.5 s, notification 0.2 s), so a short outage of a
database or another service no longer fills the DLQs. Notification uses `retry_or_dead_letter` directly.
"""
import json
import logging
import os
from datetime import timedelta

import aio_pika

from shared.logging import mask_error, reset_context, set_context_from_headers

log = logging.getLogger("consume")
# Pause before retry 1, 2, 3 (ms). The number of values is the number of retries.
RETRY_DELAYS_MS = [int(x) for x in os.environ.get("RETRY_DELAYS_MS", "2000,10000,30000").split(",")]
MAX_RETRIES = len(RETRY_DELAYS_MS)
# Test stack only (docker-compose.test.yml): a payload key `_test_fail: {times, error}` makes the first
# `times` attempts raise `error` AFTER the handler ran (so retries re-run an idempotent handler). Off elsewhere.
CONSUMER_TEST_FAULTS = os.environ.get("CONSUMER_TEST_FAULTS") == "1"
_BROKER_DEATH = ("x-death", "x-first-death", "x-last-death")


def wait_queues(queue: str) -> list[str]:
    return [f"{queue}.wait.{n}" for n in range(1, MAX_RETRIES + 1)]


async def declare_retry_queues(bus, queue: str, dlq: str | None = None) -> None:
    """The DLQ (default `<queue>.dlq`; notification keeps its B1 name `notification.dlq`) plus the wait queues. Wait queues carry no TTL of their own (each message has its expiry),
    so changing RETRY_DELAYS_MS never clashes with an existing queue's arguments."""
    await bus.channel.declare_queue(dlq or f"{queue}.dlq", durable=True)
    for name in wait_queues(queue):
        await bus.declare_queue(name, [], arguments={"x-dead-letter-exchange": "", "x-dead-letter-routing-key": queue})


def inject_test_fault(payload, attempt: int, enabled: bool) -> None:
    if enabled and isinstance(payload, dict) and isinstance(payload.get("_test_fail"), dict):
        fault = payload["_test_fail"]
        if attempt < int(fault.get("times", 0)):
            raise RuntimeError(str(fault.get("error", "test fault")))


async def retry_or_dead_letter(bus, message, queue: str, attempt: int, orig: str, error: str,
                               message_id: str | None = None, dlq: str | None = None) -> None:
    """Republish a failed message to its next wait queue, or to `<queue>.dlq` after the last retry.
    Returns after the broker confirmed the publish; the caller acks the original only then."""
    headers = {k: v for k, v in dict(message.headers or {}).items() if not k.startswith(_BROKER_DEATH)}
    if attempt < MAX_RETRIES:
        target, delay = wait_queues(queue)[attempt], timedelta(milliseconds=RETRY_DELAYS_MS[attempt])
        headers.update({"x-retry": attempt + 1, "x-original-routing-key": orig})
    else:
        target, delay = dlq or f"{queue}.dlq", None
        headers.update({"x-retry": attempt, "x-original-routing-key": orig, "x-error": mask_error(error)})
    out = aio_pika.Message(body=message.body, content_type=message.content_type or "application/json",
                           delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
                           message_id=message_id or message.message_id, headers=headers, expiration=delay)
    await bus.channel.default_exchange.publish(out, routing_key=target)


async def consume_with_dlq(bus, queue: str, bindings: list[str], handler):
    await declare_retry_queues(bus, queue)
    q = await bus.declare_queue(queue, bindings)

    async def on_message(message: aio_pika.abc.AbstractIncomingMessage) -> None:
        tokens = set_context_from_headers(message.headers)
        try:
            attempt = int((message.headers or {}).get("x-retry", 0))
            orig = (message.headers or {}).get("x-original-routing-key") or message.routing_key or ""
            if isinstance(orig, bytes):
                orig = orig.decode()
            try:
                payload = json.loads(message.body)
                await handler(payload, orig)
                inject_test_fault(payload, attempt, CONSUMER_TEST_FAULTS)
            except Exception as exc:
                log.warning("consumer failed", extra={"queue": queue, "attempt": attempt,
                                                      "message_id": message.message_id})
                # masked, then capped, before it is stored (B6-7a)
                try:
                    await retry_or_dead_letter(bus, message, queue, attempt, orig, f"{type(exc).__name__}: {exc}")
                except Exception as pub_exc:  # noqa: BLE001 - broker blocked / confirm timeout
                    # B6 review L2: keep the message (nack + requeue) instead of leaving it unacked and
                    # holding a prefetch slot until the channel closes.
                    log.error("retry/DLQ publish failed; message requeued",
                              extra={"queue": queue, "message_id": message.message_id,
                                     "error": type(pub_exc).__name__})
                    await message.nack(requeue=True)
                    return
            await message.ack()
        finally:
            reset_context(tokens)

    await q.consume(on_message)
    return q
