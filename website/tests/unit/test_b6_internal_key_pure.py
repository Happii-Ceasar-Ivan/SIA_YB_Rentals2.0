"""B6-1b (D-44): pure checks of the internal service key and the ASGI guard (no stack needed)."""
import asyncio
import hashlib
import hmac
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from shared import internal_key  # noqa: E402
from shared.internal_guard import InternalKeyMiddleware  # noqa: E402
from shared.internal_key import HEADER, derive_key, key_from_env, valid  # noqa: E402

SECRET = b"unit-test-secret-not-real-0123456789"


def test_derivation_is_stable_and_matches_spec():
    k = derive_key(SECRET)
    assert k == derive_key(SECRET)
    assert k == hmac.new(SECRET, b"yb-internal-service-key-v1", hashlib.sha256).hexdigest()
    assert len(k) == 64


def test_different_secret_gives_different_key():
    assert derive_key(SECRET) != derive_key(SECRET + b"x")


def test_internal_key_differs_from_mock_gateway_api_key():
    from shared.webhooks import internal_api_key
    assert derive_key(SECRET) != internal_api_key(SECRET)


def test_valid():
    k = derive_key(SECRET)
    assert valid(k, k)
    assert not valid(None, k)
    assert not valid("", k)
    assert not valid(k[:-1], k)
    assert not valid(k.upper(), k)
    assert not valid(k, "")                      # never "valid" against an empty expected key


def test_valid_uses_constant_time_compare(monkeypatch):
    calls = []
    real = hmac.compare_digest

    def spy(a, b):
        calls.append(1)
        return real(a, b)

    monkeypatch.setattr(internal_key.hmac, "compare_digest", spy)
    k = derive_key(SECRET)
    assert valid(k, k) and not valid("x", k)
    assert len(calls) == 2


@pytest.mark.parametrize("env", [{}, {"INTERNAL_SERVICE_SECRET": ""},
                                 {"INTERNAL_SERVICE_SECRET": "x" * 15}])
def test_missing_or_short_secret_refuses(env):
    with pytest.raises(RuntimeError, match="INTERNAL_SERVICE_SECRET"):
        key_from_env(env)


def test_sixteen_char_secret_is_accepted():
    assert key_from_env({"INTERNAL_SERVICE_SECRET": "x" * 16}) == derive_key(b"x" * 16)


def test_guard_construction_without_secret_fails(monkeypatch):
    monkeypatch.delenv("INTERNAL_SERVICE_SECRET", raising=False)
    with pytest.raises(RuntimeError):
        InternalKeyMiddleware(app=None)


# ---- the ASGI guard, driven with a fake inner app ------------------------------------------
def _call(path: str, headers: dict | None = None, scope_type: str = "http"):
    reached, sent = [], []

    async def inner(scope, receive, send):
        reached.append(scope["path"] if scope_type == "http" else scope_type)

    async def send(msg):
        sent.append(msg)

    async def receive():
        return {"type": "http.request", "body": b""}

    guard = InternalKeyMiddleware(inner, key=derive_key(SECRET))
    scope = {"type": scope_type, "path": path,
             "headers": [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()]}
    asyncio.run(guard(scope, receive, send))
    status = next((m["status"] for m in sent if m["type"] == "http.response.start"), None)
    body = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
    return reached, status, body


def test_guard_lets_health_through_without_key():
    reached, status, _ = _call("/health")
    assert reached == ["/health"] and status is None


@pytest.mark.parametrize("path", ["/health/", "/healthz", "/health/x", "/internal/v1/ping", "/v1/branches"])
def test_guard_refuses_without_key(path):
    reached, status, body = _call(path)
    assert reached == [] and status == 401 and body == b'{"detail": "unauthorized"}'


@pytest.mark.parametrize("value", ["", "wrong", "0" * 64])
def test_guard_refuses_wrong_key(value):
    reached, status, _ = _call("/internal/v1/ping", {HEADER: value})
    assert reached == [] and status == 401


def test_guard_passes_right_key():
    reached, status, _ = _call("/internal/v1/ping", {HEADER: derive_key(SECRET)})
    assert reached == ["/internal/v1/ping"] and status is None


def test_guard_passes_non_http_scopes():
    reached, status, _ = _call("", scope_type="lifespan")
    assert reached == ["lifespan"] and status is None


def test_outgoing_headers_carry_key_and_trace_headers_do_not(monkeypatch):
    from shared import logging as ylog
    monkeypatch.setenv("INTERNAL_SERVICE_SECRET", SECRET.decode())
    monkeypatch.setattr(ylog, "_INTERNAL_KEY", [])
    assert ylog.outgoing_headers()[HEADER] == derive_key(SECRET)      # even without a trace
    assert HEADER not in ylog.trace_headers()                         # billing -> payment provider


def test_outgoing_headers_without_secret_send_no_key(monkeypatch):
    from shared import logging as ylog
    monkeypatch.delenv("INTERNAL_SERVICE_SECRET", raising=False)
    monkeypatch.setattr(ylog, "_INTERNAL_KEY", [])
    assert HEADER not in ylog.outgoing_headers()


def test_placeholder_secret_is_refused_even_when_long_enough():
    # B6 review L5: the .env.example value is public (33 chars, passes the minimum)
    with pytest.raises(RuntimeError, match="placeholder"):
        key_from_env({"INTERNAL_SERVICE_SECRET": "change-me-internal-service-secret"})
    assert key_from_env({"INTERNAL_SERVICE_SECRET": "x" * 16})        # the 16-character minimum is unchanged
