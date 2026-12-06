"""B6-5: masking of text and audit details (shared by the DLQ viewer and the audit viewer).

* mask / redact: the B5 DLQ helpers, moved here unchanged.
* redact_owner: deny-list (personal keys removed) + free-text keys masked. For the owner_admin.
* redact_it: ALLOW-LIST. Only the keys in IT_ALLOWED survive; every other key becomes "[removed]".
  For the it_admin, who must never see customer data.
"""
import re

from shared.logging import mask_error

_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
_DIGITS = re.compile(r"\d{7,}")
_PERSONAL = re.compile(r"email|name|mobile|phone|address|licen[cs]e|password|token|secret", re.I)
FREE_TEXT_KEYS = frozenset({"reason", "note", "notes", "comment", "description"})
IT_ALLOWED = frozenset({
    "queue", "target", "limit", "offset", "returned", "filters", "role", "branch", "disabled", "before", "after",
    "decision", "status", "kind", "type", "from", "to", "rows", "amount", "amount_centavos", "code", "vehicle_id",
    "reservation_id", "invoice_id", "rental_id", "plate", "vehicle_class", "odometer_km", "fuel", "severity",
    "angle", "detected_at", "end_at"})
REMOVED = "[removed]"


def mask(text):
    """Error texts can embed an address or a number (an SMTP refusal names the recipient): hide them."""
    if not isinstance(text, str):
        return text
    return _DIGITS.sub("[number]", _EMAIL.sub("[email]", text))[:300]


def redact(value):
    """B5 DLQ body redaction: personal keys removed, strings masked."""
    if isinstance(value, dict):
        return {k: (REMOVED if _PERSONAL.search(k) else redact(v)) for k, v in value.items()}
    if isinstance(value, str):
        return mask(value)
    if isinstance(value, list):
        return [redact(v) for v in value[:50]]
    return value


def redact_owner(value):
    if isinstance(value, dict):
        out = {}
        for k, v in value.items():
            if _PERSONAL.search(k):
                out[k] = REMOVED
            elif k.lower() in FREE_TEXT_KEYS and isinstance(v, str):
                out[k] = mask_error(v)
            else:
                out[k] = redact_owner(v)
        return out
    if isinstance(value, str):
        return mask(value)
    if isinstance(value, list):
        return [redact_owner(v) for v in value[:50]]
    return value


def redact_it(value):
    if isinstance(value, dict):
        return {k: (redact_it(v) if k in IT_ALLOWED else REMOVED) for k, v in value.items()}
    if isinstance(value, str):
        return mask(value)
    if isinstance(value, list):
        return [redact_it(v) for v in value[:50]]
    return value
