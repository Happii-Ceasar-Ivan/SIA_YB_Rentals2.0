# Reference only: needs Blender and hard-codes D:\dev\notes paths. Do not run from the repo.
# Runs INSIDE Blender (Blender MCP). One call per class:
#   g = {"__name__": "yb", "CLASS": "sedan"}   # optional "SKIP_EXISTING": True
#   exec(compile(open(P).read(), P, "exec"), g); result = g["RESULT"]
# Reads fleet-manifest.json, rebuilds every look of the class with the (copied) v2 base script, exports <look_code>.glb.
# Base scripts are the v2 ones with only the OUT line changed (looks\build_<class>_v2.py).
import bpy, os, re, json, struct, time

HERE = r"D:\dev\notes\yb-rental\3d-trial\looks"
CLASS = globals()["CLASS"]
SKIP = bool(globals().get("SKIP_EXISTING"))
man = json.load(open(os.path.join(HERE, "fleet-manifest.json")))
looks = [(c, l) for c, l in sorted(man["looks"].items()) if l["slug"] == CLASS]
base_src = open(os.path.join(HERE, "build_%s_v2.py" % CLASS)).read()
OTHERS = {"YB_Sedan_V2", "YB_SUV_V2", "YB_VAN_V2"} - {{"sedan": "YB_Sedan_V2", "suv": "YB_SUV_V2", "van": "YB_VAN_V2"}[CLASS]}

# 1) other classes' materials: V2_* -> KEEP_<n>_V2_* so the base script's cleanup/rename never touches them
_n = 0
for m in list(bpy.data.materials):
    if m.name.startswith("V2_"):
        m.name = "KEEP_%s_%s" % (CLASS, m.name)
        _n += 1
# 2) other classes' objects (same names Body/Glass/...) get a KEEP_ prefix during the build, restored afterwards
#    (the sedan script deletes every scene object named Body*/Glass*/..., and names would get .001 suffixes)
renamed = []
for cn in list(OTHERS) + [c.name for c in bpy.data.collections if c.name.endswith("_Studio")]:
    c = bpy.data.collections.get(cn)
    if c:
        for o in c.objects:
            renamed.append((o, o.name))
            o.name = "KEEP_" + o.name


def patch_glb_names(path):
    b = open(path, "rb").read()
    magic, ver, _t = struct.unpack("<4sII", b[:12])
    clen, ctype = struct.unpack("<II", b[12:20])
    js = json.loads(b[20:20 + clen].decode("utf8"))
    for key in ("nodes", "meshes"):
        for n in js.get(key, []):
            if "name" in n:
                n["name"] = re.sub(r"\.\d+$", "", n["name"])
    new = json.dumps(js, separators=(",", ":")).encode("utf8")
    new += b" " * ((4 - len(new) % 4) % 4)
    rest = b[20 + clen:]
    open(path, "wb").write(struct.pack("<4sII", magic, ver, 20 + len(new) + len(rest)) +
                           struct.pack("<II", len(new), ctype) + new + rest)
    return [n.get("name") for n in js.get("nodes", [])], [m.get("name") for m in js.get("materials", [])]


# wear colours come from the manifest (wear_colors). The v2 scripts hard-code them, so patch the copied source text:
#  sedan: faded was a fixed RED (bug: red patch on every colour) and scratch a light colour; suv/van: scratch fixed dark grey.
PATCH = {
    "sedan": [('(0.62, 0.58, 0.56), 0.6)', 'LOOK["scratch_rgb"], 0.6)'),
              ('(0.52, 0.11, 0.12), 0.55)', 'LOOK["faded_rgb"], 0.75)')],
    "suv": [('(0.20, 0.19, 0.18), 0.6)', 'LOOK["scratch_rgb"], 0.6)'), ('FADED_COL, 0.75)', 'LOOK["faded_rgb"], 0.75)')],
    "van": [('(0.20, 0.19, 0.18), 0.6)', 'LOOK["scratch_rgb"], 0.6)'), ('FADED_COL, 0.75)', 'LOOK["faded_rgb"], 0.75)')],
}[CLASS]
for old, new in PATCH:
    assert base_src.count(old) == 1, old
    base_src = base_src.replace(old, new)

out, t0 = {}, time.time()
try:
    for code, l in looks:
        path = os.path.join(HERE, code + ".glb")
        if SKIP and os.path.exists(path):
            out[code] = {"skipped": True}
            continue
        w = l["wear"]
        g = {"__name__": "yb", "LOOK": {"name": code, "paint": tuple(l["paint_rgb"]), "dent": w["dent"],
                                        "scratch": w["scratch"], "rust": w["rust"], "faded": w["faded"],
                                        "scratch_rgb": tuple(l["wear_colors"]["scratch_rgb"]),
                                        "faded_rgb": tuple(l["wear_colors"]["faded_rgb"])}}
        exec(compile(base_src, "build_%s_v2.py" % CLASS, "exec"), g)
        r = g["RESULT"]
        nodes, mats = patch_glb_names(path)
        out[code] = {"tris": r["tris_total"], "bytes": os.path.getsize(path), "size_xyz_m": r["size_xyz_m"],
                     "nodes": nodes, "materials": mats, "log": r.get("log")}
        out[code]["sec"] = round(time.time() - t0, 1)
finally:
    for o, n in renamed:
        try:
            o.name = n
        except ReferenceError:
            pass
RESULT = {"class": CLASS, "built": out, "total_sec": round(time.time() - t0, 1), "foreign_mats_renamed": _n}
