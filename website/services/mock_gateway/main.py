"""Mock payment gateway (port 8003). TEST ONLY: no real money, no card data (D-05, FR-PAY-007).

Browser-facing (local demo):
  GET  /checkout/{token}        TEST checkout page (GCash / card look-alike, no card fields)
  POST /checkout/{token}/pay    fires the signed payment webhook, then 303 back to the site
Server-to-server (billing only, `Authorization: Bearer <internal key>`; the API gateway
never routes here):
  POST /v1/checkout-sessions    billing creates a session for an invoice amount it computed
  POST /v1/refunds              billing asks for a refund; confirmed by a signed webhook
Tests (only when MOCK_GATEWAY_TEST_DRIVER=1; the local compose stack turns it on):
  POST /simulate/pay            TC-06..08 driver (modes: valid, bad_signature, duplicate,
                                stale_timestamp). It signs any payload: never enable it on a
                                shared or public demo.
This whole service is a TEST double. Never deploy it as a real payment provider.

Webhook signing (D-32): X-Timestamp = Unix seconds,
X-Signature = hex(HMAC-SHA256(WEBHOOK_SECRET, "<X-Timestamp>." + body)).
A session token is the session data + an HMAC with a key derived from the secret, so this
mock keeps no state; the amount on the page comes from billing, never from the browser.
"""
import asyncio
import base64
import hashlib
import hmac
import html
import json
import os
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from typing import Literal, Optional
from urllib.parse import parse_qs, urlencode

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from pydantic import BaseModel, Field

from shared.logging import TraceLogMiddleware, setup_logging
from shared.webhooks import internal_api_key, sign

setup_logging("mock_gateway")

BILLING_WEBHOOK_URL = os.environ["BILLING_WEBHOOK_URL"]
WEBHOOK_SECRET = os.environ["WEBHOOK_SECRET"]
PUBLIC_URL = os.environ.get("MOCK_GATEWAY_PUBLIC_URL", "http://localhost:8003").rstrip("/")
SITE_ORIGIN = os.environ.get("SITE_ORIGIN", "http://localhost:3000").rstrip("/")
RETURN_PATH = "/booking/payment-return"
SESSION_TTL_S = 900
STALE_S = 600                      # stale_timestamp mode: 10 min old (outside the 5-min window)
TEST_DRIVER = os.environ.get("MOCK_GATEWAY_TEST_DRIVER", "0") == "1"
_API_KEY = internal_api_key(WEBHOOK_SECRET.encode())
_KEY = hmac.new(WEBHOOK_SECRET.encode(), b"yb-mock-gateway-session-v1", hashlib.sha256).digest()

client: httpx.AsyncClient | None = None
_tasks: set = set()


@asynccontextmanager
async def lifespan(app: FastAPI):
    global client
    client = httpx.AsyncClient(timeout=10.0)
    try:
        yield
    finally:
        await client.aclose()


app = FastAPI(title="mock-gateway", lifespan=lifespan)
# B6-1b: deliberately NO InternalKeyMiddleware here. This service plays an EXTERNAL payment
# provider: the browser opens its checkout page, its server-to-server API has its own key
# (_internal_ok) and /simulate/pay is off unless MOCK_GATEWAY_TEST_DRIVER=1. It never holds
# the internal service key; its webhooks go to the public gateway (BILLING_WEBHOOK_URL).
app.add_middleware(TraceLogMiddleware)


def _ref(prefix: str, *parts: str) -> str:
    return prefix + hmac.new(_KEY, ":".join(parts).encode(), hashlib.sha256).hexdigest()[:24]


