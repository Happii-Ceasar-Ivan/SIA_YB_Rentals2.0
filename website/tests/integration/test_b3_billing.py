"""B3 billing and payments (FR-PAY-001..007, D-31, D-32, B3-1..B3-5). Needs the stack up.

The outbox crash test (B3-4) stops RabbitMQ and kills services; it lives in
test_b3_outbox.py so it can run on its own."""
import json
import re
import time
import uuid
from datetime import timedelta

import httpx
import pytest

from auth_helpers import GW, customer, flush_rate_limits, staff
from helpers import (BILLING, BOOKING, GATEWAY, drop_queue, free_window, new_key, psql, rabbit_publish,
                     reservation_body, sign, signed_headers, spy_messages, spy_queue, webhook_bytes)


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield


@pytest.fixture(scope="module")
def cust():
    flush_rate_limits()
    return customer()


@pytest.fixture(scope="module")
def other():
    flush_rate_limits()
    return customer()


@pytest.fixture(scope="module")
def owner():
    flush_rate_limits()
    return staff("owner_admin")


@pytest.fixture(scope="module")
def desk():
    flush_rate_limits()
    return staff("branch_staff", "QC")


def wait_for(pred, timeout=30.0, step=0.1):
    t0 = time.monotonic()
    while time.monotonic() - t0 < timeout:
        if pred():
            return time.monotonic() - t0
        time.sleep(step)
    return None


def reserve(c, **extra):
    v, s, e = free_window()
    r = httpx.post(f"{GW}/api/v1/reservations", headers={**c["headers"], "Idempotency-Key": new_key()},
                   json={"vehicle_id": v, "start": s.isoformat(), "end": e.isoformat(), **extra}, timeout=15)
    assert r.status_code == 201, r.text
    assert r.json()["invoice_id"], r.text
    return r.json()


def invoice(inv_id, headers=None):
    return httpx.get(f"{GW}/api/v1/invoices/{inv_id}", headers=headers, timeout=10) if headers else \
        httpx.get(f"{BILLING}/v1/invoices/{inv_id}", timeout=10)


def pay(inv_id, amount, ref=None, mode="valid"):
    g = httpx.post(f"{GATEWAY}/simulate/pay", timeout=15, json={
        "invoice_id": inv_id, "amount": amount, "gatewayRef": ref or "GW-" + uuid.uuid4().hex, "mode": mode})
    assert g.status_code == 200, g.text
    return g.json()


def status_of(res_id):
    return httpx.get(f"{BOOKING}/v1/reservations/{res_id}", timeout=10).json()["status"]


# ---- B3-1: invoice lines, server totals ---------------------------------------------------
def test_invoice_has_server_lines_matching_the_quote(cust):
    res = reserve(cust)
    inv = invoice(res["invoice_id"], cust["headers"]).json()
    assert inv["status"] == "PENDING" and inv["currency"] == "PHP"
    rental = [ln for ln in inv["lines"] if ln["code"] == "RENTAL"]
    assert len(rental) == 1 and rental[0]["amount"] == res["amount"]
    assert rental[0]["quantity"] * rental[0]["unit_amount"] == rental[0]["amount"]
    assert inv["amount"] == sum(ln["amount"] for ln in inv["lines"] if ln["amount"] is not None)
    assert "vehicle_class" not in rental[0]          # internal detail not exposed


def test_cross_branch_dropoff_line_is_shown_but_not_charged(cust):
    v, s, e = free_window()
    branch = psql(f"SELECT branch FROM booking.vehicles WHERE id = {v}")
    other_branch = next(b for b in ("QC", "MKT", "NAIA") if b != branch)
    r = httpx.post(f"{GW}/api/v1/reservations", headers={**cust["headers"], "Idempotency-Key": new_key()},
                   json={"vehicle_id": v, "start": s.isoformat(), "end": e.isoformat(),
                         "return_branch": other_branch}, timeout=15)
    assert r.status_code == 201, r.text
    inv = invoice(r.json()["invoice_id"], cust["headers"]).json()
    drop = [ln for ln in inv["lines"] if ln["code"] == "DROPOFF"]
    assert len(drop) == 1 and drop[0]["from"] == branch and drop[0]["to"] == other_branch
    if drop[0]["amount"] is None:                    # BR8 amounts still OPEN (D-23/D-27)
        assert inv["amount"] == next(ln["amount"] for ln in inv["lines"] if ln["code"] == "RENTAL")


