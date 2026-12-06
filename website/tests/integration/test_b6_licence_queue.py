"""B6-9 licence verification queue: GET /api/v1/licences (desk and admins), branch workload filter, masked numbers."""
import time
import uuid
from datetime import date, timedelta

import httpx
import pytest

from auth_helpers import GW, customer, flush_rate_limits, staff
from helpers import psql

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
URL = f"{GW}/api/v1/licences"
_cache: dict = {}


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield


def who(role, branch=None):
    key = (role, branch)
    hit = _cache.get(key)
    if hit is None or time.monotonic() - hit[0] > 600:
        flush_rate_limits()
        _cache[key] = (time.monotonic(), staff(role, branch))
    return _cache[key][1]


def submit(c, branch="__none__") -> dict:
    """Upload and register a licence; returns id, full number and the response."""
    p = httpx.post(f"{GW}/api/v1/uploads/presigned-url", headers=c["headers"],
                   json={"kind": "licence", "content_type": "image/png"}, timeout=15).json()
    up = httpx.post(p["url"], data=p["fields"], files={"file": ("l.png", PNG, "image/png")}, timeout=15)
    assert up.status_code in (200, 204), up.text
    number = "Q" + uuid.uuid4().hex[:11].upper()
    body = {"number": number, "expiry": (date.today() + timedelta(days=700)).isoformat(), "image_key": p["key"]}
    if branch != "__none__":
        body["branch"] = branch
    r = httpx.post(URL, headers=c["headers"], json=body, timeout=15)
    return {"response": r, "number": number, "id": r.json().get("id")}


def queue(s, **params) -> httpx.Response:
    return httpx.get(URL, headers=s["headers"], params=params, timeout=30)


def everything(s, **params) -> tuple[list, str]:
    """All pages of the queue (the shared test DB holds many PENDING licences) and the raw texts joined."""
    items, texts, offset = [], [], 0
    while True:
        r = queue(s, limit=100, offset=offset, **params)
        assert r.status_code == 200, r.text
        texts.append(r.text)
        items += r.json()["items"]
        offset += 100
        if offset >= r.json()["total"]:
            return items, "".join(texts)


@pytest.fixture(scope="module")
def three():
    flush_rate_limits()
    out = []
    for branch in ("QC", "MKT", None):
        c = customer()
        out.append(submit(c, branch) | {"customer": c})
        assert out[-1]["response"].status_code == 201, out[-1]["response"].text
        time.sleep(0.05)
    return out


def test_queue_roles():
    for role, branch in (("branch_staff", "QC"), ("fleet_admin", None), ("owner_admin", None)):
        assert queue(who(role, branch), limit=1).status_code == 200
    assert queue(who("it_admin"), limit=1).status_code == 403
    assert queue(customer(), limit=1).status_code == 403
    assert httpx.get(URL, timeout=15).status_code == 401
    assert queue(who("owner_admin"), status="BOGUS").status_code == 422


def test_queue_branch_scope(three):
    qc, mkt, shared = (x["id"] for x in three)
    desk = who("branch_staff", "QC")
    ids = {i["id"] for i in everything(desk)[0]}
    assert qc in ids and shared in ids and mkt not in ids
    assert queue(desk, branch="MKT").status_code == 403
    assert queue(desk, branch="QC").status_code == 200
    owner = who("owner_admin")
    only_mkt = {i["id"] for i in everything(owner, branch="MKT")[0]}
    assert mkt in only_mkt and qc not in only_mkt and shared not in only_mkt
    all_ids = {i["id"] for i in everything(owner)[0]}
    assert {qc, mkt, shared} <= all_ids
    assert {qc, mkt, shared} <= {i["id"] for i in everything(who("fleet_admin"))[0]}
    mkt_desk = who("branch_staff", "MKT")
    mine = {i["id"] for i in everything(mkt_desk)[0]}
    assert mkt in mine and shared in mine and qc not in mine


def test_queue_item_shape(three):
    owner = who("owner_admin")
    items, text = everything(owner)
    mine = {x["id"]: x for x in three}
    got = {i["id"]: i for i in items if i["id"] in mine}
    assert len(got) == 3
    for lid, item in got.items():
        assert set(item) == {"id", "customer_name", "submitted_at", "expiry", "status", "branch", "number_masked"}
        number = mine[lid]["number"]
        assert item["number_masked"] == "****" + number[-4:] and item["status"] == "PENDING"
        assert item["customer_name"] == "Test Customer"
        assert number not in text
    assert got[three[2]["id"]]["branch"] is None and got[three[0]["id"]]["branch"] == "QC"
    low = text.lower()
    assert "image" not in low and "http" not in low and "user_id" not in low and '"number"' not in low


def test_queue_order_and_paging(three):
    owner = who("owner_admin")
    items, _ = everything(owner)
    stamps = [i["submitted_at"] for i in items]
    assert stamps == sorted(stamps)                                   # oldest first
    order = [i["id"] for i in items if i["id"] in {x["id"] for x in three}]
    assert order == [x["id"] for x in three]
    second = queue(owner, limit=1, offset=1).json()
    assert [i["id"] for i in second["items"]] == [items[1]["id"]] and second["limit"] == 1 and second["offset"] == 1
    assert second["total"] == len(items)
    assert queue(owner, limit=101).status_code == 422
    assert queue(owner, limit=0).status_code == 422


def test_queue_status_filter(three):
    owner = who("owner_admin")
    assert not {i["id"] for i in everything(owner, status="VERIFIED")[0]} & {x["id"] for x in three}


def test_licence_branch_validation():
    c = customer()
    bad = submit(c, "XYZ")
    assert bad["response"].status_code == 422
    ok = submit(c)
    assert ok["response"].status_code == 201
    assert psql(f"SELECT branch IS NULL FROM customer.licences WHERE id = '{ok['id']}'") == "t"
