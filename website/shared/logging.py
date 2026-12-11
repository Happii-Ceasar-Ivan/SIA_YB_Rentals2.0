"""Structured JSON logging, trace context and PII masking (B0-4).

One JSON object per line on stdout: ts, level, service, logger, msg, trace_id,
request_id plus any `extra` fields. Trace ids travel as W3C `traceparent` (HTTP and
AMQP headers) and are held in a ContextVar so every log line carries them.
"""
import contextvars
import json
import logging
import re
import secrets
import sys
import time
from datetime import datetime, timezone

from shared.internal_key import HEADER as INTERNAL_KEY_HEADER, key_from_env

_TRACE: contextvars.ContextVar[str | None] = contextvars.ContextVar("trace_id", default=None)
_REQUEST: contextvars.ContextVar[str | None] = contextvars.ContextVar("request_id", default=None)

TRACEPARENT_RE = re.compile(r"^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$")
REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


# ---- trace context ------------------------------------------------------------
def set_context(trace_id: str | None, request_id: str | None):
    return _TRACE.set(trace_id), _REQUEST.set(request_id)


def reset_context(tokens) -> None:
    _TRACE.reset(tokens[0])
    _REQUEST.reset(tokens[1])


def get_trace_id() -> str | None:
    return _TRACE.get()


def get_request_id() -> str | None:
    return _REQUEST.get()


def parse_traceparent(value) -> tuple[str, str, str] | None:
    """Return (trace_id, span_id, flags) for a valid traceparent, else None."""
    if isinstance(value, bytes):
        value = value.decode("latin-1")
    if not isinstance(value, str):
        return None
    m = TRACEPARENT_RE.match(value.strip().lower())
    if not m or m.group(1) == "0" * 32 or m.group(2) == "0" * 16:
        return None
    return m.group(1), m.group(2), m.group(3)


def build_traceparent(trace_id: str, flags: str = "01") -> str:
    """New span id, same trace id."""
    return f"00-{trace_id}-{secrets.token_hex(8)}-{flags}"


def current_traceparent() -> str | None:
    tid = get_trace_id()
    return build_traceparent(tid) if tid else None


def trace_headers() -> dict[str, str]:
    """traceparent + X-Request-ID only (empty without a trace). Use this for calls OUTSIDE the
    system (billing -> mock payment provider): they must never get the internal service key."""
    tp, rid = current_traceparent(), get_request_id()
    h = {}
    if tp:
        h["traceparent"] = tp
    if rid:
        h["X-Request-ID"] = rid
    return h


_INTERNAL_KEY: list = []    # [key or None], derived once on first use


def _internal_key() -> str | None:
    if not _INTERNAL_KEY:
        try:
            _INTERNAL_KEY.append(key_from_env())
        except RuntimeError:        # no/short secret: send nothing, the callee refuses (B6-1b)
            _INTERNAL_KEY.append(None)
    return _INTERNAL_KEY[0]


def outgoing_headers() -> dict[str, str]:
    """For a call to another YB service: trace headers + X-Internal-Key (B6-1b, D-44).
    The key is sent even without a trace (scheduler, start-up resync)."""
    h = trace_headers()
    key = _internal_key()
    if key:
        h[INTERNAL_KEY_HEADER] = key
    return h


def context_from(traceparent, request_id):
    """Resolve (trace_id, request_id) from raw inputs; starts a new trace if invalid."""
    parsed = parse_traceparent(traceparent)
    trace_id = parsed[0] if parsed else secrets.token_hex(16)
    if isinstance(request_id, bytes):
        request_id = request_id.decode("latin-1")
    rid = request_id if isinstance(request_id, str) and REQUEST_ID_RE.match(request_id) else trace_id
    return trace_id, rid


def set_context_from_headers(headers) -> object:
    """For AMQP consumers: headers may hold bytes. Returns tokens for reset_context."""
    headers = headers or {}
    return set_context(*context_from(headers.get("traceparent"), headers.get("x-request-id")))


# ---- PII masking --------------------------------------------------------------
_EMAIL = re.compile(r"([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*(@[A-Za-z0-9.-]+\.[A-Za-z]{2,})")
_MOBILE = re.compile(r"(?<![\w+])(?:\+63|0)9\d{9}(?!\d)")
_SENSITIVE_KEY = re.compile(
    r"pass(word|wd)?|token|secret|authorization|signature|licen[cs]e|card|cvv", re.I)


_KV_SECRET = re.compile(
    r"(?i)\b(pass(?:word|wd)?|token|secret|authorization|signature|api[_-]?key)\b(\s*[=:]\s*)(\S+)")


def _mask_mobile(m: re.Match) -> str:
    return "*" * (len(m.group(0)) - 4) + m.group(0)[-4:]


# B1: bearer values and anything JWT-shaped are masked wherever they appear.
_BEARER = re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]+")
_JWT = re.compile(r"\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*")


def _mask_str(s: str) -> str:
    s = _JWT.sub("***", _BEARER.sub("Bearer ***", s))
    s = _KV_SECRET.sub(r"\1\2***", s)
    return _MOBILE.sub(_mask_mobile, _EMAIL.sub(r"\1***\2", s))