def _invoice_body(**over):
    v, s, e = free_window()
    vehicle = psql(f"SELECT vehicle_class || ',' || branch FROM booking.vehicles WHERE id = {v}").split(",")
    rate = httpx.get(f"{GW}/api/v1/rates").json()
    daily = next(x["daily_rate"] for c in rate["classes"] if c["vehicle_class"] == vehicle[0]
                 for x in c["rates"] if x["branch"] == vehicle[1])       # B7: priced at the pickup branch
    body = {"reservation_id": str(uuid.uuid4()), "amount": str(daily * 3), "customer_id": "cust-b3",
            "branch": vehicle[1], "return_branch": vehicle[1], "vehicle_class": vehicle[0],
            "start": s.isoformat(), "end": e.isoformat()}
    return body | over


def test_billing_recomputes_the_amount_booking_sends():
    good = _invoice_body()
    r = httpx.post(f"{BILLING}/internal/v1/invoices", json=good, timeout=10)
    assert r.status_code == 201, r.text
    first = r.json()["invoice_id"]
    bad = _invoice_body(amount="1.00")
    r = httpx.post(f"{BILLING}/internal/v1/invoices", json=bad, timeout=10)
    assert r.status_code == 422 and r.json()["title"] == "Amount mismatch"
    assert psql(f"SELECT count(*) FROM billing.invoices WHERE reservation_id = '{bad['reservation_id']}'") == "0"
    # Same reservation twice: the first invoice is returned, no second set of lines.
    again = httpx.post(f"{BILLING}/internal/v1/invoices", json=good, timeout=10)
    assert again.status_code == 201 and again.json()["invoice_id"] == first
    assert psql(f"SELECT count(*) FROM billing.invoice_lines WHERE invoice_id = '{first}'") == "1"


def test_browser_cannot_set_amounts(cust):
    """Amounts sent by the browser are ignored (reservation) or refused (waiver has no amount)."""
    v, s, e = free_window()
    r = httpx.post(f"{GW}/api/v1/reservations", headers={**cust["headers"], "Idempotency-Key": new_key()},
                   json={"vehicle_id": v, "start": s.isoformat(), "end": e.isoformat(), "amount": 1}, timeout=15)
    assert r.status_code == 201 and r.json()["amount"] > 1
    assert invoice(r.json()["invoice_id"]).json()["amount"] == r.json()["amount"]


# ---- B3-3: webhook replay window (D-32) -----------------------------------------------------
def _post_webhook(body, headers):
    return httpx.post(f"{BILLING}/v1/webhooks/payments", content=body, headers=headers, timeout=10)


@pytest.fixture
def fresh_invoice():
    v, s, e = free_window()
    r = httpx.post(f"{BOOKING}/v1/reservations", json=reservation_body(v, s, e),
                   headers={"Idempotency-Key": new_key()}, timeout=10)
    assert r.status_code == 201, r.text
    return r.json()


@pytest.mark.parametrize("offset", [-360, 360])
def test_webhook_outside_window_is_401(fresh_invoice, offset):
    body = webhook_bytes(fresh_invoice["invoice_id"], fresh_invoice["amount"], "GW-" + uuid.uuid4().hex)
    r = _post_webhook(body, signed_headers(body, ts=int(time.time()) + offset))
    assert r.status_code == 401 and r.json()["title"] == "Stale webhook"
    assert invoice(fresh_invoice["invoice_id"]).json()["payments"] == []


def test_webhook_inside_window_is_accepted(fresh_invoice):
    body = webhook_bytes(fresh_invoice["invoice_id"], fresh_invoice["amount"], "GW-" + uuid.uuid4().hex)
    r = _post_webhook(body, signed_headers(body, ts=int(time.time()) - 240))
    assert r.status_code == 200 and r.json()["invoice_status"] == "PAID", r.text


