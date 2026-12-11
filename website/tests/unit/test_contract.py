"""Contract file vs gateway ROUTES (parsed from source text, not imported)."""
import ast
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CONTRACT = ROOT / "contract" / "openapi.v1.json"
GATEWAY = ROOT / "services" / "gateway" / "main.py"
METHODS = {"get", "post", "put", "patch", "delete", "head"}


def _gateway_routes():
    tree = ast.parse(GATEWAY.read_text(encoding="utf-8"))
    uuid_src = None
    routes_node = None
    for node in tree.body:
        if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name):
            if node.targets[0].id == "UUID":
                uuid_src = ast.literal_eval(node.value)
            elif node.targets[0].id == "VEHICLE_ID":   # B2: integer path ids
                assert ast.literal_eval(node.value) == "[0-9]{1,9}"
            elif node.targets[0].id == "BRANCH_ID":   # B4: branch code path ids
                assert ast.literal_eval(node.value) == "QC|MKT|NAIA"
            elif node.targets[0].id == "ROUTES":
                routes_node = node.value
    assert uuid_src and routes_node is not None
    out = set()
    for tup in routes_node.elts:
        method = ast.literal_eval(tup.elts[0])
        call = tup.elts[1]  # re.compile(<str or f-string>)
        arg = call.args[0]
        if isinstance(arg, ast.JoinedStr):
            text = "".join(p.value if isinstance(p, ast.Constant) else "{" + p.value.id + "}"
                           for p in arg.values)
        else:
            text = ast.literal_eval(arg)
        text = text.removeprefix("^").removesuffix("$")
        text = re.sub(r"\(\?P<(\w+)>\{(?:UUID|VEHICLE_ID|BRANCH_ID)\}\)", r"{\1}", text)
        text = text.replace("(?P<queue>[a-z.]{1,40})", "{queue}").replace("\\.", ".")   # B5: DLQ names, export.csv
        assert "(" not in text, f"unconverted regex: {text}"
        out.add((method, text))
    return out


def _contract():
    return json.loads(CONTRACT.read_text(encoding="utf-8"))


def _ops(doc):
    return [(m.upper(), p, o) for p, item in doc["paths"].items() for m, o in item.items() if m in METHODS]


def test_valid_json_and_version():
    doc = _contract()
    assert doc["openapi"] == "3.1.0"
    assert doc["info"]["version"] == "1.1.0-3d"   # 3D sample cars: showcase route + look fields (B7: per-branch rates; B6: B6-5, B6-6, B6-9)
    assert doc["servers"] == [{"url": "/"}]
    assert {"bearerAuth", "refreshCookie", "csrfHeader"} <= set(doc["components"]["securitySchemes"])


def test_routes_match_gateway():
    contract = {(m, p) for m, p, _ in _ops(_contract())}
    assert contract == _gateway_routes()


def test_every_operation_complete():
    for m, p, o in _ops(_contract()):
        assert o.get("operationId"), (m, p)
        assert o.get("x-roles"), (m, p)
        assert any(c.startswith("2") for c in o["responses"]), (m, p)


def test_operation_ids_unique():
    ids = [o["operationId"] for _, _, o in _ops(_contract())]
    assert len(ids) == len(set(ids))


def test_protected_operations_declare_401():
    for m, p, o in _ops(_contract()):
        if o["x-roles"] != ["public"]:
            assert "401" in o["responses"], (m, p)


def test_refs_resolve():
    doc = _contract()
    text = json.dumps(doc)
    for name in set(re.findall(r"#/components/schemas/(\w+)", text)):
        assert name in doc["components"]["schemas"], name
