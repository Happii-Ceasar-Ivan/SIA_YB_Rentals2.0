"""B7-6a: data export (RA 10173): contract entry, gateway route and the pure helpers of shared/privacy.py."""
import ast
import json
import re
import uuid

import pytest
from pathlib import Path

from shared import privacy

ROOT = Path(__file__).resolve().parents[2]
CONTRACT = ROOT / "contract" / "openapi.v1.json"
GATEWAY = ROOT / "services" / "gateway" / "main.py"
PATH = "/api/v1/me/data-export"
REQUIRED = ["format_version", "generated_at", "account", "profile", "licences", "consents", "reservations",
            "rentals", "invoices", "emails", "truncated"]


def _doc():
    return json.loads(CONTRACT.read_text(encoding="utf-8"))


def test_data_export_path_in_the_contract():
    op = _doc()["paths"][PATH]["post"]
    assert op["x-roles"] == ["customer"]
    assert op["security"] == [{"bearerAuth": []}]
    for code in ("200", "401", "403", "429", "503"):
        assert code in op["responses"], code
    assert op["responses"]["200"]["content"]["application/json"]["schema"] == {"$ref": "#/components/schemas/DataExport"}
    assert "Content-Disposition" in json.dumps(op["responses"]["200"]["headers"])
    assert "Retry-After" in json.dumps(op["responses"]["429"]["headers"])
    assert "requestBody" not in op


def test_data_export_schema_requires_every_section():
    s = _doc()["components"]["schemas"]["DataExport"]
    assert s["required"] == REQUIRED
    assert set(REQUIRED) <= set(s["properties"])
    # nothing secret can be part of the shape
    text = json.dumps(s).lower()
    for banned in ("password", "mfa_secret", "token", "image_key", "image_url", "verified_by", "released_by"):
        assert banned not in text, banned
    assert "number_last4" in json.dumps(s) and '"number"' not in json.dumps(s["properties"]["licences"])


def test_internal_privacy_endpoints_are_not_in_the_contract():
    text = CONTRACT.read_text(encoding="utf-8")
    assert "privacy-export" not in text and "privacy-summary" not in text


def test_gateway_route_is_customer_only_and_not_a_wildcard():
    tree = ast.parse(GATEWAY.read_text(encoding="utf-8"))
    consts, routes = {}, None
    for node in tree.body:
        if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name):
            n = node.targets[0].id
            if n == "ROUTES":
                routes = node.value
            elif isinstance(node.value, ast.Call) and getattr(node.value.func, "id", "") == "frozenset"                     and isinstance(node.value.args[0], ast.Set):
                consts[n] = set(ast.literal_eval(node.value.args[0]))
    hits = [t for t in routes.elts if "data-export" in ast.unparse(t.elts[1])]
    assert len(hits) == 1
    t = hits[0]
    assert ast.literal_eval(t.elts[0]) == "POST"
    assert ast.literal_eval(t.elts[1].args[0]) == r"^/api/v1/me/data-export$"
    assert ast.literal_eval(t.elts[2]) == "customer"
    assert ast.literal_eval(t.elts[3]) == "/v1/me/data-export"
    assert consts[t.elts[4].id] == {"customer"}
    assert not any("privacy" in ast.unparse(r.elts[1]) or "/internal" in ast.unparse(r.elts[1]) for r in routes.elts)


def test_deleted_customer_id_is_a_valid_uuid():
    assert str(uuid.UUID(privacy.DELETED_CUSTOMER_ID)) == privacy.DELETED_CUSTOMER_ID
    assert privacy.DELETED_CUSTOMER_ID == "00000000-0000-0000-0000-000000000000"
    assert privacy.ROUTING_KEY == "customer.deletion.requested"


def test_mask_licence_number_keeps_only_the_last_four():
    assert privacy.mask_licence_number("N01-23-456789") == "6789"
    assert privacy.mask_licence_number("AB1") == "AB1"
    assert privacy.mask_licence_number("") == ""


def test_cap_truncates_past_the_limit():
    rows, cut = privacy.cap(list(range(privacy.MAX_ITEMS)))
    assert len(rows) == privacy.MAX_ITEMS and cut is False
    rows, cut = privacy.cap(list(range(privacy.MAX_ITEMS + 1)))
    assert len(rows) == privacy.MAX_ITEMS and cut is True and rows[-1] == privacy.MAX_ITEMS - 1
    assert privacy.cap([]) == ([], False)
    assert privacy.FETCH_LIMIT == privacy.MAX_ITEMS + 1


def test_export_filename_is_a_safe_date():
    from datetime import datetime, timezone
    name = privacy.export_filename(datetime(2026, 12, 7, 23, 59, tzinfo=timezone.utc))
    assert re.fullmatch(r"yb-data-export-\d{8}\.json", name)
    assert name == "yb-data-export-20261207.json"


# ---- B7-6b: customer deletion request ------------------------------------------------------------
DEL_PATH = "/api/v1/me/deletion-request"
CUSTOMER_MAIN = ROOT / "services" / "customer" / "main.py"