def test_webhook_timestamp_swapped_after_signing_is_401(fresh_invoice):
    body = webhook_bytes(fresh_invoice["invoice_id"], fresh_invoice["amount"], "GW-" + uuid.uuid4().hex)
    old = int(time.time()) - 3600
    headers = signed_headers(body, ts=old)
    headers["X-Timestamp"] = str(int(time.time()))      # replay an old capture with a fresh time
    assert _post_webhook(body, headers).status_code == 401


def test_webhook_old_body_only_signature_is_401(fresh_invoice):
    import hashlib
    import hmac as _h
    from helpers import SECRET
    body = webhook_bytes(fresh_invoice["invoice_id"], fresh_invoice["amount"], "GW-" + uuid.uuid4().hex)
    headers = {"Content-Type": "application/json", "X-Timestamp": str(int(time.time())),
               "X-Signature": _h.new(SECRET, body, hashlib.sha256).hexdigest()}
    assert _post_webhook(body, headers).status_code == 401


@pytest.mark.parametrize("ts", [None, "", "abc", "1e9", "-5", "１７００"])
def test_webhook_missing_or_bad_timestamp_is_401(fresh_invoice, ts):
    body = webhook_bytes(fresh_invoice["invoice_id"], fresh_invoice["amount"], "GW-" + uuid.uuid4().hex)
    headers = {"Content-Type": "application/json"}
    if ts is not None:
        headers["X-Timestamp"] = ts
        headers["X-Signature"] = sign(body, ts)          # correctly signed, but not a valid time
    else:
        headers["X-Signature"] = sign(body, int(time.time()))
    assert httpx.post(f"{BILLING}/v1/webhooks/payments", content=body,
                      headers={k: v.encode("utf-8") for k, v in headers.items()}, timeout=10).status_code == 401


def test_mock_gateway_stale_mode_is_rejected(fresh_invoice):
    out = pay(fresh_invoice["invoice_id"], fresh_invoice["amount"], mode="stale_timestamp")
    assert out["sent"][0]["status_code"] == 401
    assert invoice(fresh_invoice["invoice_id"]).json()["status"] == "PENDING"


def test_replayed_webhook_inside_window_has_no_second_effect(fresh_invoice):
    spy = spy_queue("billing.payment.confirmed")
    try:
        ref = "GW-" + uuid.uuid4().hex
        body = webhook_bytes(fresh_invoice["invoice_id"], fresh_invoice["amount"], ref)
        headers = signed_headers(body)
        first, second = _post_webhook(body, headers), _post_webhook(body, headers)   # exact replay
        assert first.status_code == second.status_code == 200
        assert second.json()["duplicate"] is True
        time.sleep(1.5)
        assert len([m for m in spy_messages(spy) if ref in m["payload"]]) == 1
        assert psql(f"SELECT count(*) FROM billing.payments WHERE gateway_ref = '{ref}'") == "1"
    finally:
        drop_queue(spy)


