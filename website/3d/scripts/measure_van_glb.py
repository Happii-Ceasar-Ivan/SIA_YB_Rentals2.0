# Reference only: needs Blender and hard-codes D:\dev\notes paths. Do not run from the repo.
"""Read a .glb (JSON + BIN) and report: nodes, per-node triangles and bbox (Blender axes), total bbox,
wheel radius / wheelbase, glass winding (triangles whose geometric normal points into the van).
glTF is Y-up: blender (x, y, z) = gltf (x, -z, y).  Usage: python -I measure_van_glb.py file.glb"""
import json, struct, sys
import numpy as np

path = sys.argv[1]
b = open(path, "rb").read()
clen, _ = struct.unpack("<II", b[12:20])
js = json.loads(b[20:20 + clen].decode("utf8"))
off = 20 + clen
blen, _ = struct.unpack("<II", b[off:off + 8])
binb = b[off + 8:off + 8 + blen]
CT = {5126: ("f", 4), 5123: ("H", 2), 5125: ("I", 4)}
NC = {"SCALAR": 1, "VEC3": 3, "VEC2": 2}


def acc(i):
    a = js["accessors"][i]
    bv = js["bufferViews"][a["bufferView"]]
    fmt, sz = CT[a["componentType"]]
    n = NC[a["type"]]
    start = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
    stride = bv.get("byteStride", sz * n)
    out = np.empty((a["count"], n), dtype=np.float64)
    for k in range(a["count"]):
        out[k] = struct.unpack_from("<" + fmt * n, binb, start + k * stride)
    return out, a


def to_b(p):  # gltf -> blender
    return np.stack([p[:, 0], -p[:, 2], p[:, 1]], axis=1)


print("nodes:", [(n.get("name"), "T" if ("translation" in n or "rotation" in n or "scale" in n or "matrix" in n) else "no-transform") for n in js["nodes"]])
print("materials:", [m.get("name") for m in js.get("materials", [])])
allmin, allmax = np.full(3, 9e9), np.full(3, -9e9)
REF = np.array([0.0, 0.4, 1.5])
for n in js["nodes"]:
    m = js["meshes"][n["mesh"]]
    tris = 0
    pts_all = []
    inward = total = 0
    for pr in m["primitives"]:
        P, _ = acc(pr["attributes"]["POSITION"])
        I, _ = acc(pr["indices"])
        I = I.astype(int).ravel()
        pb = to_b(P)
        pts_all.append(pb)
        tris += len(I) // 3
        if n["name"] == "Glass":
            t = I.reshape(-1, 3)
            a, bb, c = pb[t[:, 0]], pb[t[:, 1]], pb[t[:, 2]]
            nor = np.cross(bb - a, c - a)          # CCW in glTF = front face; blender coords keep handedness after the axis swap
            ctr = (a + bb + c) / 3
            d = ((nor * (ctr - REF)).sum(axis=1))
            inward += int((d < 0).sum())
            total += len(t)
    pts = np.concatenate(pts_all)
    mn, mx = pts.min(axis=0), pts.max(axis=0)
    allmin, allmax = np.minimum(allmin, mn), np.maximum(allmax, mx)
    extra = ""
    if n["name"] == "Glass":
        extra = "  winding: %d inward of %d triangles" % (inward, total)
    if n["name"] == "Wheels":
        r = (mx[2] - mn[2]) / 2
        ys = sorted(set(round(float(v), 2) for v in [pts[:, 1].min(), pts[:, 1].max()]))
        # axle y from the two end wheels: hub centres = bbox y +- radius
        wb = (mx[1] - r) - (mn[1] + r)
        extra = "  tyre radius %.3f  wheelbase %.3f" % (r, wb)
    print("%-22s tris %5d  min %s max %s%s" % (n["name"], tris, np.round(mn, 3), np.round(mx, 3), extra))
print("TOTAL tris:", sum(0 for _ in []) or "")
print("bbox min", np.round(allmin, 3), "max", np.round(allmax, 3), "size", np.round(allmax - allmin, 3))
print("file bytes", len(b))
