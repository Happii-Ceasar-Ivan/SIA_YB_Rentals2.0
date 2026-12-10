"""B5-2 dead-letter viewer and replay (FR-NOTIF-003): it_admin only, audited, branch-blind, replay delivers once.
Needs the stack up. Dead letters are seeded by publishing straight into the DLQ."""
import time
import uuid

import httpx
import pytest

from auth_helpers import GW, customer, flush_rate_limits, staff
from b5_helpers import mails, put_in_queue, wait_mails
from helpers import psql, queue_depth

DLQS = ["notification.dlq", "rental.booking.q.dlq", "booking.rental.q.dlq", "fleet.rental.q.dlq", "reporting.q.dlq",
        "booking.payment.q.dlq", "booking.fleet.q.dlq", "billing.booking.q.dlq",
        "booking.customer.q.dlq", "billing.customer.q.dlq", "rental.customer.q.dlq",
        "notification.customer.q.dlq"]   # B6-7a: + 3; B7-6c: + 4
_cache: dict = {}


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield


def who(role, branch=None):
    hit = _cache.get(role)
    if hit is None or time.monotonic() - hit[0] > 600:      # access tokens live 15 min, a full run is 28
        flush_rate_limits()
        _cache[role] = (time.monotonic(), staff(role, branch))
    return _cache[role][1]


def it():
    return who("it_admin")


def seed_dead_letter(queue, payload, message_id, routing_key):
    put_in_queue(queue, payload, message_id, {"x-error": "ConnectionError: smtp down", "x-retry": 3,
                                              "x-original-routing-key": routing_key})


def confirmed_event(cust, res_id=None):
    res_id = res_id or str(uuid.uuid4())
    return {"reservation_id": res_id, "customer_id": cust["user_id"], "vehicle_id": 1,
            "start": "2030-03-01T08:00:00+08:00", "end": "2030-03-02T08:00:00+08:00", "pickup_branch": "QC",
            "return_branch": "QC", "vehicle_class": "ECONOMY_SEDAN", "plate": "DLQ123", "gatewayRef": "GW-x",
            "email": "someone@example.com"}, res_id


def test_only_it_admin_may_look_or_replay():
    flush_rate_limits()
    cust = customer()
    for acct in (cust, who("branch_staff", "QC"), who("fleet_admin"), who("owner_admin")):
        h = acct["headers"]
        assert httpx.get(f"{GW}/api/v1/admin/dlq", headers=h, timeout=15).status_code == 403
        assert httpx.get(f"{GW}/api/v1/admin/dlq/notification.dlq/messages", headers=h, timeout=15).status_code == 403
        assert httpx.post(f"{GW}/api/v1/admin/dlq/notification.dlq/replay", headers=h, json={"message_id": "x"},
                          timeout=15).status_code == 403
    assert httpx.get(f"{GW}/api/v1/admin/dlq", timeout=15).status_code == 401
    r = httpx.get(f"{GW}/api/v1/admin/dlq", headers=it()["headers"], timeout=15)
    assert r.status_code == 200 and [i["queue"] for i in r.json()["items"]] == DLQS


def test_the_service_itself_refuses_a_call_without_a_person():
    """Direct call on the local port, no identity headers: refused too (every look must name an it_admin)."""
    assert httpx.get("http://127.0.0.1:8004/v1/admin/dlq", timeout=10).status_code == 403


def test_unknown_queues_are_404_and_nothing_else_can_be_reached():
    h = it()["headers"]
    for q in ("notification.q", "booking.payment.q", "nope"):
        assert httpx.get(f"{GW}/api/v1/admin/dlq/{q}/messages", headers=h, timeout=15).status_code == 404
        assert httpx.post(f"{GW}/api/v1/admin/dlq/{q}/replay", headers=h, json={"message_id": "x"},
                          timeout=15).status_code == 404
    assert httpx.get(f"{GW}/api/v1/admin/dlq/..%2Fx/messages", headers=h, timeout=15).status_code == 404
    assert httpx.get(f"{GW}/api/v1/admin/dlq/notification.dlq/messages", headers=h, params={"limit": 0}, timeout=15).status_code == 422
    assert httpx.get(f"{GW}/api/v1/admin/dlq/notification.dlq/messages", headers=h,
                     params={"limit": 100, "offset": 450}, timeout=15).status_code == 422


