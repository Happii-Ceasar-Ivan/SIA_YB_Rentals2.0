"""B5 test helpers: Mailpit lookups, dead-letter seeding, the simulated-clock job runner."""
import json
import time
from datetime import datetime

import httpx

from helpers import RABBIT, RABBIT_AUTH

MAILPIT = "http://127.0.0.1:8025/api/v1"
RENTAL = "http://127.0.0.1:8007"


def mails(to: str, subject: str = "") -> list[dict]:
    q = f'to:"{to}"' + (f' subject:"{subject}"' if subject else "")
    r = httpx.get(f"{MAILPIT}/search", params={"query": q, "limit": 50}, timeout=10)
    r.raise_for_status()
    return r.json().get("messages") or []


def wait_mails(to: str, subject: str, count: int = 1, timeout: float = 25.0) -> list[dict]:
    deadline = time.monotonic() + timeout
    found: list[dict] = []
    while time.monotonic() < deadline:
        found = mails(to, subject)
        if len(found) >= count:
            return found
        time.sleep(0.4)
    raise AssertionError(f"expected {count} mail(s) to {to} with subject {subject!r}, found {len(found)}")


def mail_text(message_id: str) -> str:
    return httpx.get(f"{MAILPIT}/message/{message_id}", timeout=10).json()["Text"]


def run_job(now: datetime, only: str) -> dict:
    r = httpx.post(f"{RENTAL}/internal/v1/jobs/run", params={"now": now.isoformat(), "only": only}, timeout=120)
    assert r.status_code == 200, r.text
    return r.json()


def put_in_queue(queue: str, payload: dict, message_id: str, headers: dict | None = None) -> None:
    """Publish straight into one queue (default exchange), e.g. to seed a dead-letter queue."""
    r = httpx.post(f"{RABBIT}/exchanges/%2F/amq.default/publish", auth=RABBIT_AUTH, json={
        "properties": {"message_id": message_id, "delivery_mode": 2, "content_type": "application/json",
                       "headers": headers or {}},
        "routing_key": queue, "payload": json.dumps(payload), "payload_encoding": "string"})
    r.raise_for_status()
    assert r.json()["routed"], f"queue {queue} does not exist"
