"""Payment webhook signature (D-32, FR-PAY-002). One implementation for billing (verify)
and the mock gateway (sign). Pure functions, no framework imports.

X-Timestamp = Unix seconds (ASCII digits).
X-Signature = hex(HMAC-SHA256(secret, X-Timestamp + "." + raw body)).
"""
import hashlib
import hmac
import re
import time

REPLAY_WINDOW_S = 300
_TS_RE = re.compile(r"^[0-9]{1,12}$")


def sign(secret: bytes, ts: str, body: bytes) -> str:
    return hmac.new(secret, ts.encode("utf-8") + b"." + body, hashlib.sha256).hexdigest()


def valid_signature(secret: bytes, body: bytes, ts: str | None, sig: str | None) -> bool:
    """Constant-time compare; never raises on odd header values."""
    if not ts or not sig or len(ts) > 32:
        return False
    return hmac.compare_digest(sign(secret, ts, body).encode(), sig.strip().lower().encode("utf-8", "replace"))


def internal_api_key(secret: bytes) -> str:
    """Key billing sends to the mock gateway's server-to-server API (not the webhook key)."""
    return hmac.new(secret, b"yb-mock-gateway-internal-api-v1", hashlib.sha256).hexdigest()


def fresh(ts: str, now: float | None = None, window: int = REPLAY_WINDOW_S) -> bool:
    if not _TS_RE.match(ts):
        return False
    return abs((time.time() if now is None else now) - int(ts)) <= window
