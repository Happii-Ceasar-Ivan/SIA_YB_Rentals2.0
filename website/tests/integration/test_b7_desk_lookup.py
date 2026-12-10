"""B7-4 desk booking lookup: GET /api/v1/branches/{id}/bookings?q= (branch_staff, fleet_admin, owner_admin).

Seeds three reservations on three fresh fleet vehicles (known plates) for three customers with unique names:
  r1: picked up at QC, returned at QC        (customer A)
  r2: picked up at MKT, returned at QC       (customer B, one-way)
  r3: picked up and returned at NAIA         (customer C)
"""
import json
import time
import uuid
from datetime import datetime, timedelta

import httpx
import pytest

from auth_helpers import GW, flush_rate_limits, login, session_from, signup, staff
from helpers import PH, psql, raw_send

_cache: dict = {}
ROW_KEYS = {"id", "reference", "plate", "vehicle_class", "pickup_branch", "return_branch", "start_at", "end_at",
            "status", "amount", "customer_name"}


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield
    flush_rate_limits()


def who(role, branch=None):
    key = (role, branch)
    hit = _cache.get(key)
    if hit is None or time.monotonic() - hit[0] > 600:
        flush_rate_limits()
        _cache[key] = (time.monotonic(), staff(role, branch))
    return _cache[key][1]


def alpha(n: int) -> str:
    return "".join(chr(97 + int(c, 16)) for c in uuid.uuid4().hex[:n])


def url(branch: str) -> str:
    return f"{GW}/api/v1/branches/{branch}/bookings"


def search(s, branch, q=None, **params) -> httpx.Response:
    if q is not None:
        params["q"] = q
    return httpx.get(url(branch), headers=s["headers"], params=params, timeout=30)


def wait_copy(vid: int) -> None:
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if psql(f"SELECT status FROM booking.vehicles WHERE id = {vid}") == "AVAILABLE":
            return
        time.sleep(0.1)
    raise AssertionError(f"booking copy of vehicle {vid} never became AVAILABLE")


@pytest.fixture(scope="module")
def seed():
    flush_rate_limits()
    tag = uuid.uuid4().hex[:6].upper()
    admin = who("fleet_admin")
    base = datetime(2031, 3, 1, 9, tzinfo=PH) + timedelta(days=int(uuid.uuid4().int % 3000))
    out, vids = {"tag": tag}, []
    plan = [("r1", "QC", "QC", 0), ("r2", "MKT", "QC", 5), ("r3", "NAIA", "NAIA", 10)]
    try:
        for n, (name, pickup, ret, shift) in enumerate(plan, start=1):
            plate = f"ZT-{tag}{n}"
            first, last = "Zq" + alpha(8), "Yx" + alpha(8)
            c = signup(name=f"{first} {last}")
            r = httpx.post(f"{GW}/api/v1/vehicles", headers=admin["headers"],
                           json={"plate": plate, "vehicle_class": "ECONOMY_SEDAN", "branch": pickup}, timeout=15)
            assert r.status_code == 201, r.text
            vid = r.json()["id"]
            vids.append(vid)
            wait_copy(vid)
            start = base + timedelta(days=shift)
            rid = psql(f"""WITH x AS (INSERT INTO booking.reservations
                             (vehicle_id, customer_id, start_at, end_at, status, amount, return_branch)
                           VALUES ({vid}, '{c['user_id']}', '{start.isoformat()}', '{(start + timedelta(days=2)).isoformat()}',
                                   'CONFIRMED', 3000.00, '{ret}') RETURNING id) SELECT id FROM x""")
            out[name] = {"id": rid, "plate": plate, "first": first, "full": f"{first} {last}", "customer": c,
                         "pickup": pickup, "ret": ret}
        yield out
    finally:
        for vid in vids:
            httpx.patch(f"{GW}/api/v1/vehicles/{vid}", headers=admin["headers"], json={"status": "RETIRED"}, timeout=15)


def ids(resp) -> list[str]:
    assert resp.status_code == 200, resp.text
    return [i["id"] for i in resp.json()["items"]]


def test_roles_allowed(seed):
    r1, r2, r3 = seed["r1"], seed["r2"], seed["r3"]
    assert r1["id"] in ids(search(who("branch_staff", "QC"), "QC", r1["plate"]))
    assert r3["id"] in ids(search(who("fleet_admin"), "NAIA", r3["plate"]))
    assert r2["id"] in ids(search(who("owner_admin"), "MKT", r2["plate"]))


def test_roles_denied(seed):
    q = seed["r1"]["plate"]
    assert search(who("it_admin"), "QC", q).status_code == 403
    cust = signup()
    c = session_from(login(cust["email"], cust["password"]))
    assert search(c, "QC", q).status_code == 403
    assert httpx.get(url("QC"), params={"q": q}, timeout=15).status_code == 401
    assert search(who("owner_admin"), "XYZ", q).status_code == 404


