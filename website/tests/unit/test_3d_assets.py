"""3D sample cars: the .glb files are present, small, complete and plain (no LFS)."""
import json
from pathlib import Path

from glb_info import glb_info

ROOT = Path(__file__).resolve().parents[2]
MODELS = ROOT / "frontend" / "public" / "models" / "cars"
REQUIRED = {"Body", "Glass", "Lights", "Plate", "Trim", "Wheels"}


def _codes():
    return set(json.loads((ROOT / "3d" / "fleet-manifest.json").read_text(encoding="utf-8"))["looks"])


def test_every_look_has_a_small_complete_glb_and_no_extras():
    codes = _codes()
    assert len(codes) == 21
    assert {p.stem for p in MODELS.glob("*.glb")} == codes
    assert not [p for p in MODELS.iterdir() if p.suffix != ".glb"]
    for code in codes:
        info = glb_info(MODELS / f"{code}.glb")
        assert info["bytes"] <= 512000, (code, info["bytes"])
        assert info["triangles"] <= 20000, (code, info["triangles"])
        assert REQUIRED <= set(info["nodes"]), (code, info["nodes"])


def test_no_lfs_rule():
    for ga in ROOT.parent.rglob(".gitattributes"):
        if any(part in ("node_modules", ".venv", ".git") for part in ga.parts):
            continue
        assert "lfs" not in ga.read_text(encoding="utf-8", errors="ignore").lower(), f"LFS rule in {ga}"
