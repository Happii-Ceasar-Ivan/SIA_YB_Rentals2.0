"""3D look fields are display only: they never appear in price or reservation code paths."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FIELDS = ("look_code", "paint_color", "condition")


def _fn(src: str, name: str) -> str:
    m = re.search(rf"^(?:async )?def {name}\(.*?(?=^(?:@app\.|(?:async )?def |class |[A-Za-z_]+ = ))", src, re.S | re.M)
    assert m, name
    return m.group(0)


def _check(text: str, where: str):
    for f in FIELDS:
        assert f not in text, f"{f} must not be used in {where}: 3D looks never affect price or booking"


def test_pricing_rules_do_not_read_look_fields():
    _check((ROOT / "rules" / "pricing.py").read_text(encoding="utf-8"), "rules/pricing.py")


def test_booking_quote_and_reservation_paths_do_not_read_look_fields():
    src = (ROOT / "services" / "booking" / "main.py").read_text(encoding="utf-8")
    for name in ("_quote", "quote", "create_reservation", "extend_reservation", "cancel_reservation"):
        m = re.search(rf"^(?:async )?def {name}\(", src, re.M)
        if m:
            _check(_fn(src, name), f"booking/main.py {name}()")
    for const in ("RESERVATION_SELECT",):
        m = re.search(rf'^{const} = """.*?"""', src, re.S | re.M)
        assert m
        _check(m.group(0), const)


def test_billing_does_not_read_look_fields():
    _check((ROOT / "services" / "billing" / "main.py").read_text(encoding="utf-8"), "billing/main.py")
