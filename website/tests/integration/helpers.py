"""Shared helpers for integration tests and load scripts (host side, needs only httpx)."""
import hashlib
import hmac
import json
import os
import random
import subprocess
import sys
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx

POC = Path(__file__).resolve().parents[2]  # the website/ folder (compose project dir)
# B6: `docker compose` calls use base + test override (same as tests/conftest.py; this
# covers tests/load/run_load.py, which imports helpers without pytest).
COMPOSE_FILES = os.pathsep.join(str(POC / f) for f in ("docker-compose.yml", "docker-compose.test.yml"))
os.environ.setdefault("COMPOSE_FILE", COMPOSE_FILES)


def _dotenv() -> dict:
    """Read website/.env (git-ignored). Values are used, never printed."""
    env = {}
    for line in (POC / ".env").read_text(encoding="utf-8").splitlines():
        if line.strip() and not line.lstrip().startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip()
    return env


ENV = _dotenv()
BOOKING = "http://127.0.0.1:8001"
BILLING = "http://127.0.0.1:8002"
GATEWAY = "http://127.0.0.1:8003"
NOTIFY = "http://127.0.0.1:8004"
RABBIT = "http://127.0.0.1:15672/api"
RABBIT_AUTH = (ENV["RABBITMQ_USER"], ENV["RABBITMQ_PASSWORD"])
SECRET = ENV["WEBHOOK_SECRET"].encode()  # same .env as docker-compose.yml
PH = timezone(timedelta(hours=8))


# ---- B6-1b test hook: X-Internal-Key on direct service calls -------------------------------
# The services refuse any request without a valid X-Internal-Key (shared/internal_guard.py).
# The tests call the service ports on 127.0.0.1 directly, so instead of editing every call this
# hook wraps httpx.Client.send / AsyncClient.send and FILLS the header when it is ABSENT and the
# URL is one of the service ports below. Not the gateway (8080: it adds the key itself) and not
# the mock gateway (8003: an external provider, no key). A header set by the test, even an
# empty or wrong one, is left untouched; `raw_send` bypasses the hook (refusal tests).
if str(POC) not in sys.path:            # tests/load/run_load.py imports helpers without conftest
    sys.path.insert(0, str(POC))
from shared.internal_key import HEADER as INTERNAL_KEY_HEADER, derive_key  # noqa: E402

INTERNAL_KEY = derive_key(ENV["INTERNAL_SERVICE_SECRET"].encode())
SERVICE_PORTS = {8001, 8002, 8004, 8005, 8006, 8007, 8008}
_ORIG_SEND, _ORIG_ASEND = httpx.Client.send, httpx.AsyncClient.send


def _fill_key(request: httpx.Request) -> None:
    if (request.url.host in ("127.0.0.1", "localhost") and request.url.port in SERVICE_PORTS
            and INTERNAL_KEY_HEADER not in request.headers):
        request.headers[INTERNAL_KEY_HEADER] = INTERNAL_KEY


def _send(self, request, *args, **kwargs):
    _fill_key(request)
    return _ORIG_SEND(self, request, *args, **kwargs)


async def _asend(self, request, *args, **kwargs):
    _fill_key(request)
    return await _ORIG_ASEND(self, request, *args, **kwargs)


if not getattr(httpx.Client.send, "_yb_internal_key", False):
    _send._yb_internal_key = _asend._yb_internal_key = True
    httpx.Client.send, httpx.AsyncClient.send = _send, _asend


def raw_send(method: str, url: str, **kwargs) -> httpx.Response:
    """One request WITHOUT the hook (no X-Internal-Key unless the caller sets one)."""
    with httpx.Client(timeout=kwargs.pop("timeout", 15)) as c:
        return _ORIG_SEND(c, c.build_request(method, url, **kwargs))


def free_window(days: int = 3):
    """Random far-future window on one of the test vehicles (1..10, never seeded).

    B3 fix: paid test bookings stay CONFIRMED and pile up across runs, so a blind random
    window sometimes overlapped one and the guard (correctly) answered 409. The window is
    now checked against bookings, with a 7-day margin after it for tests that book
    or extend right behind it.
    B4 fix: cancelled rows count too (no status filter). TC-02 counts every row that overlaps its
    window, so an old CANCELLED row made it report rows=2 although the guard had let exactly one
    booking through (201=1, 409=49)."""
    for _ in range(20):
        v = random.randint(1, 10)
        start = datetime(2030, 1, 1, 8, tzinfo=PH) + timedelta(hours=random.randint(0, 24 * 365 * 20))
        end = start + timedelta(days=days)
        busy = psql(f"""SELECT count(*) FROM booking.reservations WHERE vehicle_id = {v}
                        AND tstzrange(start_at, end_at, '[)')
                        && tstzrange('{(start - timedelta(days=1)).isoformat()}', '{(end + timedelta(days=7)).isoformat()}', '[)')""")
        if busy == "0":
            return v, start, end
    raise RuntimeError("no free test window found in 20 tries")