def test_other_branch_staff_403(seed):
    r2 = seed["r2"]
    r = search(who("branch_staff", "QC"), "MKT", r2["plate"])
    assert r.status_code == 403
    assert "items" not in r.text and r2["plate"] not in r.text and r2["first"] not in r.text


def test_scope_no_leak(seed):
    r3 = seed["r3"]
    qc = who("branch_staff", "QC")
    for q in (r3["plate"], r3["first"], r3["id"]):
        r = search(qc, "QC", q)
        assert r.status_code == 200 and r.json()["items"] == [] and r.json()["total"] == 0
        assert r3["plate"] not in r.text and r3["first"] not in r.text


def test_return_branch_included(seed):
    r2 = seed["r2"]
    got = search(who("branch_staff", "QC"), "QC", r2["plate"]).json()["items"]
    assert [i["id"] for i in got] == [r2["id"]]
    assert got[0]["pickup_branch"] == "MKT" and got[0]["return_branch"] == "QC"
    # and the MKT desk (pickup branch) sees it too
    assert [i["id"] for i in search(who("branch_staff", "MKT"), "MKT", r2["plate"]).json()["items"]] == [r2["id"]]


def test_search_by_plate(seed):
    r1, tag = seed["r1"], seed["tag"]
    desk = who("branch_staff", "QC")
    for q in (r1["plate"], r1["plate"].lower(), f"zt-{tag}", f"zt {tag}", f"ZT{tag}1", f"Zt-{tag.lower()}"):
        assert r1["id"] in ids(search(desk, "QC", q)), q
    assert r1["id"] not in ids(search(desk, "QC", f"ZT-{tag}9"))


def test_search_by_ref_prefix(seed):
    r1 = seed["r1"]
    desk = who("branch_staff", "QC")
    assert ids(search(desk, "QC", r1["id"][:8])) == [r1["id"]]
    assert ids(search(desk, "QC", r1["id"].upper())) == [r1["id"]]
    assert ids(search(desk, "QC", r1["id"])) == [r1["id"]]
    assert ids(search(desk, "QC", f"  {r1['id'][:8]} ")) == [r1["id"]]
    seven = search(desk, "QC", r1["id"][:7])                           # too short to count as a reference
    assert seven.status_code == 200 and r1["id"] not in [i["id"] for i in seven.json()["items"]]


def test_search_by_name(seed):
    r1 = seed["r1"]
    desk = who("branch_staff", "QC")
    assert ids(search(desk, "QC", r1["first"])) == [r1["id"]]
    assert ids(search(desk, "QC", r1["first"][:6].upper())) == [r1["id"]]
    assert ids(search(desk, "QC", r1["full"].lower())) == [r1["id"]]
    for q in ("%%%", "a_b", "%", "___", "abc%", "a%b"):
        assert search(desk, "QC", q).status_code == 422, q


def test_row_shape_minimal(seed):
    r1 = seed["r1"]
    body = search(who("fleet_admin"), "QC", r1["plate"]).json()
    assert set(body) == {"items", "total", "limit", "offset"}
    row = body["items"][0]
    assert set(row) == ROW_KEYS
    assert row["reference"] == row["id"][:8] and row["plate"] == r1["plate"] and row["status"] == "CONFIRMED"
    assert row["pickup_branch"] == "QC" and row["return_branch"] == "QC" and row["amount"] == 3000.0
    assert row["vehicle_class"] == "ECONOMY_SEDAN"
    text = json.dumps(body).lower()
    assert r1["customer"]["email"].lower() not in text and r1["customer"]["user_id"] not in text
    assert "09171234567" not in text and "customer_id" not in text


def test_customer_name_for_admin(seed):
    r1 = seed["r1"]
    assert search(who("fleet_admin"), "QC", r1["plate"]).json()["items"][0]["customer_name"] == r1["full"]
    assert search(who("branch_staff", "QC"), "QC", r1["plate"]).json()["items"][0]["customer_name"] == r1["full"]


def test_q_validation(seed):
    desk = who("branch_staff", "QC")
    assert search(desk, "QC").status_code == 422                       # missing
    for q in ("ab", "x" * 65, "abc;", "abc\"def", "a%bc", "ab\\c", "   ab  "):
        r = search(desk, "QC", q)
        assert r.status_code == 422, q
    echo = "Qzv" + alpha(12) + ";"                                      # the text is never echoed
    r = search(desk, "QC", echo)
    assert r.status_code == 422 and echo[:-1] not in r.text
    assert search(desk, "QC", "x" * 64).status_code == 200


