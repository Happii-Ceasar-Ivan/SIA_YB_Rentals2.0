"""B6-5: pure parts of the audit viewer (merge order, Manila day bounds, masking)."""
from datetime import date, datetime, timedelta, timezone

from shared.audit_merge import MANILA, manila_bounds, merge_page
from shared.redact import redact_it, redact_owner


def _item(i, at):
    return {"id": i, "at": at, "actor": "x", "action": "a", "entity": "e", "entity_id": None, "details": {}}


def test_merge_order_and_slice():
    t1, t2 = "2026-12-06T03:00:00+00:00", "2026-12-06T04:00:00.500000+00:00"
    src = {"fleet": {"items": [_item(5, t1), _item(9, t1)], "total": 2},
           "billing": {"items": [_item(7, t1), _item(2, t2)], "total": 2},
           "booking": {"items": [_item(1, t1)], "total": 1}}
    page, _ = merge_page(src, 0, 10)
    # newest first; ties: service ASC, then id DESC (a time without microseconds must not sort wrongly)
    assert [(r["service"], r["id"]) for r in page] == [
        ("billing", 2), ("billing", 7), ("booking", 1), ("fleet", 9), ("fleet", 5)]
    part, _ = merge_page(src, 1, 2)
    assert [(r["service"], r["id"]) for r in part] == [("billing", 7), ("booking", 1)]


def test_total_is_sum():
    src = {"fleet": {"items": [], "total": 40}, "billing": {"items": [], "total": 2}}
    assert merge_page(src, 0, 5)[1] == 42


def test_manila_day_bounds():
    since, until = manila_bounds(date(2026, 12, 6), date(2026, 12, 6))
    assert since == datetime(2026, 12, 6, tzinfo=MANILA) and until == since + timedelta(days=1)
    assert since.astimezone(timezone.utc) == datetime(2026, 12, 5, 16, tzinfo=timezone.utc)
    assert manila_bounds(None, None) == (None, None)


def test_redact_it_allow_list():
    out = redact_it({"plate": "ABC123", "unknown_key": "x", "reason": "call Maria",
                     "before": {"role": "x", "email": "a@b.com"}, "rows": [{"code": 1, "who": "z"}]})
    assert out["plate"] == "ABC123"
    assert out["unknown_key"] == "[removed]" and out["reason"] == "[removed]"
    assert out["before"] == {"role": "x", "email": "[removed]"}
    assert out["rows"] == [{"code": 1, "who": "[removed]"}]


def test_redact_owner_masks_reason_text():
    out = redact_owner({"reason": "mail jane@example.com or call 09171234567", "customer_name": "Maria", "plate": "A"})
    assert "jane" not in out["reason"] and "4567" not in out["reason"]
    assert "[email]" in out["reason"] and "[number]" in out["reason"]
    assert out["customer_name"] == "[removed]" and out["plate"] == "A"
