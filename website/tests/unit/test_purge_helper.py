"""B7X-3: the pure parts of shared/purge.py (no database)."""
from datetime import datetime, timedelta, timezone

import pytest

from shared import purge


@pytest.mark.parametrize("value,expected", [
    (None, True), ("false", False), ("FALSE", False), ("False", False),
    ("true", True), ("0", True), ("no", True), ("", True), ("off", True),
])
def test_dry_run_env_defaults_true(monkeypatch, value, expected):
    if value is None:
        monkeypatch.delenv("RETENTION_PURGE_DRY_RUN", raising=False)
    else:
        monkeypatch.setenv("RETENTION_PURGE_DRY_RUN", value)
    assert purge.dry_run_default() is expected


def test_floor_day():
    t = datetime(2026, 12, 11, 15, 42, 7, 123, tzinfo=timezone.utc)
    assert purge.floor_day(t) == datetime(2026, 12, 11, tzinfo=timezone.utc)
    ph = datetime(2026, 12, 12, 1, 0, tzinfo=timezone(timedelta(hours=8)))      # 2026-12-11 17:00 UTC
    assert purge.floor_day(ph) == datetime(2026, 12, 11, tzinfo=timezone.utc)
    assert purge.floor_day(datetime(2026, 1, 2, 3)) == datetime(2026, 1, 2, tzinfo=timezone.utc)   # naive = UTC


def test_unknown_schema_refused():
    import asyncio
    with pytest.raises(ValueError):
        asyncio.run(purge.run_db_purge(None, "pg_catalog", datetime.now(timezone.utc), True, []))
