"""B6-7a: x-error masked at rest, delayed retries through wait queues (every consumer), DLQs for booking's and
billing's older consumers. Needs the test stack (tools/test-stack.ps1): it sets RETRY_DELAYS_MS=500,500,500 and
turns on the `_test_fail` hooks (NOTIFICATION_TEST_FAULTS=1, CONSUMER_TEST_FAULTS=1)."""
import subprocess
import time
import uuid

import httpx
import pytest

from auth_helpers import GW, customer, flush_rate_limits
from b5_helpers import mails, put_in_queue, wait_mails
from helpers import NOTIFY, POC, RABBIT, RABBIT_AUTH, psql
from test_b3_outbox import reserve
from test_b5_dlq import confirmed_event, it

EMAIL = "jane.doe@example.com"
NUMBER = "09171234567"
NEW_DLQS = {"booking.payment.q.dlq": "booking.payment.q", "booking.fleet.q.dlq": "booking.fleet.q",
            "billing.booking.q.dlq": "billing.booking.q"}


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield


def wait_until(pred, what, timeout=30.0, step=0.3):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        got = pred()
        if got:
            return got
        time.sleep(step)
    raise AssertionError(f"timed out waiting for {what}")


def raw_dlq_message(queue, mid):
    """The stored dead letter as RabbitMQ holds it (management API; requeued, so nothing is taken away)."""
    r = httpx.post(f"{RABBIT}/queues/%2F/{queue}/get", auth=RABBIT_AUTH, timeout=15,
                   json={"count": 500, "ackmode": "ack_requeue_true", "encoding": "auto"})
    r.raise_for_status()
    return next((m for m in r.json() if m["properties"].get("message_id") == mid), None)


def failures(mid):
    return psql(f"SELECT attempt FROM notification.failures WHERE message_id = '{mid}' ORDER BY attempt").split()


def to_notification(payload, mid, routing_key="booking.test"):
    """Straight into notification.q (default exchange), as a relayed event would arrive there."""
    put_in_queue("notification.q", payload, mid, {"x-original-routing-key": routing_key})


# ---- A. x-error masked before it is stored -------------------------------------------------
def test_error_text_with_an_address_and_a_number_is_masked_in_the_dlq_header_the_table_and_the_api():
    mid = "b6-mask-" + uuid.uuid4().hex
    error = f"SMTPRecipientsRefused: {{'{EMAIL}': (550, 'no such user {NUMBER}')}}"
    to_notification({"test": "b6-mask", "_test_fail": {"times": 99, "error": error}}, mid)
    wait_until(lambda: failures(mid) == ["0", "1", "2", "3"], "4 failure rows")
    stored = psql(f"SELECT string_agg(error, ' | ') FROM notification.failures WHERE message_id = '{mid}'")
    assert EMAIL not in stored and NUMBER not in stored and "example.com" not in stored, stored
    assert "[email]" in stored and "[number]" in stored and "SMTPRecipientsRefused" in stored
    api = httpx.get(f"{NOTIFY}/v1/failures", params={"message_id": mid}, timeout=15)
    assert api.status_code == 200 and len(api.json()) == 4
    assert EMAIL not in api.text and NUMBER not in api.text
    raw = wait_until(lambda: raw_dlq_message("notification.dlq", mid), "the dead letter in notification.dlq")
    header = raw["properties"]["headers"]["x-error"]
    assert EMAIL not in header and NUMBER not in header and "[email]" in header and len(header) <= 500, header
    assert raw["properties"]["headers"]["x-retry"] == 3


# ---- B. delayed retries through the wait queues --------------------------------------------
CONSUMER_QUEUES = ["notification.q", "rental.booking.q", "booking.rental.q", "fleet.rental.q", "reporting.q",
                   "booking.payment.q", "booking.fleet.q", "billing.booking.q"]


@pytest.mark.parametrize("origin", CONSUMER_QUEUES)
def test_wait_queues_dead_letter_back_to_their_origin_queue(origin):
    for n in (1, 2, 3):
        r = httpx.get(f"{RABBIT}/queues/%2F/{origin}.wait.{n}", auth=RABBIT_AUTH, timeout=10)
        assert r.status_code == 200, (origin, n)
        q = r.json()
        assert q["durable"] and q["arguments"] == {"x-dead-letter-exchange": "",
                                                   "x-dead-letter-routing-key": origin}, q
        assert q.get("consumers", 0) == 0          # nobody reads them: messages only wait there, then expire back


