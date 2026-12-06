"""B2-5 (D-19): the legacy import is idempotent. Throwaway database yb_legacy in the stack's
Postgres; the main database is not touched. Synthetic legacy data only."""
import asyncio

import asyncpg
import pytest

from helpers import ENV
from test_schema_diff import admin_psql, migrate
from tools.legacy_import import run
from tools.make_synthetic_legacy import SCHEMA, build

DB = "yb_legacy"


def _dsn() -> str:
    return (f"postgresql://{ENV['POSTGRES_USER']}:{ENV['POSTGRES_PASSWORD']}@127.0.0.1:5432/{DB}")


async def _counts():
    conn = await asyncpg.connect(_dsn())
    try:
        return (
            await conn.fetchval("SELECT count(*) FROM booking.vehicles WHERE plate LIKE 'LG-%'"),
            await conn.fetchval("SELECT count(*) FROM legacy_import.crosswalk WHERE entity='branch'"),
            await conn.fetchval("SELECT count(*) FROM legacy_import.crosswalk WHERE entity='vehicle'"),
        )
    finally:
        await conn.close()


@pytest.mark.skipif(not SCHEMA.exists(), reason="legacy course schema (git-ignored YB_RENTALS/ folder) is not in this checkout, e.g. on GitHub CI")
def test_import_twice_is_idempotent(tmp_path):
    legacy = tmp_path / "legacy.db"
    build(str(legacy))
    admin_psql(ENV["POSTGRES_DB"], f"DROP DATABASE IF EXISTS {DB} WITH (FORCE)")
    admin_psql(ENV["POSTGRES_DB"], f"CREATE DATABASE {DB}")
    try:
        assert "migrate: done" in migrate(DB)
        s1 = asyncio.run(run(str(legacy), _dsn()))
        assert s1["vehicle"]["imported"] == 15 and s1["branch"]["imported"] == 3
        assert asyncio.run(_counts()) == (15, 3, 15)
        s2 = asyncio.run(run(str(legacy), _dsn()))
        assert s2["vehicle"]["imported"] == 0 and s2["branch"]["imported"] == 0
        assert s2["vehicle"]["present"] == 15
        assert asyncio.run(_counts()) == (15, 3, 15)
    finally:
        admin_psql(ENV["POSTGRES_DB"], f"DROP DATABASE IF EXISTS {DB} WITH (FORCE)")
