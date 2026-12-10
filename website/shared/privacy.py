"""B7-6: privacy (RA 10173) constants and pure helpers. Standard library only, so host unit tests can import it.

* DELETED_CUSTOMER_ID / ROUTING_KEY: used by the deletion flow (B7-6b).
* The data export (B7-6a) keeps at most MAX_ITEMS rows per section; `cap` trims the one extra row the queries fetch
  (FETCH_LIMIT) and says whether anything was cut.
"""
import uuid
from datetime import datetime

DELETED_CUSTOMER_ID = "00000000-0000-0000-0000-000000000000"
ROUTING_KEY = "customer.deletion.requested"

EXPORT_FORMAT_VERSION = 1
MAX_ITEMS = 1000
FETCH_LIMIT = MAX_ITEMS + 1         # ask the database for one more row than we keep, to know if we cut


def mask_licence_number(number: str) -> str:
    """The last 4 characters only (the same rule as GET /v1/licences/{id}); never the full number."""
    return number[-4:]


def cap(rows: list) -> tuple[list, bool]:
    """(at most MAX_ITEMS rows, whether rows were left out)."""
    return rows[:MAX_ITEMS], len(rows) > MAX_ITEMS


def export_filename(now: datetime) -> str:
    return f"yb-data-export-{now:%Y%m%d}.json"


# ---- B7-6b: customer deletion request -----------------------------------------------------------
DELETED_EMAIL_FMT = "deleted+{id}@deleted.invalid"
DELETION_STATUS = "ACCEPTED"
# What the audit row records: names of data groups only, never values.
AUDIT_DELETED = ["account login", "profile", "licence number and image", "sessions and reset links"]
AUDIT_KEPT = ["consent records", "audit log", "invoices and payments (unlinked by B7-6c)"]

DELETION_DELETED = ["account login (email, password, two-step secret)", "profile (name, mobile, address)",
                    "driver's licence number (image removed now, or retried within the hour)",
                    "active sessions and reset links"]
# B7-6c: done by each service's customer.deletion.requested consumer (booking, billing, rental, notification).
DELETION_ANONYMISED = ["your id on reservations, rentals, invoices and email log will be replaced by a placeholder shortly"]
DELETION_KEPT = [
    {"item": "invoices, payments, refunds (amounts only, unlinked)", "reason": "accounting and tax",
     "until": "3 years after issue"},
    {"item": "consent records", "reason": "proof of consent (RA 10173)", "until": "3 years"},
    {"item": "security audit log (ids only, no contact data)", "reason": "security and fraud",
     "until": "2 years (proposed)"},
    {"item": "rental and damage records for the car", "reason": "vehicle history",
     "until": "2 years after return (proposed)"},
    {"item": "backups", "reason": "disaster recovery", "until": "overwritten within 7 days"},
]


def deletion_result(requested_at: str) -> dict:
    return {"status": DELETION_STATUS, "requested_at": requested_at, "deleted": list(DELETION_DELETED),
            "anonymised": list(DELETION_ANONYMISED), "kept": [dict(k) for k in DELETION_KEPT]}


def refusal_reasons(booking: int, billing: int, rental: int) -> list[str]:
    """Why a deletion is refused, from the open counts of the privacy-summary calls. Booking's count mixes held,
    confirmed and active reservations, and billing's mixes pending invoices with pending refunds, so those two
    are reported as one reason each (we do not guess which)."""
    out = []
    if booking > 0:
        out.append("UPCOMING_RESERVATION")
    if billing > 0:
        out.append("UNPAID_INVOICE_OR_REFUND")
    if rental > 0:
        out.append("OPEN_RENTAL")
    return out


# ---- B7-6c: downstream anonymisation ---------------------------------------------------------------
QUEUE_BINDING = ROUTING_KEY          # each service binds `<service>.customer.q` to this key
AUDIT_ACTION = "privacy.anonymise"


def deletion_event_customer(payload) -> str:
    """The customer id (canonical lower-case text) of a customer.deletion.requested event. Raises ValueError for a
    malformed event or for the placeholder itself, so the consumer retries and then dead-letters it. The placeholder
    to write always comes from DELETED_CUSTOMER_ID, never from the event."""
    raw = payload.get("customer_id") if isinstance(payload, dict) else None
    if not isinstance(raw, str):
        raise ValueError("customer_id missing")
    cid = str(uuid.UUID(raw))
    if cid == DELETED_CUSTOMER_ID:
        raise ValueError("customer_id is the placeholder")
    return cid
