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
