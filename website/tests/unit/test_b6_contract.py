"""B6: the contract follows the code. Version, enums the code emits, `required` everywhere, new paths + roles."""
import ast
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CONTRACT = ROOT / "contract" / "openapi.v1.json"
GATEWAY = ROOT / "services" / "gateway" / "main.py"
PATCH_SCHEMAS = {"VehiclePatch", "StaffUserPatch"}          # a patch body has no required keys (minProperties 1)


def _doc():
    return json.loads(CONTRACT.read_text(encoding="utf-8"))


def _py_sources():
    return [p for p in (ROOT / "services").rglob("*.py") if "__pycache__" not in p.parts]


def test_contract_version():
    assert _doc()["info"]["version"] == "1.0.0-b6"


def _found(pattern: str) -> set[str]:
    out = set()
    for p in _py_sources():
        for m in re.finditer(pattern, p.read_text(encoding="utf-8")):
            out.update(g for g in m.groups() if g)
    return out


def test_emitted_enums_in_contract():
    s = _doc()["components"]["schemas"]
    void = set(s["Invoice"]["properties"]["void_reason"]["enum"]) - {None}
    fixed_void = {"CANCELLED", "HOLD_EXPIRED", "FULLY_WAIVED"}       # `void_reason = $n` call sites pass these
    assert fixed_void <= void
    assert _found(r"void_reason = '(\w+)'") <= void
    cancel = set(s["ReservationDetail"]["properties"]["cancel_reason"]["enum"]) - {None}
    assert {"CUSTOMER", "STAFF", "HOLD_EXPIRED"} <= cancel
    assert _found(r"cancel_reason = '(\w+)'") <= cancel
    assert _found(r'reason = "(\w+)" if desk else "(\w+)"') <= cancel
    assert set(s["CancelResult"]["properties"]["cancel_reason"]["enum"]) == {"CUSTOMER", "STAFF"}
    assert _found(r"void_reason = '(\w+)'") and _found(r'reason = "(\w+)" if desk else "(\w+)"')   # the scan finds something


def test_every_object_schema_has_required():
    missing = [n for n, x in _doc()["components"]["schemas"].items()
               if isinstance(x, dict) and x.get("type") == "object" and "properties" in x
               and "required" not in x and n not in PATCH_SCHEMAS]
    assert missing == []
    for n in PATCH_SCHEMAS:
        assert _doc()["components"]["schemas"][n]["minProperties"] == 1


def _gateway_roles() -> dict[tuple[str, str], set[str]]:
    tree = ast.parse(GATEWAY.read_text(encoding="utf-8"))
    consts, routes = {}, None
    for node in tree.body:
        if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name):
            name = node.targets[0].id
            if name == "ROUTES":
                routes = node.value
            elif isinstance(node.value, ast.Call) and getattr(node.value.func, "id", "") == "frozenset" \
                    and isinstance(node.value.args[0], ast.Set):
                consts[name] = set(ast.literal_eval(node.value.args[0]))
    out = {}
    for tup in routes.elts:
        method, call, roles = ast.literal_eval(tup.elts[0]), tup.elts[1], tup.elts[4]
        arg = call.args[0]
        text = "".join(p.value if isinstance(p, ast.Constant) else "{}" for p in arg.values) \
            if isinstance(arg, ast.JoinedStr) else ast.literal_eval(arg)
        text = text.removeprefix("^").removesuffix("$")
        text = re.sub(r"\(\?P<id>\{\}\)", "{id}", text)
        if isinstance(roles, ast.Name) and roles.id in consts:
            out[(method, text)] = consts[roles.id]
    return out


def test_new_paths_present():
    doc, gw = _doc(), _gateway_roles()
    expected = [("GET", "/api/v1/admin/audit"), ("GET", "/api/v1/admin/users"), ("POST", "/api/v1/admin/users"),
                ("PATCH", "/api/v1/admin/users/{id}"), ("POST", "/api/v1/admin/users/{id}/reset-password"),
                ("POST", "/api/v1/admin/users/{id}/reset-totp"), ("GET", "/api/v1/licences")]
    for method, path in expected:
        op = doc["paths"][path][method.lower()]
        assert set(op["x-roles"]) == gw[(method, path)], (method, path, op["x-roles"], gw.get((method, path)))
        assert op["security"] == [{"bearerAuth": []}] and "401" in op["responses"] and "403" in op["responses"]
    assert gw[("GET", "/api/v1/admin/audit")] == {"it_admin", "owner_admin"}
    assert gw[("POST", "/api/v1/admin/users")] == {"it_admin"}
    assert gw[("GET", "/api/v1/licences")] == {"branch_staff", "fleet_admin", "owner_admin"}
    for ref in ("AuditPage", "StaffUserPage", "StaffUserCreated", "SetupLinkSent", "LicenceQueuePage"):
        assert ref in doc["components"]["schemas"]
    assert doc["components"]["schemas"]["LicenceIn"]["properties"]["branch"]["enum"] == ["QC", "MKT", "NAIA", None]
