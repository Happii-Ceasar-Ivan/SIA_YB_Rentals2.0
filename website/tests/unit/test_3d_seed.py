"""3D sample cars: the look assignment is deterministic and matches the approved manifest; branch rule; the
migration VALUES equal 3d/seed-values.sql. No docker needed."""
import json
import subprocess
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
D3 = ROOT / "3d"
SCRIPT = D3 / "scripts" / "assign_looks.py"
MANIFEST, SEED_SQL, APPROVED = D3 / "fleet-manifest.json", D3 / "seed-values.sql", D3 / "fleet-manifest.approved.json"
MIG = ROOT / "db" / "migrations" / "booking" / "010_3d_looks.sql"
CLASSES = {"ECONOMY_SEDAN", "FAMILY_SUV", "PREMIUM_VAN"}


def _load(p):
    return json.loads(p.read_text(encoding="utf-8"))


def test_assign_looks_twice_is_byte_identical():
    outs = []
    for _ in range(2):
        r = subprocess.run([sys.executable, "-I", str(SCRIPT)], capture_output=True, text=True)
        assert r.returncode == 0, r.stderr
        outs.append((MANIFEST.read_bytes(), SEED_SQL.read_bytes()))
    assert outs[0] == outs[1]
    assert b"\r" not in outs[0][0] and b"\r" not in outs[0][1]


def test_looks_and_plates_match_approved_manifest():
    new, old = _load(MANIFEST), _load(APPROVED)
    assert new["looks"] == old["looks"]
    assert set(new["cars"]) == set(old["cars"]) and len(new["cars"]) == 90
    for plate, car in old["cars"].items():
        assert new["cars"][plate]["look_code"] == car["look_code"], plate
        assert new["cars"][plate]["vehicle_class"] == car["vehicle_class"], plate


def _branch(g):
    return "QC" if g <= 20 or 61 <= g <= 70 else "MKT" if g <= 40 or 71 <= g <= 80 else "NAIA"


def test_branch_rule_and_odometer():
    cars = _load(MANIFEST)["cars"]
    for g in range(1, 91):
        c = cars["YB-%04d" % g]
        assert c["branch"] == _branch(g), g
        assert c["odometer_km"] == (g * 517) % 32000, g
    per = Counter(c["branch"] for c in cars.values())
    assert per == {"QC": 30, "MKT": 30, "NAIA": 30}
    for b in per:
        assert {c["vehicle_class"] for c in cars.values() if c["branch"] == b} == CLASSES


def test_migration_values_match_seed_values_sql():
    seed = SEED_SQL.read_text(encoding="utf-8")
    mig = MIG.read_text(encoding="utf-8")
    looks_part, new_part = seed.split("-- new cars")
    looks = [l.strip().rstrip(",;") for l in looks_part.splitlines()[1:] if l.strip()]
    new = [l.strip().rstrip(",;") for l in new_part.splitlines()[1:] if l.strip()]
    assert len(looks) == 90 and len(new) == 30
    mig_lines = [l.strip().rstrip(",;") for l in mig.splitlines()]
    for row in looks + new:
        assert row in mig_lines, "migration 010 is missing seed row: " + row
    # and nothing extra: the migration holds exactly these row lines
    rows_in_mig = [l for l in mig_lines if l.startswith("('YB-") or (l.startswith("(") and l[1:3].isdigit())]
    assert rows_in_mig == looks + new
