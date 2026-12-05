"""Pure helpers for the reporting service (no I/O: unit-tested on their own)."""
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal

PH = timezone(timedelta(hours=8))                  # reports use Philippine calendar days
MAX_DAYS = 366
BAND_LOW, BAND_HIGH = 55.0, 80.0                   # target utilisation 55% to 80% (D2)


def period(d_from: date, d_to: date) -> tuple[datetime, datetime]:
    """[start, end) as UTC-aware instants for the inclusive calendar days d_from..d_to in PH time."""
    if d_to < d_from:
        raise ValueError("to must not be before from")
    if (d_to - d_from).days + 1 > MAX_DAYS:
        raise ValueError(f"the range is limited to {MAX_DAYS} days")
    start = datetime.combine(d_from, time.min, tzinfo=PH)
    end = datetime.combine(d_to + timedelta(days=1), time.min, tzinfo=PH)
    return start.astimezone(timezone.utc), end.astimezone(timezone.utc)


def band(utilisation_pct: float | None) -> str:
    if utilisation_pct is None:
        return "NO_DATA"
    if utilisation_pct < BAND_LOW:
        return "BELOW_TARGET"
    if utilisation_pct > BAND_HIGH:
        return "ABOVE_TARGET"
    return "ON_TARGET"


def utilisation_pct(rented_hours: float, available_hours: float) -> float | None:
    if available_hours <= 0:
        return None
    return round(100.0 * rented_hours / available_hours, 1)


def money(x) -> float:
    return float(Decimal(str(x)).quantize(Decimal("0.01")))


def csv_cell(value) -> str:
    """One CSV cell. Text that a spreadsheet could read as a formula (starts with = + - @, tab or CR) gets a
    leading apostrophe; numbers and dates written by this service are never text from a user, so they pass
    through (a negative refund amount must stay a number). Quotes are doubled and the cell is quoted when needed."""
    if value is None:
        return ""
    if isinstance(value, (int, float, Decimal)) and not isinstance(value, bool):
        s = str(value)
    elif isinstance(value, datetime):
        s = value.astimezone(timezone.utc).isoformat()
    else:
        s = str(value)
        if s[:1] in ("=", "+", "-", "@", "\t", "\r"):
            s = "'" + s
    if any(ch in s for ch in (',', '"', "\n", "\r")):
        s = '"' + s.replace('"', '""') + '"'
    return s


def csv_text(header: list[str], rows: list[list]) -> str:
    lines = [",".join(csv_cell(h) for h in header)]
    lines += [",".join(csv_cell(c) for c in r) for r in rows]
    return "\r\n".join(lines) + "\r\n"