# ---- B3-2: checkout (FR-PAY-001/003/007) ----------------------------------------------------
def test_checkout_page_pays_and_confirms_within_60s(cust):
    res = reserve(cust)
    r = httpx.post(f"{GW}/api/v1/invoices/{res['invoice_id']}/checkout", headers=cust["headers"], timeout=15)
    assert r.status_code == 200, r.text
    url = r.json()["checkout_url"]
    assert r.json()["amount"] == res["amount"]
    page = httpx.get(url, timeout=10)
    assert page.status_code == 200 and "TEST MODE" in page.text
    assert re.search(r"card number", page.text, re.I) and not re.search(r'name="(card|pan|cvv|cvc)', page.text, re.I)
    t0 = time.monotonic()
    done = httpx.post(url + "/pay", content="provider=CARD&action=pay",
                      headers={"Content-Type": "application/x-www-form-urlencoded"}, timeout=15)
    assert done.status_code == 303
    loc = done.headers["location"]
    assert loc.startswith("http") and "/booking/payment-return?" in loc and "status=success" in loc
    assert wait_for(lambda: status_of(res["reservation_id"]) == "CONFIRMED", 60) is not None
    print(f"B3-2 checkout pay -> CONFIRMED in {(time.monotonic() - t0) * 1000:.0f} ms")
    inv = invoice(res["invoice_id"], cust["headers"]).json()
    assert inv["status"] == "PAID" and inv["payments"][0]["provider"] == "CARD"
    # Pressing pay again is the same payment (same gatewayRef), not a second charge.
    again = httpx.post(url + "/pay", content="provider=CARD&action=pay",
                       headers={"Content-Type": "application/x-www-form-urlencoded"}, timeout=15)
    assert again.status_code == 303
    assert len(invoice(res["invoice_id"]).json()["payments"]) == 1
    # FR-PAY-007: only ref, amount, provider, time are stored.
    cols = psql("SELECT string_agg(column_name, ',' ORDER BY column_name) FROM information_schema.columns "
                "WHERE table_schema = 'billing' AND table_name = 'payments'")
    assert cols == "amount,gateway_ref,id,invoice_id,provider,received_at"
    # Paid now: no second checkout.
    r = httpx.post(f"{GW}/api/v1/invoices/{res['invoice_id']}/checkout", headers=cust["headers"], timeout=15)
    assert r.status_code == 409


def test_checkout_cancel_returns_without_paying(cust):
    res = reserve(cust)
    url = httpx.post(f"{GW}/api/v1/invoices/{res['invoice_id']}/checkout", headers=cust["headers"],
                     timeout=15).json()["checkout_url"]
    done = httpx.post(url + "/pay", content="action=cancel",
                      headers={"Content-Type": "application/x-www-form-urlencoded"}, timeout=15)
    assert done.status_code == 303 and "status=cancelled" in done.headers["location"]
    assert invoice(res["invoice_id"]).json()["payments"] == []


def test_checkout_token_cannot_be_forged(cust):
    res = reserve(cust)
    url = httpx.post(f"{GW}/api/v1/invoices/{res['invoice_id']}/checkout", headers=cust["headers"],
                     timeout=15).json()["checkout_url"]
    base, token = url.rsplit("/", 1)
    data, sig = token.split(".", 1)
    forged = f"{base}/{data}.{'0' * len(sig)}"
    assert httpx.get(forged, timeout=10).status_code == 404
    assert httpx.post(forged + "/pay", content="action=pay", timeout=10).status_code == 404


def test_checkout_only_for_the_owner(cust, other, desk):
    res = reserve(cust)
    path = f"{GW}/api/v1/invoices/{res['invoice_id']}/checkout"
    assert httpx.post(path, headers=other["headers"], timeout=10).status_code == 404
    assert httpx.post(path, headers=desk["headers"], timeout=10).status_code == 403
    assert httpx.post(path, timeout=10).status_code == 401


# ---- D-31: void, refunds -------------------------------------------------------------------
def _cancel(c, res_id):
    return httpx.post(f"{GW}/api/v1/reservations/{res_id}/cancel", headers=c["headers"], timeout=10)


def test_cancel_unpaid_booking_voids_invoice(cust):
    res = reserve(cust)
    assert _cancel(cust, res["reservation_id"]).status_code == 200
    assert wait_for(lambda: invoice(res["invoice_id"]).json()["status"] == "VOID") is not None
    inv = invoice(res["invoice_id"], cust["headers"]).json()
    assert inv["void_reason"] == "CANCELLED" and inv["voided_at"]
    assert httpx.post(f"{GW}/api/v1/invoices/{res['invoice_id']}/checkout", headers=cust["headers"],
                      timeout=10).status_code == 409