def reservation_body(vehicle_id, start, end, customer="cust-test"):
    return {"vehicle_id": vehicle_id, "customer_id": customer,
            "start": start.isoformat(), "end": end.isoformat()}


def new_key() -> str:
    return "test-" + uuid.uuid4().hex


def psql(sql: str) -> str:
    out = subprocess.run(
        ["docker", "compose", "exec", "-T", "postgres", "psql", "-U", ENV["POSTGRES_USER"], "-d", ENV["POSTGRES_DB"], "-tAc", sql],
        cwd=POC, capture_output=True, text=True, check=True)
    return out.stdout.strip()


def sign(body: bytes, ts, secret: bytes = SECRET) -> str:
    """D-32: hex(HMAC-SHA256(secret, "<X-Timestamp>." + body))."""
    return hmac.new(secret, str(ts).encode() + b"." + body, hashlib.sha256).hexdigest()


def signed_headers(body: bytes, ts=None, secret: bytes = SECRET) -> dict:
    """Headers of a correctly signed webhook; ts defaults to now (Unix seconds)."""
    ts = str(int(time.time())) if ts is None else str(ts)
    return {"Content-Type": "application/json", "X-Timestamp": ts, "X-Signature": sign(body, ts, secret)}


def webhook_bytes(invoice_id, amount, gateway_ref, provider="GCASH") -> bytes:
    return json.dumps({"gatewayRef": gateway_ref, "invoice_id": invoice_id, "amount": amount,
                       "provider": provider, "status": "SUCCESS"}, separators=(",", ":")).encode()


# ---- RabbitMQ management API: private "spy" queues to count events on the wire ----
def spy_queue(binding: str) -> str:
    name = "spy." + uuid.uuid4().hex[:10]
    httpx.put(f"{RABBIT}/queues/%2F/{name}", auth=RABBIT_AUTH,
              json={"durable": False, "auto_delete": False, "arguments": {}}).raise_for_status()
    httpx.post(f"{RABBIT}/bindings/%2F/e/yb.events/q/{name}", auth=RABBIT_AUTH,
               json={"routing_key": binding}).raise_for_status()
    return name


def spy_messages(name: str) -> list[dict]:
    r = httpx.post(f"{RABBIT}/queues/%2F/{name}/get", auth=RABBIT_AUTH,
                   json={"count": 1000, "ackmode": "ack_requeue_false", "encoding": "auto"})
    r.raise_for_status()
    return r.json()


def drop_queue(name: str) -> None:
    httpx.delete(f"{RABBIT}/queues/%2F/{name}", auth=RABBIT_AUTH)


def queue_depth(name: str) -> int:
    r = httpx.get(f"{RABBIT}/queues/%2F/{name}", auth=RABBIT_AUTH)
    r.raise_for_status()
    return r.json().get("messages", 0)


def rabbit_publish(routing_key: str, payload: dict, message_id: str) -> None:
    r = httpx.post(f"{RABBIT}/exchanges/%2F/yb.events/publish", auth=RABBIT_AUTH, json={
        "properties": {"message_id": message_id, "delivery_mode": 2, "content_type": "application/json"},
        "routing_key": routing_key, "payload": json.dumps(payload), "payload_encoding": "string"})
    r.raise_for_status()
    assert r.json()["routed"], "message was not routed to any queue"


def free_sim_base(hour: int = 10) -> datetime:
    """A far-future instant for the simulated-clock job tests (NFR-REL-002 pattern) with no rental.job_runs row
    within 8 days either side. Why: `jobs/run?now=` only runs hours that have no row yet; every earlier simulated
    run left up to a week of rows, so a random base could land on hours that were already done (B5 found two
    flaky tests this way: 'overdue 0 != 4' and 'overdue count 0 == 1')."""
    for _ in range(40):
        base = datetime(2036, 3, 1, hour, tzinfo=timezone.utc) + timedelta(days=random.randint(0, 5000))
        lo, hi = base - timedelta(days=8), base + timedelta(days=9)
        if psql(f"SELECT count(*) FROM rental.job_runs WHERE run_hour BETWEEN '{lo.isoformat()}' AND '{hi.isoformat()}'") == "0":
            return base
    raise RuntimeError("no free simulated-clock window found in 40 tries")
