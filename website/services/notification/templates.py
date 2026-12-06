"""B5-1 (FR-NOTIF-001/002): which event sends which email, and what it says. Pure functions: no I/O,
so the unit tests import this module on their own.

`render(routing_key, payload, site)` returns a list of `Mail` (usually one). A payload that lacks the
fields a mail needs returns [] (the event is still recorded as a delivery; nothing is mailed).
Bodies hold only what the recipient already knows: no licence, mobile number or address, no card data.
Amounts come from the event (billing computed them); nothing is calculated here.
"""
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

PH = timezone(timedelta(hours=8))                    # Philippine time for every date shown to a customer
BRANCHES = {"QC": "Quezon City", "MKT": "Makati", "NAIA": "NAIA"}


@dataclass(frozen=True)
class Mail:
    template: str            # notification.emails.template
    audience: str            # "customer" (payload.customer_id), "fleet_admin" or "owner_admin" (every active one)
    subject: str
    body: str                # {name} is replaced by the sender with the recipient's first name


STAFF_ACTIONS = {"user.create": "created", "user.update": "changed (role or branch)", "user.disable": "disabled",
                 "user.enable": "enabled", "user.reset_password": "password reset (a setup link went to the account holder)",
                 "user.reset_totp": "authenticator reset (a setup link went to the account holder)"}


def _clean(v) -> str:
    """One line, no control characters: values go into subjects and bodies."""
    return " ".join(str(v).split())[:120]


def _nolink(v) -> str:
    """_clean, and any word that looks like a link is replaced (names typed by an it_admin must not carry a phishing link)."""
    return " ".join("[link removed]" if ("://" in w or w.lower().startswith("www.")) else w for w in _clean(v).split())


def _when(iso) -> str:
    return datetime.fromisoformat(str(iso).replace("Z", "+00:00")).astimezone(PH).strftime("%d %b %Y, %H:%M (PH time)")


def _branch(code) -> str:
    return BRANCHES.get(code, _clean(code))


def _php(amount) -> str:
    return f"PHP {float(amount):,.2f}"


def _short(uid) -> str:
    return _clean(uid)[:8].upper()


def _need(payload: dict, *keys) -> bool:
    return isinstance(payload, dict) and all(payload.get(k) not in (None, "") for k in keys)


def _greet(text: str) -> str:
    return "Hello {name},\n\n" + text + "\n\nYB Rental"


def render(routing_key: str, payload: dict, site: str = "") -> list[Mail]:
    site = site.rstrip("/")
    p = payload if isinstance(payload, dict) else {}
    try:
        return _render(routing_key, p, site)
    except (ValueError, TypeError):                     # a bad date or amount in the event: no mail, no crash loop
        return []