def test_cancel_paid_booking_refunds_in_full_once(cust):
    spy = spy_queue("billing.refund.completed")
    try:
        res = reserve(cust)
        pay(res["invoice_id"], res["amount"])
        assert wait_for(lambda: status_of(res["reservation_id"]) == "CONFIRMED") is not None
        c = _cancel(cust, res["reservation_id"])
        assert c.status_code == 200 and c.json()["previous_status"] == "CONFIRMED"
        assert wait_for(lambda: invoice(res["invoice_id"]).json()["status"] == "REFUNDED") is not None
        inv = invoice(res["invoice_id"], cust["headers"]).json()
        assert len(inv["refunds"]) == 1
        ref = inv["refunds"][0]
        assert ref["status"] == "REFUNDED" and ref["amount"] == res["amount"] and ref["reason"] == "CANCELLED"
        # The same booking.cancelled delivered again (at-least-once): no second refund.
        rabbit_publish("booking.cancelled", {"reservation_id": res["reservation_id"], "reason": "CUSTOMER",
                                             "previous_status": "CONFIRMED"},
                       message_id=f"booking.cancelled:{res['reservation_id']}")
        time.sleep(2)
        assert psql(f"SELECT count(*) FROM billing.refunds WHERE invoice_id = '{res['invoice_id']}'") == "1"
        assert len([m for m in spy_messages(spy) if res["invoice_id"] in m["payload"]]) == 1
        actions = psql(f"SELECT string_agg(action, ',' ORDER BY id) FROM billing.audit_log "
                       f"WHERE entity_id = '{res['invoice_id']}'")
        assert actions == "invoice.create,payment.received,refund.request,refund.completed"
    finally:
        drop_queue(spy)


def test_payment_after_hold_expiry_is_refunded(cust):
    res = reserve(cust)
    psql(f"UPDATE booking.reservations SET created_at = now() - interval '1 hour' "
         f"WHERE id = '{res['reservation_id']}'")
    assert httpx.post(f"{BOOKING}/internal/v1/holds/sweep", timeout=10).status_code == 200
    assert wait_for(lambda: invoice(res["invoice_id"]).json()["status"] == "VOID") is not None
    assert invoice(res["invoice_id"]).json()["void_reason"] == "HOLD_EXPIRED"
    out = pay(res["invoice_id"], res["amount"])          # the customer paid too late
    assert out["sent"][0]["status_code"] == 200 and out["sent"][0]["body"]["refund"] == "PENDING"
    assert wait_for(lambda: invoice(res["invoice_id"]).json()["status"] == "REFUNDED") is not None
    inv = invoice(res["invoice_id"]).json()
    assert [r["reason"] for r in inv["refunds"]] == ["INVOICE_VOID"] and inv["refunds"][0]["status"] == "REFUNDED"
    assert status_of(res["reservation_id"]) == "CANCELLED"   # never resurrected


def test_payment_confirmed_then_expiry_event_refunds(cust):
    """Race: billing marks PAID, then sees booking.expired for the same booking -> refund."""
    res = reserve(cust)
    psql(f"UPDATE booking.reservations SET status = 'CANCELLED', cancel_reason = 'HOLD_EXPIRED', "
         f"cancelled_at = now() WHERE id = '{res['reservation_id']}'")
    pay(res["invoice_id"], res["amount"])
    assert invoice(res["invoice_id"]).json()["status"] == "PAID"
    rabbit_publish("booking.expired", {"reservation_id": res["reservation_id"], "reason": "HOLD_EXPIRED"},
                   message_id=f"booking.expired:{res['reservation_id']}")
    assert wait_for(lambda: invoice(res["invoice_id"]).json()["status"] == "REFUNDED") is not None
    assert invoice(res["invoice_id"]).json()["refunds"][0]["reason"] == "HOLD_EXPIRED"


def test_refund_webhook_must_match_the_refund(cust):
    res = reserve(cust)
    pay(res["invoice_id"], res["amount"])
    assert wait_for(lambda: status_of(res["reservation_id"]) == "CONFIRMED") is not None
    # Forge-proof: a correctly signed refund webhook for an unknown refund id does nothing.
    body = json.dumps({"type": "refund", "refund_id": str(uuid.uuid4()), "refundRef": "RF-x",
                       "gatewayRef": "GW-x", "invoice_id": res["invoice_id"], "amount": res["amount"],
                       "status": "REFUNDED"}).encode()
    assert _post_webhook(body, signed_headers(body)).status_code == 404
    assert invoice(res["invoice_id"]).json()["status"] == "PAID"


