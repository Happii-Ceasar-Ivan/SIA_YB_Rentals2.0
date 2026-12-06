"""B6-5 audit log viewer (FR-ADM-002): GET /api/v1/admin/audit, it_admin + owner_admin, merged over 7 services.
Needs the test stack up. Seeds rows with psql (admin DB role) where a real action would be heavy."""
import json
import subprocess
import time
import uuid
from datetime import datetime

import httpx
import pytest

from auth_helpers import GW, customer, flush_rate_limits, staff
from helpers import POC, PH, SERVICE_PORTS, psql, raw_send

URL = f"{GW}/api/v1/admin/audit"
_cache: dict = {}


@pytest.fixture(autouse=True)
def _clean_limits():
    flush_rate_limits()
    yield


def who(role, branch=None):
    hit = _cache.get(role)
    if hit is None or time.monotonic() - hit[0] > 600:
        flush_rate_limits()
        _cache[role] = (time.monotonic(), staff(role, branch))
    return _cache[role][1]


def seed(schema, actor, action, entity, entity_id, details=None, when="now()"):
    psql(f"INSERT INTO {schema}.audit_log(actor, action, entity, entity_id, details, occurred_at) VALUES "
         f"('{actor}', '{action}', '{entity}', '{entity_id}', '{json.dumps(details or {})}'::jsonb, {when})")


def get(who_, **params):
    return httpx.get(URL, headers=who_["headers"], params=params, timeout=30)


def test_audit_roles():
    for role in ("it_admin", "owner_admin"):
        assert get(who(role)).status_code == 200
    for role, branch in (("fleet_admin", None), ("branch_staff", "QC")):
        assert get(who(role, branch)).status_code == 403
    assert get(customer()).status_code == 403
    assert httpx.get(URL, timeout=15).status_code == 401


def test_audit_merges_all_services():
    it = who("it_admin")
    marker = uuid.uuid4().hex
    seed("billing", "system", "invoice.waiver", "invoice", marker, {"amount": 50000})
    fleet = who("fleet_admin")
    r = httpx.patch(f"{GW}/api/v1/vehicles/1", headers=fleet["headers"], json={"odometer_km": 1000}, timeout=15)
    assert r.status_code == 200, r.text
    peek = httpx.get(f"{GW}/api/v1/admin/dlq/notification.dlq/messages", headers=it["headers"], timeout=30)
    assert peek.status_code == 200, peek.text
    body = get(it, limit=100).json()
    services = {i["service"] for i in body["items"]}
    assert {"billing", "fleet", "notification"} <= services, services
    ats = [datetime.fromisoformat(i["at"]) for i in body["items"]]
    assert ats == sorted(ats, reverse=True)
    assert body["total"] >= len(body["items"]) and body["limit"] == 100 and body["offset"] == 0
    assert set(body["items"][0]) == {"service", "id", "at", "actor_id", "actor_role", "action", "entity",
                                     "entity_id", "detail"}


def test_audit_filters():
    owner = who("owner_admin")
    eid, marker = "e" + uuid.uuid4().hex[:12], uuid.uuid4().hex[:8]
    actor = str(uuid.uuid4())
    seed("fleet", actor, "vehicle.marker_x", "vehicle", eid, {"code": 1})
    seed("fleet", actor, "vehicle.marker_x", "vehicle", eid + "old", {"code": 2},
         when="now() - interval '2 days'")
    only = get(owner, service="fleet", entity_id=eid).json()
    assert [i["entity_id"] for i in only["items"]] == [eid] and only["items"][0]["service"] == "fleet"
    assert only["items"][0]["actor_id"] == actor and only["items"][0]["actor_role"] is None   # unknown id
    assert {i["service"] for i in get(owner, service="fleet", limit=20).json()["items"]} == {"fleet"}
    assert len(get(owner, actor=actor).json()["items"]) == 2
    pref = get(owner, action="vehicle.marker", actor=actor).json()
    assert len(pref["items"]) == 2 and pref["total"] == 2                       # prefix match
    assert get(owner, action="marker_x", actor=actor).json()["items"] == []     # not a substring match
    today = datetime.now(PH).date().isoformat()
    day = get(owner, actor=actor, **{"from": today, "to": today}).json()
    assert [i["entity_id"] for i in day["items"]] == [eid]                      # yesterday-1 row excluded
    assert get(owner, action="dlq.", limit=5).json()["items"] == [] or all(
        i["action"].startswith("dlq.") for i in get(owner, action="dlq.", limit=5).json()["items"])


