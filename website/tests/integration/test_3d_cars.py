"""3D sample cars: look columns, the 90-car seed, availability fields, prices unaffected by look, the public
showcase route and its rate limit. Needs the test stack (tools/test-stack.ps1)."""
import json
import time
import uuid
from datetime import datetime, timedelta
from pathlib import Path

import httpx
import pytest

from auth_helpers import GW, flush_rate_limits
from helpers import PH, POC, psql

MANIFEST = json.loads((POC / "3d" / "fleet-manifest.json").read_text(encoding="utf-8"))
CODES = set(MANIFEST["looks"])
CLASSES = {"ECONOMY_SEDAN", "FAMILY_SUV", "PREMIUM_VAN"}
SHOWCASE_KEYS = {"plate", "vehicle_class", "look_code", "paint_color", "condition"}


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield


def rows(sql: str) -> list[list[str]]:
    out = psql(sql)
    return [line.split("|") for line in out.splitlines() if line]


def psql_rejects(sql: str) -> bool:
    """True when the statement fails (a CHECK refused it). The failing statement changes nothing."""
    import subprocess
    from helpers import ENV
    r = subprocess.run(["docker", "compose", "exec", "-T", "postgres", "psql", "-U", ENV["POSTGRES_USER"],
                        "-d", ENV["POSTGRES_DB"], "-v", "ON_ERROR_STOP=1", "-c", sql],
                       cwd=POC, capture_output=True, text=True)
    return r.returncode != 0 and "violates check constraint" in r.stderr


@pytest.mark.parametrize("table", ["booking.vehicles", "fleet.vehicles"])
def test_columns_exist_and_checks_reject_bad_values(table):
    cols = {r[0] for r in rows(f"SELECT column_name FROM information_schema.columns WHERE table_schema = "
                               f"'{table.split('.')[0]}' AND table_name = 'vehicles'")}
    assert {"look_code", "paint_color", "condition"} <= cols
    for col, bad in (("look_code", "sedan-pink-brand_new"), ("paint_color", "pink"), ("condition", "wrecked")):
        assert psql_rejects(f"UPDATE {table} SET {col} = '{bad}' WHERE id = 1"), (table, col)
    assert rows(f"SELECT count(*) FROM {table} WHERE paint_color = 'pink' OR condition = 'wrecked'")[0][0] == "0"


def test_ninety_cars_same_in_both_tables_and_match_manifest():
    b = rows("SELECT id, plate, look_code, paint_color, condition FROM booking.vehicles ORDER BY id")
    f = rows("SELECT id, plate, look_code, paint_color, condition FROM fleet.vehicles ORDER BY id")
    assert len(b) >= 90 and [r[:2] for r in b if int(r[0]) <= 90] == [r[:2] for r in f if int(r[0]) <= 90]
    seeded = [r for r in b if r[1].startswith("YB-") and r[1] in MANIFEST["cars"]]
    assert len(seeded) == 90
    for _id, plate, look, paint, cond in seeded:
        assert look in CODES, plate
        assert look == MANIFEST["cars"][plate]["look_code"], plate
        assert paint == MANIFEST["looks"][look]["paint_color"] and cond == MANIFEST["looks"][look]["condition"], plate
    assert [r[2:] for r in b if int(r[0]) <= 90] == [r[2:] for r in f if int(r[0]) <= 90]


def test_each_branch_has_thirty_cars_with_all_three_classes():
    for branch in ("QC", "MKT", "NAIA"):
        r = rows(f"SELECT vehicle_class, count(*) FROM booking.vehicles WHERE branch = '{branch}' "
                 f"AND plate ~ '^YB-00[0-9][0-9]$' AND id <= 90 GROUP BY 1")
        assert {x[0] for x in r} == CLASSES, branch
        assert sum(int(x[1]) for x in r) == 30, (branch, r)


def _window():
    s = datetime(2033, 1, 1, 8, tzinfo=PH) + timedelta(days=int(uuid.uuid4().int % 2000) * 5)
    return s, s + timedelta(days=2)


def test_availability_items_carry_look_fields():
    s, e = _window()
    r = httpx.get(f"{GW}/api/v1/vehicles/availability", params={"start": s.isoformat(), "end": e.isoformat()}, timeout=20)
    assert r.status_code == 200, r.text
    items = r.json()["vehicles"]
    assert items
    for v in items:
        assert {"look_code", "paint_color", "condition"} <= set(v), v
    seeded = [v for v in items if v["plate"] in MANIFEST["cars"]]
    # YB-0061 (odometer 31537 from the plate pattern) is past the PMS limit, so it starts in MAINTENANCE and is not offered.
    assert len(seeded) == 90 - len(rows("SELECT id FROM booking.vehicles WHERE id <= 90 AND status <> 'AVAILABLE'"))
    assert all(v["look_code"] == MANIFEST["cars"][v["plate"]]["look_code"] for v in seeded)


def test_worn_cars_cost_the_same_as_like_new_cars_of_same_class_and_branch():
    cars = rows("SELECT id, branch, vehicle_class, condition FROM booking.vehicles WHERE id <= 90 AND look_code IS NOT NULL AND status = 'AVAILABLE'")
    s, e = _window()
    checked = 0
    for branch in ("QC", "MKT", "NAIA"):
        for klass in CLASSES:
            good = [c for c in cars if c[1] == branch and c[2] == klass and c[3] == "like_new"]
            worn = [c for c in cars if c[1] == branch and c[2] == klass and c[3] in ("some_wear", "rough")]
            if not good or not worn:
                continue        # the seed has no such pair for this (branch, class)
            prices = set()
            for c in (good[0], *worn):
                r = httpx.post(f"{GW}/api/v1/quotes", timeout=15, json={
                    "vehicle_id": int(c[0]), "start": s.isoformat(), "end": e.isoformat()})
                assert r.status_code == 200, r.text
                prices.add(r.json()["amount"])
            assert len(prices) == 1, (branch, klass, prices)
            checked += 1
    assert checked >= 1, "the seed gave no like_new / worn pair in any branch and class"


def test_showcase_is_public_and_shows_exactly_five_fields():
    r = httpx.get(f"{GW}/api/v1/vehicles/showcase", timeout=15)      # no token
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["label"] == "sample cars" and body["count"] == len(body["cars"]) == 90
    for car in body["cars"]:
        assert set(car) == SHOWCASE_KEYS, car
        assert car["look_code"] in CODES
    text = r.text
    for banned in ('"status"', '"odometer_km"', '"branch"', '"id"'):
        assert banned not in text, banned


def test_zz_showcase_rate_limited_runs_last():
    limit = 30
    codes = []
    retry = None
    for _ in range(limit + 5):
        r = httpx.get(f"{GW}/api/v1/vehicles/showcase", timeout=15)
        codes.append(r.status_code)
        if r.status_code == 429:
            retry = int(r.headers["retry-after"])
            break
    assert 429 in codes, codes
    assert all(c == 200 for c in codes[:-1]), codes
    assert 1 <= retry <= 60
    time.sleep(retry + 1)           # let the window pass so later tests are not affected
    flush_rate_limits()