# ---- B3-5: waivers (FR-PAY-005) -------------------------------------------------------------
def _penalty(inv_id, hours=2.5):
    r = httpx.post(f"{BILLING}/internal/v1/invoices/{inv_id}/lines", json={"code": "PENALTY", "hours_late": hours},
                   timeout=10)
    assert r.status_code == 201, r.text
    return next(ln for ln in r.json()["lines"] if ln["code"] == "PENALTY")


def test_penalty_line_is_computed_by_billing(cust):
    res = reserve(cust)
    line = _penalty(res["invoice_id"], 2.5)
    vclass = psql(f"SELECT v.vehicle_class FROM booking.reservations r JOIN booking.vehicles v ON v.id = r.vehicle_id "
                  f"WHERE r.id = '{res['reservation_id']}'")
    hourly = {"ECONOMY_SEDAN": 150, "FAMILY_SUV": 300, "PREMIUM_VAN": 450}[vclass]
    assert line["quantity"] == 3 and line["amount"] == 3 * hourly           # BR2: hours rounded up
    assert invoice(res["invoice_id"]).json()["amount"] == res["amount"] + 3 * hourly


def test_penalty_with_unknown_rate_is_422_not_500(cust):
    res = reserve(cust)
    inv = res["invoice_id"]
    psql(f"UPDATE billing.invoice_lines SET details = jsonb_set(details, '{{vehicle_class}}', '\"NO_SUCH_CLASS\"') "
         f"WHERE invoice_id = '{inv}' AND code = 'RENTAL'")
    r = httpx.post(f"{BILLING}/internal/v1/invoices/{inv}/lines", json={"code": "PENALTY", "hours_late": 1},
                   timeout=10)
    assert r.status_code == 422 and r.json()["title"] == "Unknown vehicle class", r.text
    assert psql(f"SELECT count(*) FROM billing.invoice_lines WHERE invoice_id = '{inv}' AND code = 'PENALTY'") == "0"


def test_owner_admin_waives_a_fee_with_reason_and_audit(cust, owner):
    res = reserve(cust)
    line = _penalty(res["invoice_id"])
    r = httpx.post(f"{GW}/api/v1/invoices/{res['invoice_id']}/waivers", headers=owner["headers"],
                   json={"line_id": line["id"], "reason": "Typhoon signal no. 2, roads closed"}, timeout=10)
    assert r.status_code == 200, r.text
    inv = r.json()
    waiver = next(ln for ln in inv["lines"] if ln["code"] == "WAIVER")
    assert waiver["amount"] == -line["amount"] and waiver["waives_line_id"] == line["id"]
    assert waiver["reason"].startswith("Typhoon")
    assert inv["amount"] == res["amount"]
    audit = json.loads(psql(f"SELECT details::text FROM billing.audit_log WHERE action = 'invoice.waiver' "
                            f"AND entity_id = '{res['invoice_id']}'"))
    assert audit["line_id"] == line["id"] and audit["reason"].startswith("Typhoon")
    assert psql(f"SELECT actor FROM billing.audit_log WHERE action = 'invoice.waiver' "
                f"AND entity_id = '{res['invoice_id']}'") == owner["user_id"]
    # The customer sees the waiver line but not the internal reason.
    cust_view = invoice(res["invoice_id"], cust["headers"]).json()
    assert "reason" not in next(ln for ln in cust_view["lines"] if ln["code"] == "WAIVER")
    # Twice -> 409
    again = httpx.post(f"{GW}/api/v1/invoices/{res['invoice_id']}/waivers", headers=owner["headers"],
                       json={"line_id": line["id"], "reason": "Typhoon signal no. 2, roads closed"}, timeout=10)
    assert again.status_code == 409


