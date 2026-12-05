"""Overdue penalty rule (TC-12)."""
import math

RATES_PHP_PER_HOUR = {
    "ECONOMY_SEDAN": 150,
    "FAMILY_SUV": 300,
    "PREMIUM_VAN": 450,
}


def overdue_penalty(hours_late: float, vehicle_class: str) -> int:
    if vehicle_class not in RATES_PHP_PER_HOUR:
        raise ValueError(f"unknown vehicle class: {vehicle_class!r}")
    if hours_late <= 0:
        return 0
    return math.ceil(hours_late) * RATES_PHP_PER_HOUR[vehicle_class]


# ---- B4: money comes from the fleet rate card, not from the table above ----------------
from datetime import datetime  # noqa: E402
from decimal import Decimal  # noqa: E402


def hours_late_between(end_at: datetime, returned_at: datetime) -> int:
    """Whole hours late, rounded up (BR2). 0 when returned on or before the end time."""
    if end_at.tzinfo is None or returned_at.tzinfo is None:
        raise ValueError("times need a timezone")
    secs = (returned_at - end_at).total_seconds()
    return 0 if secs <= 0 else math.ceil(secs / 3600)


def penalty_amount(hours_late: float, hourly_rate: Decimal) -> Decimal:
    """Same rule as overdue_penalty() (TC-12) with the hourly rate read from the rate card."""
    if hourly_rate <= 0:
        raise ValueError("hourly_rate must be positive")
    if hours_late <= 0:
        return Decimal(0)
    return Decimal(math.ceil(hours_late)) * hourly_rate
