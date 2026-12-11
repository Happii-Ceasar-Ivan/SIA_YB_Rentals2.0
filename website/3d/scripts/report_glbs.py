"""Prints a markdown table (size, triangles, node names) for every .glb in frontend/public/models/cars. Stdlib only."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tests" / "unit"))
from glb_info import glb_info  # noqa: E402


def main():
    print("| file | bytes | triangles | nodes |")
    print("|---|---|---|---|")
    for p in sorted((ROOT / "frontend" / "public" / "models" / "cars").glob("*.glb")):
        i = glb_info(p)
        print(f"| {p.name} | {i['bytes']} | {i['triangles']} | {', '.join(i['nodes'])} |")


if __name__ == "__main__":
    main()