# B6-7a: error texts kept at rest (DLQ `x-error` header, notification.failures). Stricter than _mask_str:
# addresses and numbers are removed whole, not partly shown.
_URL_CRED = re.compile(r"(\b[A-Za-z][\w+.-]*://[^\s:/@]+:)[^\s@/]+@")
_FULL_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
_PHONE = re.compile(r"(?<![\w-])\(?\+?\d{1,4}\)?(?:[ .-]\(?\d{2,4}\)?)+(?![\w-])")
_DIGIT_RUN = re.compile(r"\d{7,}")
_HEX_SECRET = re.compile(r"\b[A-Fa-f0-9]{32,}\b")
# base64 and base64url (`-` and `_`) runs of 32+ with a digit and a letter, not part of a path, host or id
_B64_SECRET = re.compile(
    r"(?<![\w/:-])(?![0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})"
    r"(?=[A-Za-z0-9_+=-]*\d)(?=[A-Za-z0-9_+=-]*[A-Za-z])[A-Za-z0-9_+=-]{32,}")
ERROR_TEXT_MAX = 500


def _phone(m: re.Match) -> str:
    return "[number]" if sum(c.isdigit() for c in m.group(0)) >= 7 else m.group(0)


def mask_error(text, limit: int = ERROR_TEXT_MAX) -> str:
    """Mask an exception text before it is stored: bearer/JWT values, key=value secrets, credentials in
    URLs, e-mail addresses, phone-like numbers and 7+ digit runs, long hex/base64 secrets. Masked first,
    then cut to `limit` characters (cutting first could leave half an address the patterns miss)."""
    s = str(text)
    s = _JWT.sub("***", _BEARER.sub("Bearer ***", s))
    s = _KV_SECRET.sub(r"\1\2***", s)
    s = _URL_CRED.sub(r"\1***@", s)
    s = _FULL_EMAIL.sub("[email]", s)
    s = _HEX_SECRET.sub("[secret]", s)
    s = _B64_SECRET.sub("[secret]", s)
    s = _PHONE.sub(_phone, s)
    s = _DIGIT_RUN.sub("[number]", s)
    return s[:limit]


def mask(obj):
    """Return a copy of obj with PII masked (strings, dicts, lists, tuples)."""
    if isinstance(obj, str):
        return _mask_str(obj)
    if isinstance(obj, BaseException):
        return _mask_str(str(obj))
    if isinstance(obj, dict):
        return {k: ("***" if isinstance(k, str) and _SENSITIVE_KEY.search(k) else mask(v))
                for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [mask(v) for v in obj]
    return obj


_STD = set(vars(logging.LogRecord("", 0, "", 0, "", (), None))) | {"message", "asctime", "taskName"}


class MaskFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        record.msg = mask(record.getMessage())
        record.args = None
        # Mask every text path that can carry exception/stack text, so any formatter
        # that reuses record.exc_text / stack_info sees only masked text.
        if record.exc_info and record.exc_info[0] is not None and not record.exc_text:
            record.exc_text = logging.Formatter().formatException(record.exc_info)
        if record.exc_text:
            record.exc_text = _mask_str(record.exc_text)
        if record.stack_info:
            record.stack_info = _mask_str(record.stack_info)
        for k in [k for k in record.__dict__ if k not in _STD]:
            v = record.__dict__[k]
            record.__dict__[k] = "***" if _SENSITIVE_KEY.search(k) else mask(v)
        return True


class JsonFormatter(logging.Formatter):
    def __init__(self, service: str):
        super().__init__()
        self.service = service

    def format(self, record: logging.LogRecord) -> str:
        out = {
            "ts": datetime.fromtimestamp(record.created, timezone.utc).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "service": self.service,
            "logger": record.name,
            "msg": record.getMessage(),
            "trace_id": get_trace_id(),
            "request_id": get_request_id(),
        }
        for k, v in record.__dict__.items():
            if k not in _STD and k not in out:
                out[k] = v
        if record.exc_text:
            out["exc"] = mask(record.exc_text)
        elif record.exc_info:
            out["exc"] = mask(self.formatException(record.exc_info))
        if record.stack_info:
            out["stack"] = mask(record.stack_info)
        return json.dumps(out, default=str)


class StripQueryFilter(logging.Filter):
    """uvicorn's access line carries the full request target. Drop the query string so search terms
    (customer names, RA 10173) never reach the logs. `--no-access-log` is not enough: the root handler
    makes uvicorn think the access logger is active again."""

    def filter(self, record: logging.LogRecord) -> bool:
        a = record.args
        if isinstance(a, tuple) and len(a) >= 3 and isinstance(a[2], str) and "?" in a[2]:
            record.args = a[:2] + (a[2].split("?", 1)[0] + "?[query removed]",) + a[3:]
        return True


def setup_logging(service: str, level: int = logging.INFO) -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter(service))
    handler.addFilter(MaskFilter())
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(level)
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        lg = logging.getLogger(name)
        lg.handlers[:] = []
        lg.propagate = True
    logging.getLogger("uvicorn.access").addFilter(StripQueryFilter())
    # aio_pika/aiormq are chatty at DEBUG only; keep defaults.


# ---- ASGI middleware ----------------------------------------------------------
class TraceLogMiddleware:
    """Pure ASGI: sets the trace context and logs one INFO line per request."""

    def __init__(self, app, skip_paths=("/health",)):
        self.app = app
        self.skip = set(skip_paths)
        self.log = logging.getLogger("access")

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        hdrs = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}
        tokens = set_context(*context_from(hdrs.get("traceparent"), hdrs.get("x-request-id")))
        status = {"code": 500}
        t0 = time.perf_counter()

        async def send_wrapper(message):
            if message["type"] == "http.response.start":
                status["code"] = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        finally:
            if scope.get("path") not in self.skip:
                self.log.info("request", extra={
                    "method": scope.get("method"), "path": scope.get("path"),
                    "status": status["code"],
                    "duration_ms": round((time.perf_counter() - t0) * 1000, 2)})
            reset_context(tokens)
