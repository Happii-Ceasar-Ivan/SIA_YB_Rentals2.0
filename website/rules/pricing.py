"""Server-side price quote (FR-BOOK-003, BR8) and the overdue ladder (BR2).

Pure functions: the rate card comes from the fleet service (D-25); nothing here reads a
database or trusts a price from the browser.

Drop-off fee (D-23, D-27): one fee per unordered branch pair, same branch = 0. While the
team has not set an amount (fee is None) the quote shows the DROPOFF line with
`amount: None`, adds nothing to the total and sets `dropoff_fee_pending`; the fee is
settled at return (FR-RENT-002).
"""
from datetime import datetime
from decimal import Decimal
from math import ceil

BRANCHES = ("QC", "MKT", "NAIA")


def rental_days(start: datetime, end: datetime) -> int:
    """Started 24-hour periods, at least 1 (same rule as the POC)."""
    return max(1, ceil((end - start).total_seconds() / 86400))


def dropoff_fee(fees: dict[frozenset, Decimal | None], pickup: str, return_branch: str) -> Decimal | None:
    """Fee for returning at `return_branch` a car picked up at `pickup`. None = not set yet."""
    if pickup not in BRANCHES or return_branch not in BRANCHES:
        raise ValueError(f"unknown branch pair {pickup!r} -> {return_branch!r}")
    if pickup == return_branch:
        return Decimal(0)
    key = frozenset((pickup, return_branch))
    if key not in fees:
        raise ValueError(f"no drop-off fee row for {pickup!r} -> {return_branch!r}")
    return fees[key]


def build_quote(*, daily_rate: Decimal, pickup: str, return_branch: str,
                start: datetime, end: datetime, fees: dict[frozenset, Decimal | None]) -> tuple[Decimal, dict]:
    """Returns (total, body). `total` is the amount charged now (Decimal)."""
    if daily_rate <= 0:
        raise ValueError("daily_rate must be positive")
    days = rental_days(start, end)
    rental = daily_rate * days
    total = rental
    lines = [{"code": "RENTAL", "quantity": days, "unit_amount": float(daily_rate), "amount": float(rental)}]
    pending = False
    if return_branch != pickup:
        fee = dropoff_fee(fees, pickup, return_branch)
        lines.append({"code": "DROPOFF", "from": pickup, "to": return_branch,
                      "amount": None if fee is None else float(fee)})
        if fee is None:
            pending = True
        else:
            total += fee
    else:
        dropoff_fee(fees, pickup, return_branch)  # validates the codes
    return total, {"currency": "PHP", "days": days, "pickup_branch": pickup, "return_branch": return_branch,
                   "lines": lines, "amount": float(total), "dropoff_fee_pending": pending}


def overdue_ladder(hourly_rate: Decimal, hours: int = 6) -> list[dict]:
    """BR2: started hours late x hourly rate, for 1..hours."""
    return [{"hours": h, "total": float(hourly_rate * h)} for h in range(1, hours + 1)]


def return_charges(*, pickup: str, planned_return: str, actual_return: str,
                   fees: dict[frozenset, Decimal | None], dropoff_already_charged: Decimal,
                   hours_late: int, hourly_rate: Decimal, booked_fee_set: bool = False) -> dict:
    """Fees found at return (FR-RENT-002, FR-PAY-004, D-33). Pure; billing calls it.

    Penalty = hours_late x hourly rate. Drop-off: the booking invoice already charged the fee
    for the PLANNED return branch (nothing if that amount was still unset); only the extra for
    the ACTUAL branch is charged now. An unset amount (None) adds no line and sets `dropoff_pending`.
    A car returned somewhere cheaper than planned gets no credit (no refund rule yet, D-31).
    B7X-1: `booked_fee_set` = the booking invoice charged a real fee (not NULL). Then a car returned
    at the PLANNED branch owes no drop-off, even if the fee in force has changed since booking."""
    from rules.overdue import penalty_amount
    lines: list[dict] = []
    if hours_late > 0:
        lines.append({"code": "PENALTY", "quantity": hours_late, "unit_amount": hourly_rate,
                      "amount": penalty_amount(hours_late, hourly_rate), "hours_late": hours_late})
    pending = False
    if actual_return != pickup:
        fee = dropoff_fee(fees, pickup, actual_return)
        if fee is None:
            pending = True
        elif not (booked_fee_set and actual_return == planned_return):
            extra = fee - dropoff_already_charged
            if extra > 0:
                lines.append({"code": "DROPOFF", "quantity": 1, "unit_amount": extra, "amount": extra,
                              "from": pickup, "to": actual_return})
    else:
        dropoff_fee(fees, pickup, actual_return)   # validates the codes
    return {"lines": lines, "total": sum((ln["amount"] for ln in lines), Decimal(0)),
            "dropoff_pending": pending}
