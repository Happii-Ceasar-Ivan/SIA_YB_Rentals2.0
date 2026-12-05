"""B3-4 (D-07, NFR-REL-001): an event committed with its change is delivered even if the
service dies before publishing it. Billing, booking and fleet in one run:

  1. RabbitMQ is stopped, so nothing can be published.
  2. A payment (billing), a cancel (booking) and a vehicle status change (fleet) commit.
     Their events sit in <schema>.outbox with published_at NULL.
  3. The three services are killed (SIGKILL): the crash between commit and publish.
  4. RabbitMQ and the services start again; the relays publish the stored events.
  5. Booking is CONFIRMED, the cancelled booking's invoice is VOID, booking's copy of the
     vehicle shows the new status.

This test stops and kills containers; it restores them in `finally`. Run it on its own
stack (never in parallel with another test run)."""
import subprocess
import time
import uuid

import httpx

from auth_helpers import GW, customer, flush_rate_limits, staff
from helpers import BILLING, BOOKING, POC, free_window, new_key, psql, signed_headers, webhook_bytes

SERVICES = ("billing", "booking", "fleet")
HEALTH = {"billing": "http://127.0.0.1:8002/health", "booking": "http://127.0.0.1:8001/health",
          "fleet": "http://127.0.0.1:8006/health"}


def compose(*args):
    r = subprocess.run(["docker", "compose", *args], cwd=POC, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return r.stdout


def wait_for(pred, timeout=60.0, step=0.25):
    t0 = time.monotonic()
    while time.monotonic() - t0 < timeout:
        try:
            if pred():
                return time.monotonic() - t0
        except (httpx.HTTPError, ValueError, KeyError):
            pass
        time.sleep(step)
    return None


def healthy(url):
    return httpx.get(url, timeout=2).status_code == 200


def rabbit_healthy():
    return "healthy" in compose("ps", "--format", "{{.Health}}", "rabbitmq")


def reserve(c):
    v, s, e = free_window()
    r = httpx.post(f"{GW}/api/v1/reservations", headers={**c["headers"], "Idempotency-Key": new_key()},
                   json={"vehicle_id": v, "start": s.isoformat(), "end": e.isoformat()}, timeout=15)
    assert r.status_code == 201 and r.json()["invoice_id"], r.text
    return r.json()


def unpublished(schema, message_id):
    return psql(f"SELECT count(*) FROM {schema}.outbox WHERE message_id = '{message_id}' "
                f"AND published_at IS NULL")


def test_events_survive_a_crash_between_commit_and_publish():
    flush_rate_limits()
    cust = customer()
    admin = staff("fleet_admin")
    to_pay, to_cancel = reserve(cust), reserve(cust)
    plate = "B3" + uuid.uuid4().hex[:6].upper()
    v = httpx.post(f"{GW}/api/v1/vehicles", headers=admin["headers"], timeout=15,
                   json={"plate": plate, "vehicle_class": "ECONOMY_SEDAN", "branch": "QC"})
    assert v.status_code == 201, v.text
    vid = v.json()["id"]
    assert wait_for(lambda: psql(f"SELECT status FROM booking.vehicles WHERE id = {vid}") == "AVAILABLE", 15)

    try:
        compose("stop", "rabbitmq")
        # 2. three committed changes while the broker is down
        ref = "GW-" + uuid.uuid4().hex
        body = webhook_bytes(to_pay["invoice_id"], to_pay["amount"], ref)
        r = httpx.post(f"{BILLING}/v1/webhooks/payments", content=body, headers=signed_headers(body), timeout=15)
        assert r.status_code == 200 and r.json()["invoice_status"] == "PAID", r.text
        r = httpx.post(f"{GW}/api/v1/reservations/{to_cancel['reservation_id']}/cancel",
                       headers=cust["headers"], timeout=15)
        assert r.status_code == 200, r.text
        r = httpx.patch(f"{GW}/api/v1/vehicles/{vid}", headers=admin["headers"], timeout=15,
                        json={"status": "MAINTENANCE"})
        assert r.status_code == 200, r.text
        version = psql(f"SELECT version FROM fleet.vehicles WHERE id = {vid}")
        ids = {"billing": f"billing.payment.confirmed:{ref}",
               "booking": f"booking.cancelled:{to_cancel['reservation_id']}",
               "fleet": f"fleet.vehicle.upserted:{vid}:{version}"}
        time.sleep(2)   # let the relays try (and fail) at least once
        for schema, mid in ids.items():
            assert unpublished(schema, mid) == "1", (schema, mid)

        # 3. crash: kill before the events were published
        compose("kill", *SERVICES)

        # 4. recover
        compose("start", "rabbitmq")
        assert wait_for(rabbit_healthy, 90) is not None, "rabbitmq did not come back"
        compose("start", "fleet")
        compose("start", "billing", "booking")
        for svc in SERVICES:
            assert wait_for(lambda: healthy(HEALTH[svc]), 90) is not None, f"{svc} did not come back"

        # 5. every event was delivered and applied
        t0 = time.monotonic()
        for schema, mid in ids.items():
            assert wait_for(lambda: unpublished(schema, mid) == "0", 60) is not None, (schema, mid)
        assert wait_for(lambda: httpx.get(f"{BOOKING}/v1/reservations/{to_pay['reservation_id']}",
                                          timeout=5).json()["status"] == "CONFIRMED", 60) is not None
        assert wait_for(lambda: httpx.get(f"{BILLING}/v1/invoices/{to_cancel['invoice_id']}",
                                          timeout=5).json()["status"] == "VOID", 60) is not None
        assert wait_for(lambda: psql(f"SELECT status FROM booking.vehicles WHERE id = {vid}") == "MAINTENANCE",
                        60) is not None
        print(f"B3-4 all three events applied {time.monotonic() - t0:.1f} s after the services were back")
    finally:
        compose("start", "rabbitmq")
        wait_for(rabbit_healthy, 90)
        compose("start", "fleet", "billing", "booking")
        for svc in SERVICES:
            wait_for(lambda: healthy(HEALTH[svc]), 90)
        flush_rate_limits()
        httpx.patch(f"{GW}/api/v1/vehicles/{vid}", headers=admin["headers"], timeout=15,
                    json={"status": "RETIRED"})