def test_event_that_fails_twice_is_retried_and_mails_once_with_an_empty_dlq():
    c = customer()
    payload, res_id = confirmed_event(c)
    mid = f"booking.confirmed:{res_id}"
    payload["_test_fail"] = {"times": 2, "error": "ConnectionError: customer service down"}
    to_notification(payload, mid, "booking.confirmed")
    wait_mails(c["email"], "is confirmed")
    wait_until(lambda: failures(mid) == ["0", "1"], "failure rows of attempt 0 and 1")
    time.sleep(3.0)                                   # attempt 2 (after 500 ms) succeeds; nothing more happens
    assert failures(mid) == ["0", "1"]
    gap = float(psql(f"SELECT extract(epoch FROM max(failed_at) - min(failed_at)) FROM notification.failures "
                     f"WHERE message_id = '{mid}'"))
    assert gap >= 0.45, f"the retry did not wait (gap {gap:.2f} s)"
    assert len(mails(c["email"], "is confirmed")) == 1
    assert psql(f"SELECT count(*) || '|' || min(status) FROM notification.emails WHERE message_id = '{mid}'") == "1|SENT"
    assert raw_dlq_message("notification.dlq", mid) is None


def test_always_failing_event_ends_in_the_dlq_after_three_waits_and_does_not_hold_up_others():
    bad, good = "b6-bad-" + uuid.uuid4().hex, "b6-good-" + uuid.uuid4().hex
    to_notification({"test": "b6-bad", "_test_fail": {"times": 99, "error": "smtp down"}}, bad)
    to_notification({"test": "b6-good"}, good)
    wait_until(lambda: failures(bad) == ["0", "1", "2", "3"], "4 failure rows")
    raw = wait_until(lambda: raw_dlq_message("notification.dlq", bad), "the dead letter")
    assert raw["properties"]["headers"]["x-retry"] == 3
    assert not any(k.startswith("x-death") for k in raw["properties"]["headers"])
    spread = float(psql(f"SELECT extract(epoch FROM max(failed_at) - min(failed_at)) FROM notification.failures "
                        f"WHERE message_id = '{bad}'"))
    assert spread >= 1.4, f"3 waits of 500 ms expected, got {spread:.2f} s"
    # the good event, published after the bad one, was delivered before the bad one's last attempt
    assert psql(f"SELECT (SELECT delivered_at FROM notification.deliveries WHERE message_id = '{good}') < "
                f"(SELECT max(failed_at) FROM notification.failures WHERE message_id = '{bad}')") == "t"


# ---- C. DLQs for booking.payment.q, booking.fleet.q, billing.booking.q ---------------------
POISON = {
    "booking.payment.q": ({"reservation_id": "not-a-uuid"}, "billing.payment.confirmed"),
    # int() quotes the bad value in its error: proves shared/consume.py masks x-error before storing it
    "booking.fleet.q": ({"id": f"{EMAIL} {NUMBER}", "plate": "X"}, "fleet.vehicle.upserted"),
    "billing.booking.q": ({"reservation_id": "not-a-uuid"}, "booking.cancelled"),
}


@pytest.mark.parametrize("queue", list(POISON))
def test_poison_message_ends_in_its_dlq_after_the_retries_and_the_viewer_lists_it(queue):
    payload, rk = POISON[queue]
    mid = f"b6-poison-{queue}-{uuid.uuid4().hex}"
    t0 = time.monotonic()
    put_in_queue(queue, payload, mid, {"x-original-routing-key": rk})
    raw = wait_until(lambda: raw_dlq_message(f"{queue}.dlq", mid), f"the dead letter in {queue}.dlq", step=0.1)
    assert time.monotonic() - t0 >= 1.4, "3 retries with 500 ms waits expected before the DLQ"
    assert consumer_failures(SERVICE[queue], mid) == 4
    assert raw["properties"]["headers"]["x-retry"] == 3
    assert raw["properties"]["headers"]["x-original-routing-key"] == rk
    if queue == "booking.fleet.q":
        err = raw["properties"]["headers"]["x-error"]
        assert EMAIL not in err and NUMBER not in err and "[email]" in err and "[number]" in err, err
    h = it()["headers"]
    r = httpx.get(f"{GW}/api/v1/admin/dlq/{queue}.dlq/messages", headers=h, params={"limit": 100}, timeout=15)
    assert r.status_code == 200, r.text
    mine = next(i for i in r.json()["items"] if i["message_id"] == mid)
    assert mine["retries"] == 3 and mine["original_routing_key"] == rk and mine["error"]
    names = [i["queue"] for i in httpx.get(f"{GW}/api/v1/admin/dlq", headers=h, timeout=15).json()["items"]]
    assert f"{queue}.dlq" in names