def test_peek_shows_error_and_routing_key_redacts_personal_fields_and_keeps_the_message():
    c = customer()
    payload, res_id = confirmed_event(c)
    mid = f"booking.confirmed:{res_id}"
    seed_dead_letter("notification.dlq", payload, mid, "booking.confirmed")
    before = queue_depth("notification.dlq")
    r = httpx.get(f"{GW}/api/v1/admin/dlq/notification.dlq/messages", headers=it()["headers"],
                  params={"limit": 100}, timeout=15)
    assert r.status_code == 200, r.text
    mine = next(i for i in r.json()["items"] if i["message_id"] == mid)
    assert mine["error"] == "ConnectionError: smtp down" and mine["original_routing_key"] == "booking.confirmed"
    assert mine["retries"] == 3 and mine["body"]["email"] == "[removed]" and mine["body"]["plate"] == "DLQ123"
    assert "someone@example.com" not in r.text
    assert queue_depth("notification.dlq") == before                      # looking does not take anything away
    assert psql(f"SELECT count(*) FROM notification.audit_log WHERE action = 'dlq.peek' "
                f"AND actor = '{it()['user_id']}' AND entity_id = 'notification.dlq'") != "0"
    # paging: offset skips, limit caps
    page = httpx.get(f"{GW}/api/v1/admin/dlq/notification.dlq/messages", headers=it()["headers"],
                     params={"limit": 1, "offset": 0}, timeout=15).json()
    assert len(page["items"]) == 1
    # clean up so later tests start from the same depth
    httpx.post(f"{GW}/api/v1/admin/dlq/notification.dlq/replay", headers=it()["headers"],
               json={"message_id": mid}, timeout=15)


def test_replay_delivers_once_even_if_the_same_message_dies_again():
    c = customer()
    payload, res_id = confirmed_event(c)
    mid = f"booking.confirmed:{res_id}"
    h = it()["headers"]
    seed_dead_letter("notification.dlq", payload, mid, "booking.confirmed")
    r = httpx.post(f"{GW}/api/v1/admin/dlq/notification.dlq/replay", headers=h, json={"message_id": mid}, timeout=30)
    assert r.status_code == 200 and r.json() == {"replayed": True, "message_id": mid, "queue": "notification.q"}
    wait_mails(c["email"], "is confirmed")
    # it left the DLQ: a second replay of the same id finds nothing
    again = httpx.post(f"{GW}/api/v1/admin/dlq/notification.dlq/replay", headers=h, json={"message_id": mid}, timeout=30)
    assert again.status_code == 404
    # the broker dead-letters the same message id a second time (a duplicate): the replay is accepted but nothing is re-sent
    seed_dead_letter("notification.dlq", payload, mid, "booking.confirmed")
    assert httpx.post(f"{GW}/api/v1/admin/dlq/notification.dlq/replay", headers=h, json={"message_id": mid},
                      timeout=30).status_code == 200
    time.sleep(2.5)
    assert len(mails(c["email"], "is confirmed")) == 1
    assert psql(f"SELECT count(*) FROM notification.emails WHERE message_id = '{mid}'") == "1"
    assert psql(f"SELECT count(*) FROM notification.audit_log WHERE action = 'dlq.replay' AND entity_id = '{mid}' "
                f"AND actor = '{it()['user_id']}'") == "2"


def test_replay_goes_back_to_the_queue_it_came_from():
    """A dead letter of rental.booking.q returns to rental.booking.q (not to notification)."""
    h = it()["headers"]
    mid = "booking.cancelled:" + str(uuid.uuid4())
    seed_dead_letter("rental.booking.q.dlq", {"reservation_id": str(uuid.uuid4()), "vehicle_id": 1}, mid,
                     "booking.cancelled")
    r = httpx.post(f"{GW}/api/v1/admin/dlq/rental.booking.q.dlq/replay", headers=h, json={"message_id": mid}, timeout=30)
    assert r.status_code == 200 and r.json()["queue"] == "rental.booking.q"
    # the consumer takes it (an unknown reservation is a no-op there); it is no longer waiting in the DLQ
    def gone():
        page = httpx.get(f"{GW}/api/v1/admin/dlq/rental.booking.q.dlq/messages", headers=h, params={"limit": 100},
                         timeout=15).json()
        return mid not in [i["message_id"] for i in page["items"]]
    deadline = time.monotonic() + 20
    while not gone():
        assert time.monotonic() < deadline, "the replayed message came back to the DLQ"
        time.sleep(0.5)


def test_error_text_does_not_show_an_address_or_a_long_number():
    mid = "booking.confirmed:" + str(uuid.uuid4())
    put_in_queue("notification.dlq", {"reservation_id": str(uuid.uuid4())}, mid,
                 {"x-error": "SMTPRecipientsRefused: {'jane.doe@example.com': (550, 'no such user 09171234567')}",
                  "x-retry": 3, "x-original-routing-key": "booking.confirmed"})
    r = httpx.get(f"{GW}/api/v1/admin/dlq/notification.dlq/messages", headers=it()["headers"], params={"limit": 100}, timeout=15)
    mine = next(i for i in r.json()["items"] if i["message_id"] == mid)
    assert "jane.doe@example.com" not in mine["error"] and "09171234567" not in mine["error"]
    assert "[email]" in mine["error"] and "[number]" in mine["error"]
    httpx.post(f"{GW}/api/v1/admin/dlq/notification.dlq/replay", headers=it()["headers"], json={"message_id": mid}, timeout=15)
