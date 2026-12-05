"""Consumer with the notification service's retry / dead-letter pattern (x-retry, DLQ).

`consume_with_dlq(bus, queue, bindings, handler)` declares `<queue>` and `<queue>.dlq`.
`handler(payload: dict, routing_key: str)` must be idempotent (delivery is at least once).
If it raises, the message is republished to the same queue with `x-retry` + 1 after a short
pause; after MAX_RETRIES it goes to the DLQ with the error text and is acknowledged, so a
poison message never loops forever and never blocks the queue.
"""
import asyncio
import json
import logging

import aio_pika

from shared.logging import reset_context, set_context_from_headers

log = logging.getLogger("consume")
MAX_RETRIES = 3
RETRY_PAUSE_S = 0.5


async def _republish(bus, message, routing_key: str, headers: dict) -> None:
    out = aio_pika.Message(body=message.body, content_type=message.content_type or "application/json",
                           delivery_mode=aio_pika.DeliveryMode.PERSISTENT, message_id=message.message_id,
                           headers=headers)
    await bus.channel.default_exchange.publish(out, routing_key=routing_key)


async def consume_with_dlq(bus, queue: str, bindings: list[str], handler, max_retries: int = MAX_RETRIES):
    dlq = f"{queue}.dlq"
    await bus.channel.declare_queue(dlq, durable=True)
    q = await bus.declare_queue(queue, bindings)

    async def on_message(message: aio_pika.abc.AbstractIncomingMessage) -> None:
        tokens = set_context_from_headers(message.headers)
        try:
            headers = dict(message.headers or {})
            attempt = int(headers.get("x-retry", 0))
            orig = headers.get("x-original-routing-key") or message.routing_key or ""
            if isinstance(orig, bytes):
                orig = orig.decode()
            try:
                await handler(json.loads(message.body), orig)
            except Exception as exc:
                error = f"{type(exc).__name__}: {exc}"[:500]
                log.warning("consumer failed", extra={"queue": queue, "attempt": attempt,
                                                      "message_id": message.message_id})
                if attempt < max_retries:
                    await asyncio.sleep(RETRY_PAUSE_S)
                    await _republish(bus, message, queue,
                                     {**headers, "x-retry": attempt + 1, "x-original-routing-key": orig})
                else:
                    await _republish(bus, message, dlq,
                                     {**headers, "x-retry": attempt, "x-original-routing-key": orig,
                                      "x-error": error})
            await message.ack()
        finally:
            reset_context(tokens)

    await q.consume(on_message)
    return q