async def send_webhook(payload: dict, mode: str = "valid", times: int = 1) -> list[dict]:
    body = json.dumps(payload, separators=(",", ":")).encode()
    ts = str(int(time.time()) - (STALE_S if mode == "stale_timestamp" else 0))
    secret = "wrong-" + WEBHOOK_SECRET if mode == "bad_signature" else WEBHOOK_SECRET
    headers = {"Content-Type": "application/json", "X-Timestamp": ts, "X-Signature": sign(secret.encode(), ts, body)}
    sent = []
    for _ in range(times):
        t0 = time.perf_counter()
        try:
            r = await client.post(BILLING_WEBHOOK_URL, content=body, headers=headers)
            try:
                resp_body = r.json()
            except ValueError:
                resp_body = r.text
            status = r.status_code
        except httpx.HTTPError as exc:
            status, resp_body = 502, {"error": str(exc)}
        sent.append({"status_code": status, "body": resp_body,
                     "elapsed_ms": round((time.perf_counter() - t0) * 1000, 2)})
    return sent


def _payment(invoice_id: str, amount, ref: str, provider: str) -> dict:
    return {"type": "payment", "gatewayRef": ref, "invoice_id": invoice_id, "amount": amount,
            "provider": provider, "status": "SUCCESS", "paid_at": datetime.now(timezone.utc).isoformat()}


# ---- sessions (stateless, signed) ------------------------------------------------------
def _b64(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def make_token(data: dict) -> str:
    raw = json.dumps(data, separators=(",", ":"), sort_keys=True).encode()
    return _b64(raw) + "." + hmac.new(_KEY, raw, hashlib.sha256).hexdigest()


def read_token(token: str) -> dict | None:
    try:
        part, sig = token.split(".", 1)
        raw = base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))
    except (ValueError, TypeError):
        return None
    if not hmac.compare_digest(hmac.new(_KEY, raw, hashlib.sha256).hexdigest().encode(), sig.encode("utf-8", "replace")):
        return None
    data = json.loads(raw)
    return data if data.get("exp", 0) >= time.time() else None


class SessionIn(BaseModel):
    invoice_id: uuid.UUID
    reservation_id: uuid.UUID
    amount: str = Field(pattern=r"^[0-9]{1,8}(\.[0-9]{1,2})?$")
    currency: Literal["PHP"] = "PHP"


def _internal_ok(request: Request) -> bool:
    got = request.headers.get("authorization", "")
    return hmac.compare_digest(got.encode("utf-8", "replace"), ("Bearer " + _API_KEY).encode())


def _denied() -> JSONResponse:
    return JSONResponse({"title": "Unauthorised", "status": 401}, status_code=401)


@app.post("/v1/checkout-sessions")
async def create_session(body: SessionIn, request: Request):
    if not _internal_ok(request):
        return _denied()
    exp = int(time.time()) + SESSION_TTL_S
    token = make_token({"inv": str(body.invoice_id), "res": str(body.reservation_id),
                        "amt": body.amount, "cur": body.currency, "exp": exp})
    return {"checkout_url": f"{PUBLIC_URL}/checkout/{token}",
            "expires_at": datetime.fromtimestamp(exp, timezone.utc).isoformat()}


PAGE_HEADERS = {"X-Frame-Options": "DENY", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
                "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; "
                                           f"form-action 'self' {SITE_ORIGIN}; frame-ancestors 'none'"}


def _page(title: str, inner: str, status: int = 200) -> HTMLResponse:
    doc = f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>{html.escape(title)}</title>