def test_audit_limits():
    owner = who("owner_admin")
    assert get(owner, limit=101).status_code == 422
    assert get(owner, limit=100, offset=950).status_code == 422
    assert get(owner, service="xyz").status_code == 422
    assert get(owner, **{"from": "2026-12-06", "to": "2026-12-05"}).status_code == 422
    assert get(owner, **{"from": "2025-01-01", "to": "2026-12-05"}).status_code == 422     # > 366 days
    r = get(owner, limit=0)
    assert r.status_code == 422 and r.json()["errors"][0]["field"] == "limit"


def test_audit_it_admin_masking():
    it, owner = who("it_admin"), who("owner_admin")
    cust = customer()
    eid = "m" + uuid.uuid4().hex[:12]
    seed("booking", cust["user_id"], "reservation.note", "reservation", eid,
         {"reason": "call Maria 09171234567", "customer_name": "Maria", "plate": "ABC123"})
    seed("booking", cust["user_id"], "user.probe", "user", cust["user_id"], {"role": "customer"})
    i = get(it, service="booking", entity_id=eid).json()["items"][0]
    assert i["actor_id"] is None and i["actor_role"] == "customer"
    assert i["detail"] == {"reason": "[removed]", "customer_name": "[removed]", "plate": "ABC123"}
    u = get(it, service="booking", entity_id=cust["user_id"]).json()["items"][0]
    assert u["entity_id"] is None and u["actor_id"] is None
    text = json.dumps(get(it, service="booking", actor=cust["user_id"]).json())
    assert cust["user_id"] not in text and "Maria" not in text and "0917" not in text
    o = get(owner, service="booking", entity_id=eid).json()["items"][0]
    assert o["actor_id"] == cust["user_id"] and o["actor_role"] == "customer"
    assert o["detail"]["customer_name"] == "[removed]" and o["detail"]["plate"] == "ABC123"
    assert "[number]" in o["detail"]["reason"] and "0917" not in o["detail"]["reason"]
    assert "Maria" in o["detail"]["reason"]            # free text is masked for numbers/e-mails, not rewritten


def test_audit_view_is_audited():
    it = who("it_admin")
    marker = "v" + uuid.uuid4().hex[:10]
    assert get(it, service="fleet", entity_id=marker, limit=7).status_code == 200
    row = psql("SELECT actor || '|' || details::text FROM notification.audit_log WHERE action = 'audit.view' "
               f"AND details->'filters'->>'entity_id' = '{marker}'")
    actor, details = row.split("|", 1)
    d = json.loads(details)
    assert actor == it["user_id"] and d["filters"] == {"service": "fleet", "entity_id": marker} and d["returned"] == 0


def test_internal_audit_refuses_identity():
    ident = {"X-User-Id": str(uuid.uuid4()), "X-User-Role": "it_admin"}
    for port in sorted(SERVICE_PORTS):
        r = httpx.get(f"http://127.0.0.1:{port}/internal/v1/audit", headers=ident, timeout=15)
        assert r.status_code == 403, (port, r.status_code)
        assert raw_send("GET", f"http://127.0.0.1:{port}/internal/v1/audit").status_code in (401, 403)
    ok = httpx.get("http://127.0.0.1:8006/internal/v1/audit", params={"upto": 1}, timeout=15)
    assert ok.status_code == 200 and set(ok.json()) == {"items", "total"}
    r = httpx.post("http://127.0.0.1:8005/internal/v1/users/roles", json={"ids": [str(uuid.uuid4())]},
                   headers=ident, timeout=15)
    assert r.status_code == 403


def test_audit_source_down():
    it = who("it_admin")
    try:
        subprocess.run(["docker", "compose", "stop", "reporting"], cwd=POC, capture_output=True, check=True)
        r = get(it)
        assert r.status_code == 503 and r.json()["detail"] == "reporting"
        assert get(it, service="fleet").status_code == 200          # other sources are not affected
    finally:
        subprocess.run(["docker", "compose", "start", "reporting"], cwd=POC, capture_output=True)
        for _ in range(40):
            try:
                if httpx.get("http://127.0.0.1:8008/health", timeout=2).status_code == 200:
                    break
            except httpx.HTTPError:
                pass
            time.sleep(1)
