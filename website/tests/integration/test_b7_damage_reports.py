"""B7-3: GET /api/v1/damage-reports (fleet_admin only, read-only, no status column).

Reports are created through the real return flow. The table is shared with other tests, so every
assertion looks for this module's own reports (a unique token in the notes) and never assumes an
empty table. Our reports are the newest, so they sit on the first page (created_at DESC)."""
import uuid

import httpx
import pytest

from auth_helpers import GW, customer, flush_rate_limits, staff
from helpers import psql
from test_b4_rental import desk, do_return, fleet_admin, make_ready, photos_for, release

URL = f"{GW}/api/v1/damage-reports"
KEYS = {"id", "rental_id", "vehicle_id", "plate", "vehicle_class", "severity", "notes", "return_branch",
        "photo_count", "created_at"}


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield


def get(headers=None, **params) -> httpx.Response:
    return httpx.get(URL, headers=headers, params=params, timeout=20)


def report(severity, return_branch, detail_photos) -> dict:
    """Release a QC rental and return it at `return_branch` with a damage report."""
    tag = "T" + uuid.uuid4().hex[:12]
    w = make_ready(branch="QC")
    assert release(w).status_code == 200
    who = desk(return_branch)
    body = {"odometer_km": 1200, "fuel": "HALF", "return_branch": return_branch,
            "photos": photos_for(w, who),
            "damage": {"severity": severity, "notes": f"Scratch {tag}",
                       "photos": photos_for(w, who, ["DETAIL"] * detail_photos) if detail_photos else []}}
    r = do_return(w, who, body)
    assert r.status_code == 200, r.text
    return {"tag": tag, "w": w, "id": r.json()["damage_report_id"], "severity": severity,
            "branch": return_branch, "photos": detail_photos}


@pytest.fixture(scope="module")
def seed():
    a = report("MINOR", "QC", 0)
    b = report("SEVERE", "MKT", 2)
    c = report("MODERATE", "QC", 1)
    return {"a": a, "b": b, "c": c}


def admin():
    return fleet_admin()["headers"]


def mine(resp, seed) -> dict:
    """The seeded reports found in a response, keyed by name."""
    assert resp.status_code == 200, resp.text
    by_id = {i["id"]: i for i in resp.json()["items"]}
    return {k: by_id[v["id"]] for k, v in seed.items() if v["id"] in by_id}


def test_fleet_admin_lists(seed):
    r = get(admin(), limit=100)
    found = mine(r, seed)
    assert set(found) == {"a", "b", "c"}
    body = r.json()
    assert set(body) == {"items", "total", "limit", "offset"} and body["limit"] == 100 and body["offset"] == 0
    row = found["b"]
    assert set(row) == KEYS
    w = seed["b"]["w"]
    assert row["rental_id"] == w["rental_id"] and row["vehicle_id"] == w["vid"]
    assert row["plate"] == psql(f"SELECT plate FROM rental.rentals WHERE id = '{w['rental_id']}'")
    assert row["vehicle_class"] == "ECONOMY_SEDAN" and row["severity"] == "SEVERE"
    assert row["return_branch"] == "MKT" and row["notes"] == f"Scratch {seed['b']['tag']}"
    # newest first
    stamps = [i["created_at"] for i in body["items"]]
    assert stamps == sorted(stamps, reverse=True)


def test_roles_denied(seed):
    for role, branch in (("owner_admin", None), ("branch_staff", "QC"), ("it_admin", None)):
        who = staff(role, branch)
        assert get(who["headers"]).status_code == 403, role
    assert get(customer()["headers"]).status_code == 403
    assert get().status_code == 401


def test_filter_severity(seed):
    r = get(admin(), severity="SEVERE", limit=100)
    found = mine(r, seed)
    assert set(found) == {"b"}
    assert {i["severity"] for i in r.json()["items"]} == {"SEVERE"}
    assert get(admin(), severity="CATASTROPHIC").status_code == 422


def test_filter_branch(seed):
    # the branch is where the car really came back, not where it was picked up (all three were picked up at QC)
    r = get(admin(), branch="MKT", limit=100)
    assert set(mine(r, seed)) == {"b"}
    assert {i["return_branch"] for i in r.json()["items"]} == {"MKT"}
    r = get(admin(), branch="QC", severity="MODERATE", limit=100)
    assert set(mine(r, seed)) == {"c"}
    assert get(admin(), branch="XX").status_code == 422


def test_paging(seed):
    full = get(admin(), limit=100).json()
    assert full["total"] >= 3 and len(full["items"]) == min(100, full["total"])
    first = get(admin(), limit=1).json()
    second = get(admin(), limit=1, offset=1).json()
    assert first["limit"] == 1 and first["offset"] == 0 and len(first["items"]) == 1
    assert second["offset"] == 1 and second["total"] == first["total"]
    assert [first["items"][0]["id"], second["items"][0]["id"]] == [i["id"] for i in full["items"][:2]]
    past = get(admin(), limit=5, offset=10000).json()
    assert past["items"] == [] and past["total"] == first["total"]
    for bad in ({"limit": 101}, {"limit": 0}, {"offset": -1}, {"offset": 10001}):
        assert get(admin(), **bad).status_code == 422, bad


def test_no_personal_fields(seed):
    items = get(admin(), limit=100).json()["items"]
    assert items
    for row in items:
        assert set(row) == KEYS
    found = mine(get(admin(), limit=100), seed)
    for k, v in seed.items():
        assert found[k]["photo_count"] == v["photos"]
        assert str(found[k]["photo_count"]) == psql(
            f"SELECT count(*) FROM rental.photos WHERE rental_id = '{v['w']['rental_id']}' AND phase = 'DAMAGE'")
    text = get(admin(), limit=100).text
    assert "customer_id" not in text and "reported_by" not in text and "object_key" not in text


def test_status_param_ignored(seed):
    plain = get(admin(), limit=100)
    r = get(admin(), limit=100, status="OPEN")
    assert r.status_code == 200
    assert set(mine(r, seed)) == {"a", "b", "c"}
    assert r.json()["total"] == plain.json()["total"]