SERVICE = {"booking.payment.q": "booking", "booking.fleet.q": "booking", "billing.booking.q": "billing"}


def consumer_failures(service, mid):
    """'consumer failed' log lines of shared/consume.py for one message (docker logs --tail; --since is unreliable)."""
    out = subprocess.run(["docker", "compose", "logs", "--no-color", "--tail", "300", service], cwd=POC,
                         capture_output=True, text=True).stdout
    return sum(1 for line in out.splitlines() if "consumer failed" in line and mid in line)


def test_converted_queue_retries_after_waits_and_applies_the_effect_once():
    """booking.payment.q: the handler runs, then the test hook fails attempts 0 and 1 (a blip after the commit);
    attempt 2 succeeds. The reservation is confirmed once, one booking.confirmed outbox row, nothing in the DLQ."""
    flush_rate_limits()
    res = reserve(customer())
    rid = res["reservation_id"]
    mid = "b6-pay-" + uuid.uuid4().hex
    put_in_queue("booking.payment.q", {"reservation_id": rid, "gatewayRef": "GW-B6-" + uuid.uuid4().hex[:8],
                                       "_test_fail": {"times": 2, "error": "ConnectionError: database blip"}},
                 mid, {"x-original-routing-key": "billing.payment.confirmed"})
    wait_until(lambda: psql(f"SELECT status FROM booking.reservations WHERE id = '{rid}'") == "CONFIRMED", "CONFIRMED")
    wait_until(lambda: consumer_failures("booking", mid) == 2, "two failed attempts")
    time.sleep(3.0)                                   # attempt 2 (after 2 x 500 ms) succeeds; nothing more happens
    assert consumer_failures("booking", mid) == 2
    for q in ("booking.payment.q.dlq", "booking.payment.q.wait.1", "booking.payment.q.wait.2",
              "booking.payment.q.wait.3"):
        assert raw_dlq_message(q, mid) is None, q
    assert psql(f"SELECT count(*) FROM booking.outbox WHERE message_id = 'booking.confirmed:{rid}'") == "1"
    assert psql(f"SELECT status FROM booking.reservations WHERE id = '{rid}'") == "CONFIRMED"


def _no_op_payload(queue):
    """A valid message whose effect is nothing (unknown reservation / older vehicle version)."""
    if queue == "booking.fleet.q":
        row = psql("SELECT plate || '|' || vehicle_class || '|' || branch || '|' || odometer_km || '|' || version "
                   "FROM booking.vehicles WHERE id = 1").split("|")
        return {"id": 1, "plate": row[0], "vehicle_class": row[1], "branch": row[2], "odometer_km": int(row[3]),
                "status": "MAINTENANCE", "version": int(row[4]) - 1}, "fleet.vehicle.upserted"
    rk = "billing.payment.confirmed" if queue == "booking.payment.q" else "booking.expired"
    return {"reservation_id": str(uuid.uuid4())}, rk


@pytest.mark.parametrize("dlq", list(NEW_DLQS))
def test_replay_goes_back_to_the_origin_queue_once(dlq):
    origin = NEW_DLQS[dlq]
    payload, rk = _no_op_payload(origin)
    before = psql("SELECT status || '/' || version FROM booking.vehicles WHERE id = 1")
    mid = f"b6-replay-{origin}-{uuid.uuid4().hex}"
    put_in_queue(dlq, payload, mid, {"x-error": "ConnectionError: db down", "x-retry": 3,
                                     "x-original-routing-key": rk})
    h = it()["headers"]
    r = httpx.post(f"{GW}/api/v1/admin/dlq/{dlq}/replay", headers=h, json={"message_id": mid}, timeout=30)
    assert r.status_code == 200 and r.json() == {"replayed": True, "message_id": mid, "queue": origin}, r.text
    time.sleep(2.5)                                    # consumed by the origin consumer; it does not die again
    assert raw_dlq_message(dlq, mid) is None
    assert httpx.post(f"{GW}/api/v1/admin/dlq/{dlq}/replay", headers=h, json={"message_id": mid},
                      timeout=30).status_code == 404
    # the version-checked vehicle copy ignored the older version
    assert psql("SELECT status || '/' || version FROM booking.vehicles WHERE id = 1") == before
    assert psql(f"SELECT count(*) FROM notification.audit_log WHERE action = 'dlq.replay' AND entity_id = '{mid}'") == "1"