<style>body{{font-family:system-ui,sans-serif;background:#f4f4f5;margin:0;color:#18181b}}
.test{{background:#b91c1c;color:#fff;text-align:center;padding:.6rem;font-weight:700;letter-spacing:.04em}}
main{{max-width:26rem;margin:2rem auto;background:#fff;border-radius:12px;padding:1.5rem;box-shadow:0 1px 3px #0002}}
.amt{{font-size:2rem;font-weight:700;margin:.25rem 0 1rem}} label{{display:block;padding:.6rem;border:1px solid #d4d4d8;
border-radius:8px;margin:.4rem 0}} button{{width:100%;padding:.8rem;border:0;border-radius:8px;font-size:1rem;margin-top:.6rem}}
.pay{{background:#1d4ed8;color:#fff}} .cancel{{background:#e4e4e7}} small{{color:#52525b}}</style></head>
<body><div class="test">TEST MODE: mock payment gateway. No real money moves.</div><main>{inner}</main></body></html>"""
    return HTMLResponse(doc, status_code=status, headers=PAGE_HEADERS)


@app.get("/checkout/{token}")
async def checkout_page(token: str):
    s = read_token(token)
    if s is None:
        return _page("Checkout expired", "<h1>Checkout link expired or invalid</h1>"
                     "<p>Go back to YB Rental and start the payment again.</p>", 404)
    t = html.escape(token, quote=True)
    return _page("YB Rental test checkout", f"""
<small>YB Rental, booking payment</small><div class="amt">{html.escape(s['cur'])} {html.escape(s['amt'])}</div>
<form method="post" action="/checkout/{t}/pay">
<label><input type="radio" name="provider" value="GCASH" checked> GCash (test)</label>
<label><input type="radio" name="provider" value="CARD"> Card (test; no card number is asked or kept)</label>
<button class="pay" name="action" value="pay">Pay (test)</button>
<button class="cancel" name="action" value="cancel">Cancel</button></form>""")


@app.post("/checkout/{token}/pay")
async def checkout_pay(token: str, request: Request):
    s = read_token(token)
    if s is None:
        return _page("Checkout expired", "<h1>Checkout link expired or invalid</h1>", 404)
    form = parse_qs((await request.body()).decode("utf-8", "replace"))
    provider = "CARD" if form.get("provider", [""])[0] == "CARD" else "GCASH"
    status = "cancelled"
    if form.get("action", [""])[0] == "pay":
        # One gatewayRef per invoice + amount: paying twice is one payment, not two.
        sent = await send_webhook(_payment(s["inv"], float(s["amt"]), _ref("GW-", s["inv"], s["amt"]), provider))
        status = "success" if sent[0]["status_code"] == 200 else "failed"
    qs = urlencode({"invoice": s["inv"], "reservation": s["res"], "status": status})
    return RedirectResponse(f"{SITE_ORIGIN}{RETURN_PATH}?{qs}", status_code=303)


# ---- refunds -----------------------------------------------------------------------
class RefundIn(BaseModel):
    refund_id: uuid.UUID
    gatewayRef: str = Field(min_length=1, max_length=128)
    invoice_id: uuid.UUID
    amount: str = Field(pattern=r"^[0-9]{1,8}(\.[0-9]{1,2})?$")


@app.post("/v1/refunds", status_code=202)
async def refund(body: RefundIn, request: Request):
    """Accept the refund, then confirm it with a signed webhook (like a real provider)."""
    if not _internal_ok(request):
        return _denied()
    ref = _ref("RF-", str(body.refund_id))
    payload = {"type": "refund", "refund_id": str(body.refund_id), "refundRef": ref, "gatewayRef": body.gatewayRef,
               "invoice_id": str(body.invoice_id), "amount": float(body.amount), "status": "REFUNDED"}
    task = asyncio.create_task(send_webhook(payload))
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)
    return JSONResponse({"refundRef": ref, "status": "ACCEPTED"}, status_code=202)


# ---- test driver ---------------------------------------------------------------------
class PayRequest(BaseModel):
    invoice_id: str
    amount: float
    gatewayRef: Optional[str] = None
    provider: Literal["GCASH", "CARD"] = "GCASH"
    mode: Literal["valid", "bad_signature", "duplicate", "stale_timestamp"] = "valid"


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.post("/simulate/pay")
async def simulate_pay(req: PayRequest):
    if not TEST_DRIVER:
        return JSONResponse({"title": "Not found", "status": 404}, status_code=404)
    ref = req.gatewayRef or "GW-" + uuid.uuid4().hex
    sent = await send_webhook(_payment(req.invoice_id, req.amount, ref, req.provider), req.mode,
                              times=2 if req.mode == "duplicate" else 1)
    return {"gatewayRef": ref, "sent": sent}
