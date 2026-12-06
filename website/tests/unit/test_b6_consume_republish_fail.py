"""B6 review L2: when the retry/DLQ republish fails, the consumer nacks with requeue (the message stays on the
queue) instead of leaving it unacked. Fake bus and message; aio_pika is stubbed when the host does not have it."""
import asyncio
import sys
import types
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

try:
    import aio_pika  # noqa: F401
except ModuleNotFoundError:
    stub = types.ModuleType("aio_pika")
    stub.Message = lambda **kw: types.SimpleNamespace(**kw)
    stub.DeliveryMode = types.SimpleNamespace(PERSISTENT=2)
    stub.abc = types.SimpleNamespace(AbstractIncomingMessage=object)
    sys.modules["aio_pika"] = stub

from shared import consume  # noqa: E402


class FakeMessage:
    headers: dict = {}
    body = b'{"x": 1}'
    content_type = "application/json"
    message_id = "m-1"
    routing_key = "k"

    def __init__(self):
        self.acked = self.nacked = None

    async def ack(self):
        self.acked = True

    async def nack(self, requeue=True):
        self.nacked = requeue


class FakeQueue:
    async def consume(self, cb):
        self.cb = cb


class FakeBus:
    def __init__(self, publish_fails):
        self.published, self.queue = [], FakeQueue()

        async def publish(msg, routing_key):
            if publish_fails:
                raise ConnectionError("broker blocked")
            self.published.append(routing_key)
        self.channel = types.SimpleNamespace(
            default_exchange=types.SimpleNamespace(publish=publish),
            declare_queue=self._declare)

    async def _declare(self, *a, **k):
        return self.queue

    async def declare_queue(self, name, bindings, arguments=None):
        return self.queue


def _run(publish_fails):
    async def go():
        bus = FakeBus(publish_fails)

        async def handler(payload, key):
            raise RuntimeError("boom")
        await consume.consume_with_dlq(bus, "q.test", ["k"], handler)
        msg = FakeMessage()
        await bus.queue.cb(msg)
        return bus, msg
    return asyncio.run(go())


def test_failed_republish_nacks_with_requeue_and_does_not_ack():
    _, msg = _run(publish_fails=True)
    assert msg.nacked is True and msg.acked is None


def test_successful_republish_acks_as_before():
    bus, msg = _run(publish_fails=False)
    assert msg.acked is True and msg.nacked is None and bus.published == ["q.test.wait.1"]
