"""ASGI middleware: every request to a service must carry a valid X-Internal-Key (B6-1b, D-44).

Installed on booking, billing, customer, fleet, rental, notification and reporting. Only
the container healthcheck path (exactly `/health`, used by docker-compose.yml) answers
without the key. Anything else gets 401 {"detail": "unauthorized"} with no hint.

Not installed on mock_gateway: it plays an EXTERNAL payment provider. The browser opens its
TEST checkout page, its server-to-server API needs its own key (shared.webhooks
.internal_api_key) and /simulate/pay is off unless MOCK_GATEWAY_TEST_DRIVER=1. It must not
hold the internal service key either: its webhooks go through the public gateway.

The key comes from INTERNAL_SERVICE_SECRET; the middleware is built at import time, so a
missing or short secret stops the service from starting (fail closed).
"""
import json

from shared.internal_key import HEADER, key_from_env, valid

_HEADER = HEADER.lower().encode("latin-1")
_BODY = json.dumps({"detail": "unauthorized"}).encode()
HEALTH_PATH = "/health"


class InternalKeyMiddleware:
    def __init__(self, app, key: str | None = None):
        self.app = app
        self.key = key if key is not None else key_from_env()

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope.get("path") == HEALTH_PATH:
            return await self.app(scope, receive, send)
        got = next((v for k, v in scope.get("headers", []) if k.lower() == _HEADER), None)
        if valid(got.decode("latin-1") if got is not None else None, self.key):
            return await self.app(scope, receive, send)
        await send({"type": "http.response.start", "status": 401,
                    "headers": [(b"content-type", b"application/json"),
                                (b"content-length", str(len(_BODY)).encode())]})
        await send({"type": "http.response.body", "body": _BODY})
