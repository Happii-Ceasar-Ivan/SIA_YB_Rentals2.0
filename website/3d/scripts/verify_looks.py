# Reference only: needs Blender and hard-codes D:\dev\notes paths. Do not run from the repo.
"""Reads every <look>.glb (JSON chunk), compares nodes/materials with fleet-manifest.json, runs measure_van_glb.py
for triangles/size. Usage: python -I verify_looks.py   (needs numpy for the measure step)"""
import json, os, re, struct, subprocess, sys
H = os.path.dirname(os.path.abspath(__file__))
man = json.load(open(os.path.join(H, "fleet-manifest.json")))
WEAR = {"scratch": "wear_scratch_left", "rust": "wear_rust_wheelarch", "faded": "wear_faded_roof", "dent": "wear_dent_scuff"}
BASE = {"Body", "Glass", "Lights", "Plate", "Trim", "Wheels"}
bad = 0
print("%-24s %7s %8s %-22s %s" % ("look", "tris", "bytes", "size x/y/z m", "check"))
for code, l in sorted(man["looks"].items()):
    p = os.path.join(H, code + ".glb")
    b = open(p, "rb").read()
    clen = struct.unpack("<I", b[12:16])[0]
    js = json.loads(b[20:20 + clen])
    nodes = {n["name"] for n in js["nodes"]}
    want = BASE | {WEAR[k] for k, v in l["wear"].items() if v}
    mats = [m["name"] for m in js["materials"]]
    prob = []
    if nodes != want:
        prob.append("nodes differ: extra %s missing %s" % (sorted(nodes - want), sorted(want - nodes)))
    if "V2_Paint" not in mats:
        prob.append("no V2_Paint")
    if any(re.search(r"\.\d+$", n) for n in nodes):
        prob.append("suffix")
    out = subprocess.run([sys.executable, "-I", os.path.join(H, "measure_van_glb.py"), p], capture_output=True, text=True).stdout
    tris = 0
    for line in out.splitlines():
        m = re.match(r"^(\S+)\s+tris\s+(\d+)", line)
        if m:
            tris += int(m.group(2))
        if line.startswith("bbox"):
            size = re.search(r"size \[(.*?)\]", line).group(1).split()
    if tris > 20000 or len(b) > 500 * 1024:
        prob.append("OVER BUDGET")
    bad += bool(prob)
    print("%-24s %7d %8d %-22s %s" % (code, tris, len(b), "/".join(size), "OK" if not prob else "; ".join(prob)))
print("problems:", bad)
