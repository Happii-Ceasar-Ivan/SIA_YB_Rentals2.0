"""B4 regression: every consumer must come back after a RabbitMQ restart (NFR-REL-001/002).

Found during B4: aio-pika keeps only WEAK references to queues, so a consumer on a queue that nobody holds
(the new retry/DLQ helper discarded it) was silently not restored. EventBus now keeps every queue it declares."""
import subprocess
import time

import httpx

from helpers import POC, RABBIT, RABBIT_AUTH

QUEUES = ["rental.booking.q", "booking.rental.q", "fleet.rental.q", "booking.fleet.q", "booking.payment.q",
          "billing.booking.q", "notification.q", "reporting.q"]   # B5: + reporting.q


def consumers(name: str) -> int:
    r = httpx.get(f"{RABBIT}/queues/%2F/{name}", auth=RABBIT_AUTH, timeout=10)
    return r.json().get("consumers", 0) if r.status_code == 200 else 0


def test_consumers_survive_a_broker_restart():
    assert all(consumers(q) == 1 for q in QUEUES), {q: consumers(q) for q in QUEUES}
    subprocess.run(["docker", "compose", "restart", "rabbitmq"], cwd=POC, check=True, capture_output=True)
    deadline = time.monotonic() + 150
    while time.monotonic() < deadline:
        try:
            now = {q: consumers(q) for q in QUEUES}
        except httpx.HTTPError:
            now = {}
        if now and all(v == 1 for v in now.values()):
            return
        time.sleep(3)
    raise AssertionError(f"consumers not restored after the broker restart: {now}")