def _render(rk: str, p: dict, site: str) -> list[Mail]:
    if rk == "booking.confirmed" and _need(p, "customer_id", "reservation_id", "start", "end"):
        ref = _short(p["reservation_id"])
        return [Mail("BOOKING_CONFIRMED", "customer", f"Your YB Rental booking {ref} is confirmed", _greet(
            f"Your booking {ref} is confirmed.\n\n"
            f"Vehicle: {_clean(p.get('vehicle_class', ''))} {_clean(p.get('plate', ''))}\n"
            f"Pick-up: {_when(p['start'])} at {_branch(p.get('pickup_branch'))}\n"
            f"Return: {_when(p['end'])} at {_branch(p.get('return_branch'))}\n\n"
            "Bring your driver's licence to the desk. We will remind you 24 hours before pick-up."))]

    if rk == "billing.payment.confirmed" and _need(p, "customer_id", "invoice_id", "amount"):
        if p.get("kind") == "RETURN":
            return [Mail("RETURN_CHARGES_PAID", "customer", "Return charges received", _greet(
                f"We received {_php(p['amount'])} for your return charges (invoice {_short(p['invoice_id'])}). "
                "Nothing more is due for this rental."))]
        return [Mail("PAYMENT_RECEIVED", "customer", "Payment received", _greet(
            f"We received your payment of {_php(p['amount'])} for invoice {_short(p['invoice_id'])}. Thank you."))]

    if rk == "rental.pickup.reminder" and _need(p, "customer_id", "reservation_id", "start_at"):
        return [Mail("PICKUP_REMINDER", "customer", "Reminder: your YB Rental pick-up is tomorrow", _greet(
            f"This is a reminder that your booking {_short(p['reservation_id'])} starts "
            f"{_when(p['start_at'])} at {_branch(p.get('pickup_branch'))}.\n"
            f"Vehicle: {_clean(p.get('vehicle_class', ''))} {_clean(p.get('plate', ''))}.\n"
            "Please bring your driver's licence."))]

    if rk == "rental.overdue" and _need(p, "customer_id", "reservation_id", "end_at"):
        return [Mail("OVERDUE", "customer", "Your YB Rental vehicle is overdue", _greet(
            f"Your vehicle for booking {_short(p['reservation_id'])} was due back {_when(p['end_at'])} "
            f"at {_branch(p.get('return_branch'))}. Late hours are charged on the rate card. "
            "Please return it as soon as you can, or contact the desk to extend."))]

    if rk == "rental.returned" and _need(p, "customer_id", "reservation_id", "returned_at"):
        lines = [f"Thank you. We received the vehicle for booking {_short(p['reservation_id'])} on "
                 f"{_when(p['returned_at'])} at {_branch(p.get('return_branch'))}.",
                 f"Hours late: {int(p.get('hours_late') or 0)}"]
        if p.get("return_invoice_id"):
            lines.append(f"Return charges: {_php(p.get('return_invoice_amount') or 0)} on invoice "
                         f"{_clean(p['return_invoice_id'])}. Sign in at {site or 'our website'} to pay it.")
        else:
            lines.append("No extra charges.")
        return [Mail("RETURN_RECEIPT", "customer", "Your YB Rental return receipt", _greet("\n".join(lines)))]

    if rk == "rental.return.reminder" and _need(p, "customer_id", "reservation_id", "return_invoice_id", "amount"):
        # B6-7b (D-43): sent once, 24 h after the return, only while billing says the invoice is unpaid.
        # The pay link is worded like the return receipt's: the site where the customer signs in and pays.
        ref = _short(p["reservation_id"])
        return [Mail("RETURN_REMINDER", "customer", f"Payment due: return charges for booking {ref}", _greet(
            f"Your return charges of {_php(p['amount'])} on invoice {_clean(p['return_invoice_id'])} "
            f"for booking {ref} are still unpaid.\n"
            f"Sign in at {site or 'our website'} to pay it. If you have already paid, you can ignore this email."))]

    if rk == "customer.staff.changed" and _need(p, "action", "target_email", "actor_id", "at", "event_id"):
        # B6: alert to every owner_admin. Staff data only; no link, token or customer data, whatever the payload holds.
        what = STAFF_ACTIONS.get(str(p["action"]), f"changed ({_clean(p['action'])})")
        who = _nolink(p.get("actor_name") or "unknown name")
        target = _clean(p["target_email"]) + (f" ({_nolink(p['target_name'])})" if p.get("target_name") else "")
        details = f"Role: {_clean(p.get('target_role') or '-')}"
        if p.get("target_branch"):
            details += f", branch: {_branch(p['target_branch'])}"
        return [Mail("STAFF_CHANGED_ALERT", "owner_admin", f"Staff account {what.split(' (')[0]}: {_clean(p['target_email'])}",
                     _greet(
            "An IT administrator changed a staff account.\n\n"
            f"What happened: staff account {what}\n"
            f"Account: {target}\n"
            f"{details}\n"
            f"Done by: {who} (id {_clean(p['actor_id'])})\n"
            f"When: {_when(p['at'])}\n"
            f"Event id: {_clean(p['event_id'])}\n\n"
            "This is an automatic alert. It cannot be switched off. If you did not expect this change, "
            "contact the IT administrator and review the audit log."))]

    if rk == "fleet.maintenance.warning" and _need(p, "vehicle_id", "plate"):
        return [Mail("MAINTENANCE_WARNING", "fleet_admin", f"PMS warning: {_clean(p['plate'])}", _greet(
            f"Vehicle {_clean(p['plate'])} ({_branch(p.get('branch'))}) has done {int(p.get('since_pms_km') or 0):,} km "
            "since its last service. Schedule the preventive maintenance soon."))]

    if rk == "fleet.maintenance.due" and _need(p, "vehicle_id", "plate"):
        return [Mail("MAINTENANCE_DUE", "fleet_admin", f"PMS DUE: {_clean(p['plate'])} is blocked", _greet(
            f"Vehicle {_clean(p['plate'])} ({_branch(p.get('branch'))}) is {int(p.get('since_pms_km') or 0):,} km "
            "past its last service and has been moved to MAINTENANCE. Record the service to put it back."))]

    if rk == "fleet.damage.reported" and _need(p, "vehicle_id", "plate", "severity"):
        extra = " Inspect it before the next rental." if p["severity"] == "SEVERE" else ""
        return [Mail("DAMAGE_REPORTED", "fleet_admin", f"Damage reported ({_clean(p['severity'])}): {_clean(p['plate'])}",
                     _greet(f"A {_clean(p['severity']).lower()} damage report was filed for {_clean(p['plate'])} "
                            f"at return to {_branch(p.get('return_branch'))}.{extra}"))]
    return []
