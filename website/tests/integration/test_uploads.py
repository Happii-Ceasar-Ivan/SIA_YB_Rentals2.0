"""B1-5: licence image uploads (presigned POST to private MinIO) and staff review.
Needs the compose stack up: gateway on :8080, MinIO on :9000."""
import uuid
from datetime import date, timedelta

import httpx
import pytest

from auth_helpers import GW, customer, flush_rate_limits, staff

MINIO = "http://localhost:9000"
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + b"\x00" * 17 + b"unique-" + uuid.uuid4().bytes


@pytest.fixture(autouse=True)
def _reset():
    flush_rate_limits()


def presign(cust, content_type="image/png"):
    return httpx.post(f"{GW}/api/v1/uploads/presigned-url", json={"kind": "licence", "content_type": content_type},
                      headers=cust["headers"], timeout=15)


def upload(p: dict, data: bytes, content_type="image/png") -> httpx.Response:
    fields = dict(p["fields"])
    fields["Content-Type"] = content_type
    return httpx.post(p["url"], data=fields, files={"file": ("x", data, content_type)}, timeout=15)


def add_licence(cust, key, number=None):
    number = number or f"N01-{uuid.uuid4().int % 100:02d}-{uuid.uuid4().int % 1000000:06d}"
    expiry = (date.today() + timedelta(days=730)).isoformat()
    return httpx.post(f"{GW}/api/v1/licences", headers=cust["headers"], timeout=15,
                      json={"number": number, "expiry": expiry, "image_key": key})


def uploaded_png(cust, data=PNG):
    p = presign(cust)
    assert p.status_code == 200, p.text
    p = p.json()
    r = upload(p, data)
    assert r.status_code in (200, 204), r.text
    return p


def test_upload_and_register_licence():
    c = customer()
    p = uploaded_png(c)
    assert p["key"].startswith(f"licences/{c['user_id']}/") and p["expires_in"] == 300
    r = add_licence(c, p["key"])
    assert r.status_code == 201, r.text
    assert r.json()["status"] == "PENDING"


def test_over_5mb_refused_by_minio():
    c = customer()
    p = presign(c).json()
    r = upload(p, PNG + b"\x00" * (5 * 1024 * 1024))
    assert r.status_code == 400 and "EntityTooLarge" in r.text


@pytest.mark.parametrize("ctype", ["application/pdf", "image/gif"])
def test_unsupported_content_type(ctype):
    assert presign(customer(), ctype).status_code == 422


def test_wrong_magic_rejected_and_deleted():
    c = customer()
    p = presign(c).json()
    assert upload(p, b"%PDF-1.4 not an image at all").status_code in (200, 204)
    assert add_licence(c, p["key"]).status_code == 422
    assert add_licence(c, p["key"]).status_code == 422  # object was deleted


def test_object_not_publicly_readable():
    c = customer()
    p = uploaded_png(c)
    assert httpx.get(f"{MINIO}/licences/{p['key']}", timeout=15).status_code == 403
    assert httpx.get(f"{MINIO}/licences", timeout=15).status_code == 403


def test_cannot_register_another_customers_key():
    a, b = customer(), customer()
    p = uploaded_png(b)
    assert add_licence(a, p["key"]).status_code == 422


def test_staff_sees_image_customer_does_not():
    c, s = customer(), staff()
    p = uploaded_png(c)
    lic = add_licence(c, p["key"], f"N{uuid.uuid4().int % 10**6:06d}7890")
    assert lic.status_code == 201, lic.text
    lid = lic.json()["id"]
    own = httpx.get(f"{GW}/api/v1/licences/{lid}", headers=c["headers"], timeout=15).json()
    assert "image_url" not in own and own["number_last4"] == "7890" and "number" not in own
    seen = httpx.get(f"{GW}/api/v1/licences/{lid}", headers=s["headers"], timeout=15)
    assert seen.status_code == 200, seen.text
    img = httpx.get(seen.json()["image_url"], timeout=15)
    assert img.status_code == 200 and img.content == PNG


def test_verify_flow():
    c, s = customer(), staff()
    lic = add_licence(c, uploaded_png(c)["key"])
    assert lic.status_code == 201, lic.text
    url = f"{GW}/api/v1/licences/{lic.json()['id']}/verify"
    assert httpx.post(url, headers=c["headers"], json={"decision": "REJECTED", "reason": "blurry"},
                      timeout=15).status_code == 403
    assert httpx.post(url, headers=s["headers"], json={"decision": "REJECTED"}, timeout=15).status_code == 422
    ok = httpx.post(url, headers=s["headers"], json={"decision": "REJECTED", "reason": "image is blurry"},
                    timeout=15)
    assert ok.status_code == 200 and ok.json()["status"] == "REJECTED"
    again = httpx.post(url, headers=s["headers"], json={"decision": "VERIFIED"}, timeout=15)
    assert again.status_code == 409


def test_full_licence_number_only_in_the_verification_view():
    """NFR-PRIV-002: full number + image only for branch_staff while PENDING."""
    c, desk, owner = customer(), staff(), staff("owner_admin")
    num = f"N{uuid.uuid4().int % 10**6:06d}8901"
    lid = add_licence(c, uploaded_png(c)["key"], num).json()["id"]
    url = f"{GW}/api/v1/licences/{lid}"
    o = httpx.get(url, headers=owner["headers"], timeout=15).json()
    assert "number" not in o and "image_url" not in o and o["number_last4"] == "8901"
    d = httpx.get(url, headers=desk["headers"], timeout=15).json()
    assert d["number"] == num and "image_url" in d
    assert httpx.post(url + "/verify", headers=desk["headers"], json={"decision": "VERIFIED"},
                      timeout=15).status_code == 200
    after = httpx.get(url, headers=desk["headers"], timeout=15).json()
    assert after["status"] == "VERIFIED" and "number" not in after and "image_url" not in after