def test_waiver_needs_owner_admin(cust, desk):
    res = reserve(cust)
    line = _penalty(res["invoice_id"])
    body = {"line_id": line["id"], "reason": "Customer complained loudly"}
    path = f"/v1/invoices/{res['invoice_id']}/waivers"
    assert httpx.post(GW + "/api" + path, headers=desk["headers"], json=body, timeout=10).status_code == 403
    assert httpx.post(GW + "/api" + path, headers=cust["headers"], json=body, timeout=10).status_code == 403
    # Service re-checks the role even if a request reached it directly.
    direct = httpx.post(BILLING + path, json=body, timeout=10,
                        headers={"X-User-Id": cust["user_id"], "X-User-Role": "customer"})
    assert direct.status_code == 403
    assert psql(f"SELECT count(*) FROM billing.invoice_lines WHERE invoice_id = '{res['invoice_id']}' "
                f"AND code = 'WAIVER'") == "0"


def test_waiver_rules(cust, owner):
    res = reserve(cust)
    lines = invoice(res["invoice_id"]).json()["lines"]
    rental = next(ln for ln in lines if ln["code"] == "RENTAL")
    path = f"{GW}/api/v1/invoices/{res['invoice_id']}/waivers"
    r = httpx.post(path, headers=owner["headers"], json={"line_id": rental["id"], "reason": "Friend of owner"})
    assert r.status_code == 422                                           # rental is not a fee
    line = _penalty(res["invoice_id"])
    assert httpx.post(path, headers=owner["headers"], json={"line_id": line["id"], "reason": " no "}).status_code == 422
    ok = httpx.post(path, headers=owner["headers"],
                    json={"line_id": line["id"], "reason": "Valid reason here", "amount": 1})
    assert ok.status_code == 200 and ok.json()["amount"] == res["amount"]   # a sent amount is ignored
    assert httpx.post(path, headers=owner["headers"],
                      json={"line_id": 999999999, "reason": "Valid reason here"}).status_code == 404


# ---- review fixes: money is never held, mock gateway API needs its key ---------------------
def test_second_payment_on_paid_invoice_is_refunded_invoice_stays_paid(cust):
    res = reserve(cust)
    pay(res["invoice_id"], res["amount"])
    out = pay(res["invoice_id"], res["amount"])                 # another gatewayRef: a double charge
    body = out["sent"][0]["body"]
    assert body["already_paid"] is True and body["refund"] == "PENDING"
    assert wait_for(lambda: [r["status"] for r in invoice(res["invoice_id"]).json()["refunds"]] == ["REFUNDED"])
    inv = invoice(res["invoice_id"]).json()
    assert inv["status"] == "PAID" and len(inv["payments"]) == 2
    assert inv["refunds"][0]["reason"] == "DUPLICATE_PAYMENT" and inv["refunds"][0]["amount"] == res["amount"]
    assert status_of(res["reservation_id"]) == "CONFIRMED"


def test_wrong_amount_payment_is_refunded_invoice_stays_pending(cust):
    res = reserve(cust)
    out = pay(res["invoice_id"], res["amount"] - 1)
    assert out["sent"][0]["status_code"] == 422
    assert wait_for(lambda: [r["status"] for r in invoice(res["invoice_id"]).json()["refunds"]] == ["REFUNDED"])
    inv = invoice(res["invoice_id"]).json()
    assert inv["status"] == "PENDING" and inv["refunds"][0]["reason"] == "AMOUNT_MISMATCH"
    assert status_of(res["reservation_id"]) == "PENDING_PAYMENT"


@pytest.mark.parametrize("path,body", [
    ("/v1/refunds", {"refund_id": str(uuid.uuid4()), "gatewayRef": "GW-x", "invoice_id": str(uuid.uuid4()),
                     "amount": "100.00"}),
    ("/v1/checkout-sessions", {"invoice_id": str(uuid.uuid4()), "reservation_id": str(uuid.uuid4()),
                               "amount": "1.00", "currency": "PHP"})])
def test_mock_gateway_server_api_needs_the_internal_key(path, body):
    assert httpx.post(GATEWAY + path, json=body, timeout=10).status_code == 401
    assert httpx.post(GATEWAY + path, json=body, timeout=10,
                      headers={"Authorization": "Bearer " + "0" * 64}).status_code == 401