def test_deletion_path_in_the_contract():
    doc = _doc()
    op = doc["paths"][DEL_PATH]["post"]
    assert op["x-roles"] == ["customer"] and op["security"] == [{"bearerAuth": []}]
    for code in ("202", "401", "403", "409", "422", "429", "503"):
        assert code in op["responses"], code
    assert "Retry-After" in json.dumps(op["responses"]["429"]["headers"])
    assert op["requestBody"]["required"] is True
    assert op["requestBody"]["content"]["application/json"]["schema"] == {"$ref": "#/components/schemas/DeletionRequest"}
    assert op["responses"]["202"]["content"]["application/json"]["schema"] == {"$ref": "#/components/schemas/DeletionResult"}
    req = doc["components"]["schemas"]["DeletionRequest"]
    assert req["required"] == ["password", "confirm"] and req["additionalProperties"] is False
    assert req["properties"]["confirm"]["enum"] == ["DELETE"]
    res = doc["components"]["schemas"]["DeletionResult"]
    assert res["required"] == ["status", "requested_at", "deleted", "anonymised", "kept"]
    assert res["properties"]["kept"]["items"]["required"] == ["item", "reason", "until"]
    text = json.dumps(op)
    for code in ("PASSWORD_CONFIRM_FAILED", "UPCOMING_RESERVATION", "OPEN_RENTAL", "UNPAID_INVOICE_OR_REFUND",
                 "ALREADY_DELETED"):
        assert code in text, code


def test_deletion_gateway_route_is_customer_only_and_keeps_set_cookie():
    tree = ast.parse(GATEWAY.read_text(encoding="utf-8"))
    routes = next(n.value for n in tree.body if isinstance(n, ast.Assign) and isinstance(n.targets[0], ast.Name)
                  and n.targets[0].id == "ROUTES")
    hits = [t for t in routes.elts if "deletion-request" in ast.unparse(t.elts[1])]
    assert len(hits) == 1
    t = hits[0]
    assert ast.literal_eval(t.elts[0]) == "POST" and ast.literal_eval(t.elts[2]) == "customer"
    assert ast.literal_eval(t.elts[3]) == "/v1/me/deletion-request"
    assert ast.unparse(t.elts[4]) == "CUSTOMER"
    opts = ast.literal_eval(t.elts[5])
    assert "set_cookies" in opts and "cookies" not in opts      # bearer auth only; the clearing Set-Cookie passes


def test_deletion_model_is_strict():
    tree = ast.parse(CUSTOMER_MAIN.read_text(encoding="utf-8"))
    cls = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == "DeletionRequestIn")
    src = ast.unparse(cls)
    assert "extra='forbid'" in src
    assert "confirm: Literal['DELETE']" in src
    assert "password: str = Field(min_length=1, max_length=256)" in src


def test_deletion_texts_are_fixed_constants():
    assert privacy.DELETION_STATUS == "ACCEPTED"
    assert len(privacy.DELETION_DELETED) == 4 and len(privacy.DELETION_ANONYMISED) == 1
    assert [set(k) for k in privacy.DELETION_KEPT] == [{"item", "reason", "until"}] * 5
    assert "3 years" in privacy.DELETION_KEPT[1]["until"]
    assert privacy.DELETION_DELETED[2] == "driver's licence number (image removed now, or retried within the hour)"
    assert privacy.DELETION_ANONYMISED == [
        "your id on reservations, rentals, invoices and email log will be replaced by a placeholder shortly"]
    assert privacy.DELETED_EMAIL_FMT.format(id="x") == "deleted+x@deleted.invalid"
    body = privacy.deletion_result("2026-12-07T01:00:00+00:00")
    assert body["status"] == "ACCEPTED" and body["requested_at"] == "2026-12-07T01:00:00+00:00"
    assert set(body) == {"status", "requested_at", "deleted", "anonymised", "kept"}


def test_deletion_reasons_map():
    assert privacy.refusal_reasons(booking=0, billing=0, rental=0) == []
    assert privacy.refusal_reasons(booking=2, billing=0, rental=0) == ["UPCOMING_RESERVATION"]
    assert privacy.refusal_reasons(booking=1, billing=1, rental=1) == [
        "UPCOMING_RESERVATION", "UNPAID_INVOICE_OR_REFUND", "OPEN_RENTAL"]
    assert privacy.refusal_reasons(booking=0, billing=3, rental=0) == ["UNPAID_INVOICE_OR_REFUND"]


def test_delete_failure_limiter_counts_only_failures_and_fails_closed():
    import asyncio
    import sys
    sys.path.insert(0, str(ROOT / "services"))
    from customer import ratelimit as rl

    class Pipe:
        def __init__(self, r): self.r, self.ops = r, []
        def incr(self, k): self.ops.append(k)
        def expire(self, k, s, nx=False): self.r.ttls.setdefault(k, s)
        async def execute(self):
            out = []
            for k in self.ops:
                self.r.n[k] = self.r.n.get(k, 0) + 1
                out.append(self.r.n[k])
            return out + [True]

    class R:
        def __init__(self): self.n, self.ttls = {}, {}
        def pipeline(self, transaction=True): return Pipe(self)
        async def get(self, k): return self.n.get(k)
        async def ttl(self, k): return self.ttls.get(k, -1)

    async def go():
        r = R()
        assert await rl.delete_blocked(r, "u1") is False
        for _ in range(rl.DELETE_FAILS_PER_USER):
            await rl.record_delete_failure(r, "u1")
        assert await rl.delete_blocked(r, "u1") is True
        assert await rl.delete_blocked(r, "u2") is False
        assert 0 < await rl.delete_retry_after(r, "u1") <= 3600

        class Down:
            async def get(self, k): raise OSError("down")
        with pytest.raises(rl.StoreUnavailable):
            await rl.delete_blocked(Down(), "u1")
    asyncio.run(go())