def test_paging(seed):
    r1, r2 = seed["r1"], seed["r2"]
    admin, q = who("fleet_admin"), f"zt-{seed['tag']}"
    full = search(admin, "QC", q).json()
    assert full["total"] == 2 and full["limit"] == 20 and full["offset"] == 0
    assert [i["id"] for i in full["items"]] == [r2["id"], r1["id"]]     # start_at DESC (r2 starts later)
    p1 = search(admin, "QC", q, limit=1, offset=0).json()
    p2 = search(admin, "QC", q, limit=1, offset=1).json()
    assert [i["id"] for i in p1["items"]] == [r2["id"]] and [i["id"] for i in p2["items"]] == [r1["id"]]
    assert p1["total"] == p2["total"] == 2 and p2["offset"] == 1 and p1["limit"] == 1
    assert search(admin, "QC", q, limit=51).status_code == 422
    assert search(admin, "QC", q, limit=0).status_code == 422
    assert search(admin, "QC", q, offset=1001).status_code == 422
    assert search(admin, "QC", q, offset=-1).status_code == 422


def audit_rows(actor: str) -> list[dict]:
    out = psql(f"SELECT details::text FROM booking.audit_log WHERE action = 'reservation.search' "
               f"AND actor = '{actor}' ORDER BY id")
    return [json.loads(line) for line in out.splitlines() if line]


def test_audit_row(seed):
    r1 = seed["r1"]
    s = staff("branch_staff", "QC")
    flush_rate_limits()
    assert audit_rows(s["user_id"]) == []
    assert search(s, "QC", r1["first"]).status_code == 200
    row = psql(f"SELECT actor || '|' || entity || '|' || entity_id FROM booking.audit_log "
               f"WHERE action = 'reservation.search' AND actor = '{s['user_id']}'")
    assert row == f"{s['user_id']}|branch|QC"
    rows = audit_rows(s["user_id"])
    assert len(rows) == 1
    d = rows[0]
    assert d["q_len"] == len(r1["first"]) and d["results"] == 1 and d["names_returned"] == 1
    assert "name" in d["q_kind"]
    text = json.dumps(d).lower()
    for secret in (r1["first"], r1["full"], r1["plate"], r1["customer"]["user_id"], r1["customer"]["email"]):
        assert secret.lower() not in text


def test_audit_on_zero_results(seed):
    s = staff("branch_staff", "QC")
    flush_rate_limits()
    q = "Nobody" + alpha(10)
    r = search(s, "QC", q)
    assert r.status_code == 200 and r.json()["total"] == 0
    rows = audit_rows(s["user_id"])
    assert len(rows) == 1 and rows[0]["results"] == 0 and rows[0]["q_len"] == len(q)
    assert q.lower() not in json.dumps(rows[0]).lower()


def test_rate_limit(seed):
    s = staff("branch_staff", "QC")
    flush_rate_limits()
    codes = [search(s, "QC", seed["r1"]["plate"]).status_code for _ in range(31)]
    assert codes[:30] == [200] * 30 and codes[30] == 429
    r = search(s, "QC", seed["r1"]["plate"])
    assert r.status_code == 429 and int(r.headers["retry-after"]) > 0


def test_internal_names_not_routed(seed):
    h = who("owner_admin")["headers"]
    for path in ("/api/v1/internal/v1/users/names", "/internal/v1/users/names", "/api/v1/users/names"):
        assert httpx.post(GW + path, headers=h, json={"ids": []}, timeout=15).status_code == 404, path


def test_internal_names_rejects_identity(seed):
    hdr = {"X-User-Id": str(uuid.uuid4()), "X-User-Role": "owner_admin"}
    r = httpx.post("http://127.0.0.1:8005/internal/v1/users/names", headers=hdr, json={"ids": []}, timeout=15)
    assert r.status_code == 403
    r = raw_send("POST", "http://127.0.0.1:8005/internal/v1/users/names", json={"ids": []})   # no internal key
    assert r.status_code in (401, 403)


def test_internal_names_direct(seed):
    a, b = seed["r1"], seed["r2"]
    both = [a["customer"]["user_id"], b["customer"]["user_id"]]
    url_ = "http://127.0.0.1:8005/internal/v1/users/names"
    r = httpx.post(url_, json={"ids": both}, timeout=15)
    assert r.status_code == 200 and r.json()["names"] == {both[0]: a["full"], both[1]: b["full"]}
    only = httpx.post(url_, json={"ids": both, "q": a["first"][:5]}, timeout=15).json()["names"]
    assert only == {both[0]: a["full"]}
    assert httpx.post(url_, json={"ids": both, "q": "%%%"}, timeout=15).json()["names"] == {}      # no wildcard
    assert httpx.post(url_, json={"ids": both, "q": "ab"}, timeout=15).status_code == 422
    assert httpx.post(url_, json={"ids": [str(uuid.uuid4())] * 501}, timeout=15).status_code == 422
