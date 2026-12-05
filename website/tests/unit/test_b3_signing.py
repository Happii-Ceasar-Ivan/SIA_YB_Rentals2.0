"""B3 unit tests: webhook signature + replay window (D-32, shared/webhooks.py, used by both
billing and the mock gateway). Checkout-token forgery is covered in test_b3_billing.py."""
import hashlib
import hmac
import time

from shared.webhooks import fresh, sign, valid_signature

SECRET = b"unit-test-secret-not-real-0123456789"
BODY = b'{"gatewayRef":"GW-1","invoice_id":"x","amount":100,"status":"SUCCESS"}'


def test_known_vector():
    assert sign(b"k", "1700000000", b"{}") == hmac.new(b"k", b"1700000000.{}", hashlib.sha256).hexdigest()


def test_valid_signature_accepts_the_right_one():
    ts = str(int(time.time()))
    assert valid_signature(SECRET, BODY, ts, sign(SECRET, ts, BODY))
    assert valid_signature(SECRET, BODY, ts, " " + sign(SECRET, ts, BODY).upper() + " ")


def test_signature_covers_the_timestamp_and_the_body():
    ts = str(int(time.time()))
    sig = sign(SECRET, ts, BODY)
    assert not valid_signature(SECRET, BODY, str(int(ts) + 1), sig)       # timestamp swapped
    assert not valid_signature(SECRET, BODY + b" ", ts, sig)               # body changed
    assert not valid_signature(SECRET, BODY, ts, sign(b"other", ts, BODY))
    body_only = hmac.new(SECRET, BODY, hashlib.sha256).hexdigest()         # pre-B3 scheme
    assert not valid_signature(SECRET, BODY, ts, body_only)


def test_missing_or_odd_headers_never_raise():
    ts = str(int(time.time()))
    for t, s in [(None, "ab"), (ts, None), ("", "ab"), (ts, ""), (ts, "é" * 64), ("é", "00"), ("1" * 40, "00")]:
        assert valid_signature(SECRET, BODY, t, s) is False


def test_replay_window_boundaries():
    now = 1_800_000_000
    assert fresh(str(now), now) and fresh(str(now - 300), now) and fresh(str(now + 300), now)
    assert not fresh(str(now - 301), now) and not fresh(str(now + 301), now)
    for bad in ("", "-5", "1e9", "12.5", "１２３", "9" * 13, " 1800000000"):
        assert not fresh(bad, now)
