"""B6-5: the pure (stdlib-only) parts of the audit viewer: service list, Manila day bounds, page merge."""
from datetime import date, datetime, timedelta, timezone

SERVICES = ("booking", "billing", "customer", "fleet", "rental", "notification", "reporting")
MANILA = timezone(timedelta(hours=8))


def manila_bounds(date_from: date | None, date_to: date | None) -> tuple[datetime | None, datetime | None]:
    """`from`/`to` are Manila calendar days, both inclusive: [from 00:00, to+1 day 00:00) at +08:00."""
    since = datetime(date_from.year, date_from.month, date_from.day, tzinfo=MANILA) if date_from else None
    until = (datetime(date_to.year, date_to.month, date_to.day, tzinfo=MANILA) + timedelta(days=1)
             if date_to else None)
    return since, until


def merge_page(sources: dict[str, dict], offset: int, limit: int) -> tuple[list[dict], int]:
    """sources: {service: {"items": [...], "total": n}} as returned by read_audit. Returns the page
    sorted by (at DESC, service ASC, id DESC), and the sum of the totals."""
    rows = [{**it, "service": svc} for svc, src in sources.items() for it in src["items"]]
    rows.sort(key=lambda r: r["id"], reverse=True)
    rows.sort(key=lambda r: r["service"])
    rows.sort(key=lambda r: datetime.fromisoformat(r["at"]), reverse=True)
    return rows[offset:offset + limit], sum(int(s["total"]) for s in sources.values())
