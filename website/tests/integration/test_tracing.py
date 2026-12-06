"""B0-4: one trace id appears in gateway, booking and notification logs. Needs the stack up."""
import json
import re
import secrets
import subprocess
import time

import httpx

from auth_helpers import customer, flush_rate_limits
from helpers import POC, free_window, new_key, reservation_body
from shared.logging import mask

GATEWAY_PUBLIC = "http://127.0.0.1:8080"


def _trace_services(trace_id: str) -> set[str]:
    # Docker 29.9.3 + local log driver: `--since` and a large `--tail` skip the newest lines of a busy container,
    # a small `--tail` does not. The request is a few seconds old, so 300 lines per service is enough.
    out = subprocess.run(
        ["docker", "compose", "logs", "--no-color", "--tail", "300", "gateway", "booking", "notification"],
        cwd=POC, capture_output=True, text=True, encoding="utf-8", errors="replace").stdout
    found = set()
    for line in out.splitlines():
        _, _, body = line.partition("| ")
        if trace_id not in body:
            continue
        try:
            rec = json.loads(body)
        except ValueError:
            continue
        if rec.get("trace_id") == trace_id:
            found.add(rec.get("service"))
    return found


def test_trace_id_reaches_gateway_booking_notification():
    trace_id = secrets.token_hex(16)
    v, s, e = free_window()
    flush_rate_limits()
    cust = customer()     # B1: booking through the gateway needs a signed-in customer
    r = httpx.post(f"{GATEWAY_PUBLIC}/api/v1/reservations", json=reservation_body(v, s, e),
                   headers={**cust["headers"], "traceparent": f"00-{trace_id}-{secrets.token_hex(8)}-01",
                            "Idempotency-Key": new_key()}, timeout=10)
    assert r.status_code == 201, r.text
    deadline, seen = time.time() + 10, set()
    while time.time() < deadline:
        seen = _trace_services(trace_id)
        if {"gateway", "booking", "notification"} <= seen:
            break
        time.sleep(0.5)
    assert {"gateway", "booking", "notification"} <= seen, f"trace seen only in {seen}"


def test_mask_pii():
    out = mask({"msg": "mail juan.cruz@example.com call 09171234567 or +639181234567",
                "password": "hunter2", "nested": {"Authorization": "Bearer x", "ok": 1}})
    assert "juan.cruz" not in out["msg"] and "j***@example.com" in out["msg"]
    assert out["msg"] == "mail j***@example.com call *******4567 or *********4567"
    assert out["password"] == "***" and out["nested"]["Authorization"] == "***" and out["nested"]["ok"] == 1
    tid = secrets.token_hex(16)
    assert mask(tid) == tid and re.fullmatch(r"[0-9a-f]{32}", mask(tid))
