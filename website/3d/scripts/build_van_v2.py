# Reference only: needs Blender and hard-codes D:\dev\notes paths. Do not run from the repo.
# YB Rental trial: PREMIUM_VAN (Urvan-like 15-seat high-roof panel van, low-poly), v2 pattern.
# Adapted from build_suv_v2.py (the sedan and SUV files are untouched).
# Run inside Blender (via the Blender MCP):
#   g = {"__name__": "yb", "LOOK": {...}}; exec(compile(open(PATH).read(), PATH, "exec"), g); result = g["RESULT"]
# Van faces -Y (front = -Y, left side = +X). Units: metres. Re-running rebuilds only YB_VAN_V2 (+ own tagged materials).
import bpy, bmesh, math, os, re, json, struct
from mathutils import Vector, Matrix

OUT = r"D:\dev\notes\yb-rental\3d-trial\looks"
os.makedirs(OUT, exist_ok=True)
COLL = "YB_VAN_V2"
sc = bpy.context.scene
LOOK = {**{"name": "van-silver-some_wear_v2", "paint": (0.45, 0.46, 0.48),
           "dent": True, "scratch": True, "rust": True, "faded": True},
        **(globals().get("LOOK") or {})}
_p = LOOK["paint"]
FADED_COL = tuple(c + (0.78 - c) * 0.55 for c in _p)   # chalky, lighter than the paint

try:
    bpy.ops.object.mode_set(mode="OBJECT")
except Exception:
    pass

# ---------- cleanup ----------
# leftovers of the background runs pollute renders (allowed to remove): YB_Stage, YB_Set_*, YB_BGCheck
for _c in list(bpy.data.collections):
    if _c.name in ("YB_Stage", "YB_BGCheck") or _c.name.startswith("YB_Set_"):
        for _o in list(_c.objects):
            bpy.data.objects.remove(_o, do_unlink=True)
        bpy.data.collections.remove(_c)
# own collection only
_c = bpy.data.collections.get(COLL)
if _c:
    for _o in list(_c.objects):
        bpy.data.objects.remove(_o, do_unlink=True)
    bpy.data.collections.remove(_c)
# own tagged materials are rebuilt; the SUV's V2_ materials are kept, only renamed so ours get the clean V2_ names
for _m in [m for m in bpy.data.materials if m.get("yb_van")]:
    bpy.data.materials.remove(_m)
for _m in [m for m in bpy.data.materials if m.name.startswith("V2_")]:
    _m.name = "SUV_" + _m.name
for _n in ("Cube", "Light"):
    _o = bpy.data.objects.get(_n)
    if _o:
        _o.hide_viewport = True
        _o.hide_render = True
coll = bpy.data.collections.new(COLL)
sc.collection.children.link(coll)


# ---------- materials ----------
def mat(name, color, rough=0.5, metal=0.0, emit=None, estr=0.0, coat=0.0):
    m = bpy.data.materials.new("V2_" + name)
    m["yb_van"] = 1
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1.0)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if emit:
        for k in ("Emission Color", "Emission"):
            if k in b.inputs:
                b.inputs[k].default_value = (*emit, 1.0)
                break
        if "Emission Strength" in b.inputs:
            b.inputs["Emission Strength"].default_value = estr
    if coat:
        for k in ("Coat Weight", "Clearcoat"):
            if k in b.inputs:
                b.inputs[k].default_value = coat
                break
        for k in ("Coat Roughness", "Clearcoat Roughness"):
            if k in b.inputs:
                b.inputs[k].default_value = 0.05
                break
    return m


M = {
    "paint": mat("Paint", LOOK["paint"], 0.28, 0.45, coat=0.8),
    "dark": mat("ArchDark", (0.010, 0.010, 0.012), 0.9),
    "glass": mat("Glass", (0.015, 0.025, 0.040), 0.14),
    "trim": mat("Trim", (0.020, 0.020, 0.022), 0.5),
    "tyre": mat("Tyre", (0.012, 0.012, 0.012), 0.85),
    "rim": mat("Rim", (0.62, 0.63, 0.66), 0.22, 1.0),
    "head": mat("Headlight", (0.75, 0.75, 0.70), 0.1, emit=(1.0, 0.9, 0.7), estr=0.15),
    "tail": mat("Taillight", (0.5, 0.015, 0.015), 0.2, emit=(1.0, 0.05, 0.03), estr=0.8),
    "plate": mat("Plate", (0.5, 0.5, 0.47), 0.55),
    "scratch": mat("wear_scratch", (0.20, 0.19, 0.18), 0.6),
    "rust": mat("wear_rust", (0.20, 0.075, 0.025), 0.95),
    "faded": mat("wear_faded", FADED_COL, 0.75),
    "scuff": mat("wear_scuff", (0.05, 0.035, 0.035), 0.9),
}
# glass: less mirror-like (specular 0.2), so the upright rear window does not turn pale from the bright studio floor
_gb = M["glass"].node_tree.nodes["Principled BSDF"]
for _k in ("Specular IOR Level", "Specular"):
    if _k in _gb.inputs:
        _gb.inputs[_k].default_value = 0.2
        break


# ---------- helpers ----------
def mk_obj(name, bm, mats):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(m)
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    return ob


def set_mat(verts, idx):
    for f in {f for v in verts for f in v.link_faces}:
        f.material_index = idx


def cyl(bm, radius, depth, segs, matrix):
    try:
        r = bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segs,
                                  radius1=radius, radius2=radius, depth=depth, matrix=matrix)
    except TypeError:
        r = bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segs,
                                  diameter1=radius, diameter2=radius, depth=depth, matrix=matrix)
    return r["verts"]


def box(bm, center, size, rot=None, mat_idx=0):
    Mx = Matrix.Translation(center)
    if rot is not None:
        Mx = Mx @ rot.to_4x4()
    Mx = Mx @ Matrix.Diagonal((size[0], size[1], size[2], 1.0))
    r = bmesh.ops.create_cube(bm, size=1.0, matrix=Mx)
    set_mat(r["verts"], mat_idx)
    return r["verts"]


def ell(bm, center, size, rot=None, mat_idx=0):
    Mx = Matrix.Translation(center)
    if rot is not None:
        Mx = Mx @ rot.to_4x4()
    Mx = Mx @ Matrix.Diagonal((size[0], size[1], size[2], 1.0))
    try:
        r = bmesh.ops.create_uvsphere(bm, u_segments=12, v_segments=6, radius=0.5, matrix=Mx)
    except TypeError:
        r = bmesh.ops.create_uvsphere(bm, u_segments=12, v_segments=6, diameter=0.5, matrix=Mx)
    set_mat(r["verts"], mat_idx)
    return r["verts"]


def loft(rings):
    bm = bmesh.new()
    vr = [[bm.verts.new(p) for p in ring] for ring in rings]
    n = len(vr[0])
    for a, b in zip(vr, vr[1:]):
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((a[i], a[j], b[j], b[i]))
    bm.faces.new(vr[0])
    bm.faces.new(list(reversed(vr[-1])))
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    return bm


def apply_all(ob):
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(dg)
    me_new = bpy.data.meshes.new_from_object(ev, preserve_all_data_layers=False, depsgraph=dg)
    mats = list(ob.data.materials)
    old = ob.data
    ob.modifiers.clear()
    ob.data = me_new
    me_new.materials.clear()
    for m in mats:
        me_new.materials.append(m)
    bpy.data.meshes.remove(old)


def smooth(ob, deg):
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    try:
        bpy.ops.object.shade_smooth_by_angle(angle=math.radians(deg))
    except Exception:
        bpy.ops.object.shade_smooth()
        try:
            ob.data.use_auto_smooth = True
            ob.data.auto_smooth_angle = math.radians(deg)
        except Exception:
            pass


def rc(ob, origin, direction, dist=12.0):
    ok, loc, nor, _ = ob.ray_cast(Vector(origin), Vector(direction).normalized(), distance=dist)
    return (loc, nor.normalized()) if ok else (None, None)


# ---------- body (ONE loft + subsurf, dent, wheel arches) ----------
DECK = 1.05     # hood height at the windshield base; the cabin grows out of the deck above this
BELT = 1.18     # window sill line (belt)
ROOF = 2.20     # very tall flat roof
# roof height along the car: steep windshield (68 deg) from y -1.98 to -1.53, flat roof, upright barn-door rear
KNOTS = [(-1.98, DECK), (-1.53, ROOF), (2.45, ROOF), (2.58, DECK)]


def zr(y):
    k = KNOTS
    if y <= k[0][0]:
        return k[0][1]
    for (y0, z0), (y1, z1) in zip(k, k[1:]):
        if y <= y1:
            return z0 + (z1 - z0) * (y - y0) / (y1 - y0)
    return k[-1][1]


def xs(z):  # greenhouse side plane: half-width at height z (almost vertical: little tumblehome)
    return 0.925 - 0.04 * (z - BELT)


YF, YR = -2.615, 2.615   # end stations (plates and lights add about 0.035 each end)
ST = [  # y, half-width, bottom z, shoulder z, top-edge z, top-centre z
    (YF, 0.78, 0.40, 0.70, 0.88, 0.90),
    (-2.54, 0.88, 0.32, 0.76, 0.94, 0.96),
    (-2.40, 0.925, 0.30, 0.82, 0.99, 1.00),
    (-2.20, 0.94, 0.29, 0.87, 1.02, 1.03),
    (-1.98, 0.94, 0.29, 0.89, 1.03, 1.05),
    (-1.50, 0.94, 0.29, 0.90, 1.04, 1.06),
    (2.40, 0.94, 0.29, 0.90, 1.04, 1.06),
    (2.52, 0.93, 0.30, 0.89, 1.04, 1.06),
    (2.58, 0.90, 0.32, 0.86, 1.02, 1.04),
    (YR, 0.80, 0.40, 0.80, 0.98, 1.00),
]


def base(y):
    for a, b in zip(ST, ST[1:]):
        if y <= b[0] + 1e-9:
            t = (y - a[0]) / (b[0] - a[0])
            return [a[i] + (b[i] - a[i]) * t for i in range(1, 6)]
    return list(ST[-1][1:])


def clamp01(v):
    return max(0.0, min(1.0, v))


def lerp2(a, b, t):
    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)


def ring_at(y):
    # ONE cross-section for the whole van: nose/tail stations have no greenhouse,
    # cabin stations grow it out of the deck, so upper and lower body are one surface.
    w, z0, zs, zte, zt = base(y)
    z = zr(y)
    cab = clamp01((z - DECK) / 0.08)
    c2 = clamp01((z - DECK) / 0.10)
    p6 = lerp2((0.93 * w, zte), (xs(BELT), BELT), cab)            # belt line
    p7 = lerp2((0.70 * w, zt - 0.006), (xs(z), z), c2)            # roof edge / A-pillar line
    top = zt + max(0.0, z - zt) * c2
    d = Vector((p7[0] - p6[0], p7[1] - p6[1]))
    L = max(d.length, 1e-6)
    d.normalize()
    q1 = (p6[0] + d.x * min(0.05, 0.25 * L), p6[1] + d.y * min(0.05, 0.25 * L))
    q2 = (p7[0] - d.x * min(0.06, 0.25 * L), p7[1] - d.y * min(0.06, 0.25 * L))
    right = [(0.80 * w, z0), (0.955 * w, z0 + 0.03), (w, z0 + 0.13), (w, (z0 + 0.13 + zs - 0.10) / 2), (w, zs - 0.10),
             (0.985 * w, zs), p6, q1, q2, p7]
    return ([(0, y, z0)] + [(x, y, zz) for x, zz in right] + [(0, y, top)] +
            [(-x, y, zz) for x, zz in reversed(right)])


YS = [YF, -2.54, -2.40, -2.20, -1.98, -1.76, -1.53, -0.70, 0.20, 1.10, 1.90, 2.45, 2.52, 2.58, YR]
lower = mk_obj("LowerBody", loft([ring_at(y) for y in YS]), [M["paint"], M["dark"]])
sub = lower.modifiers.new("Sub", "SUBSURF")
sub.levels = 2
sub.render_levels = 2
apply_all(lower)

# dent at the front-left corner (baked into the body mesh)
bm = bmesh.new()
bm.from_mesh(lower.data)
bm.normal_update()
DENT_C = Vector((0.70, -2.50, 0.62))
DENT_R = 0.24
for v in (bm.verts if LOOK["dent"] else []):
    d = (v.co - DENT_C).length
    if d < DENT_R:
        t = 0.5 * (1 + math.cos(math.pi * d / DENT_R))
        wob = 1 + 0.35 * math.sin(38 * v.co.x + 23 * v.co.z + 11 * v.co.y)
        v.co -= v.normal * (0.055 * t * wob)
bm.to_mesh(lower.data)
bm.free()

# wheel arches (boolean with 4 cylinders along X)
AXLES = (-1.70, 1.45)       # wheelbase 3.15
WZ = 0.35                   # tyre radius 0.35, tyre bottom on the ground
WX = 0.80
ARCH_R = 0.43
bmc = bmesh.new()
rotY = Matrix.Rotation(math.pi / 2, 4, "Y")
for sx in (1, -1):
    for ay in AXLES:
        cyl(bmc, ARCH_R, 0.70, 36, Matrix.Translation((sx * 0.82, ay, WZ)) @ rotY)   # x from 0.47 to 1.17
cutter = mk_obj("ArchCutter", bmc, [M["dark"]])
bo = lower.modifiers.new("Arch", "BOOLEAN")
bo.operation = "DIFFERENCE"
bo.solver = "EXACT"
bo.object = cutter
apply_all(lower)
bpy.data.objects.remove(cutter, do_unlink=True)
for p in lower.data.polygons:  # dark wheel-well faces: only faces lying ON the cut cylinder (inner end face is at x 0.47)
    vs = [lower.data.vertices[i].co for i in p.vertices]
    for ay in AXLES:
        if all(abs(v.x) > 0.435 and math.hypot(v.y - ay, v.z - WZ) <= ARCH_R + 0.004 for v in vs):
            p.material_index = 1
body = lower     # mirrors are joined at the end, so seam / glass / rail rays never hit them
bpy.context.view_layer.update()


# ---------- wheels (tyre radius 0.35, 8 spokes, recessed face, plainer than the SUV's) ----------
def lathe(bm, pts, mat_idx, steps=16):
    before = set(bm.faces)
    vs = [bm.verts.new((a, r, 0.0)) for a, r in pts]
    es = [bm.edges.new((vs[i], vs[i + 1])) for i in range(len(vs) - 1)]
    bmesh.ops.spin(bm, geom=vs + es, cent=(0, 0, 0), axis=(1, 0, 0), dvec=(0, 0, 0),
                   angle=math.tau, steps=steps, use_duplicate=False)
    bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=1e-5)
    for f in bm.faces:
        if f not in before:
            f.material_index = mat_idx


LATHE_STEPS = globals().get("LATHE_STEPS") or 16
bw = bmesh.new()
lathe(bw, [(0.115, 0.245), (0.120, 0.318), (0.085, 0.343), (0.0, 0.350),
           (-0.085, 0.343), (-0.120, 0.318), (-0.115, 0.245)], 0, LATHE_STEPS)          # tyre
for s in (1, -1):
    lathe(bw, [(s * 0.092, 0.0), (s * 0.092, 0.19)], 2, LATHE_STEPS)                    # dark recess
    lathe(bw, [(s * 0.092, 0.19), (s * 0.122, 0.212), (s * 0.122, 0.248), (s * 0.107, 0.248)], 1, LATHE_STEPS)  # rim lip
set_mat(cyl(bw, 0.055, 0.244, 12, rotY), 1)                                              # hub cap
for k in range(4):                                                                       # 8 spokes
    ang = math.radians(45 * k + 10)
    set_mat(bmesh.ops.create_cube(bw, size=1.0, matrix=Matrix.Rotation(ang, 4, "X") @
                                  Matrix.Diagonal((0.236, 0.42, 0.034, 1.0)))["verts"], 1)
bmesh.ops.recalc_face_normals(bw, faces=list(bw.faces))
wheel_me = bpy.data.meshes.new("wheel_tmp")
bw.to_mesh(wheel_me)
bw.free()
bwa = bmesh.new()
for sx in (1, -1):
    for ay in AXLES:
        before = set(bwa.verts)
        bwa.from_mesh(wheel_me)
        new = [v for v in bwa.verts if v not in before]
        bmesh.ops.translate(bwa, verts=new, vec=(sx * WX, ay, WZ))
bpy.data.meshes.remove(wheel_me)
wheels = mk_obj("Wheels", bwa, [M["tyre"], M["rim"], M["trim"]])

# ---------- glass (projected onto the body with ray casts) ----------
bg = bmesh.new()


def hit_pt(origin, direction, off=0.004):
    loc, nor = rc(body, origin, direction)
    return None if loc is None else loc + nor * off


def grid_glass(rows):
    for r0, r1 in zip(rows, rows[1:]):
        for j in range(len(r0) - 1):
            q = [r0[j], r0[j + 1], r1[j + 1], r1[j]]
            if all(p is not None for p in q):
                bg.faces.new([bg.verts.new(p) for p in q])


def front_glass(z0, z1, nz=7, ncol=9, off=0.014):
    # windshield (68 deg): horizontal rays from the front, 9 columns so flat quads do not sink under the surface
    rows = []
    for i in range(nz + 1):
        z = z0 + (z1 - z0) * i / nz
        hw = xs(z) - 0.13
        rows.append([hit_pt((hw * (-1 + 2 * j / (ncol - 1)), -6.0, z), (0, 1, 0), off) for j in range(ncol)])
    grid_glass(rows)


def back_glass(z0, z1, hw, nz=6, ncol=9, off=0.020):
    # rear window (upright barn door): horizontal rays from behind
    rows = []
    for i in range(nz + 1):
        z = z0 + (z1 - z0) * i / nz
        rows.append([hit_pt((hw * (-1 + 2 * j / (ncol - 1)), 6.0, z), (0, -1, 0), off) for j in range(ncol)])
    grid_glass(rows)


def side_pt(sx, y, z):
    p = hit_pt((sx * 3, y, z), (-sx, 0, 0), 0.008)
    xp = sx * (xs(z) + 0.010)
    if p is None or abs(p.x - xp) > 0.025:
        return Vector((xp, y, z))
    return p


GB = 1.28    # side glass bottom
GCAP = 1.96  # side glass top (never above this; the A-pillar side follows zr - 0.11)


def side_glass(sx, y0, y1, zb=GB, step=0.06):  # rays sideways onto the greenhouse side
    rows = []
    y = y0
    while y <= y1 + 1e-9:
        zt = min(zr(y) - 0.11, GCAP)
        if zt >= zb + 0.035:
            rows.append([side_pt(sx, y, zb + (zt - zb) * j / 2) for j in range(3)])
        y += step
    grid_glass(rows)


front_glass(1.25, 2.04)
back_glass(1.52, 2.02, 0.60)
WIN_FRONT = (-1.68, -0.82)
WIN_PASS = [(-0.62, -0.04), (0.06, 0.64), (0.74, 1.32), (1.42, 2.00)]   # 4 small windows behind the seam
for sx in (1, -1):
    side_glass(sx, *WIN_FRONT)
    for a, b in WIN_PASS:
        side_glass(sx, a, b)
glass = mk_obj("Glass", bg, [M["glass"]])
# glass normals must point away from the car: outward = normal . (centre - point inside the car) > 0
_ref = Vector((0.0, 0.4, 1.5))
_bm = bmesh.new()
_bm.from_mesh(glass.data)
_bm.faces.ensure_lookup_table()
GLASS_FLIPPED = 0
for _f in _bm.faces:
    if _f.normal.dot(_f.calc_center_median() - _ref) < 0:
        _f.normal_flip()
        GLASS_FLIPPED += 1
_bm.to_mesh(glass.data)
_bm.free()

# ---------- lights, plates, trim ----------
bl = bmesh.new()   # slot0 headlight, slot1 taillight
bp = bmesh.new()   # plates
bt = bmesh.new()   # black trim
LOG = []


def place(bm, ob, origin, direction, size, mat_idx=0, sink=0.02, ellip=False):
    loc, nor = rc(ob, origin, direction)
    if loc is None:
        LOG.append("miss %s" % (origin,))
        return
    rot = nor.to_track_quat("Y", "Z").to_matrix()
    center = loc + nor * (size[1] / 2 - sink)
    (ell if ellip else box)(bm, center, size, rot, mat_idx)


def door_seam(bm, sx, y, z0=0.34, z1=2.02, w=0.008, step=0.07):
    # thin dark ribbon that follows the body from the sill up the pillar between two windows
    ztop = min(zr(y) - 0.03, z1)
    n = max(2, int((ztop - z0) / step))
    rows = []
    for i in range(n + 1):
        z = z0 + (ztop - z0) * i / n
        rows.append([hit_pt((sx * 3, y - w / 2, z), (-sx, 0, 0), 0.0015),
                     hit_pt((sx * 3, y + w / 2, z), (-sx, 0, 0), 0.0015)])
    for a, b in zip(rows, rows[1:]):
        q = [a[0], a[1], b[1], b[0]]
        if all(p is not None for p in q):
            bm.faces.new([bm.verts.new(p) for p in q])


def h_rail(bm, sx, z, y0, y1, w=0.016, step=0.15):
    # horizontal ribbon along the side (sliding-door rail), follows the body
    n = max(2, int((y1 - y0) / step))
    rows = []
    for i in range(n + 1):
        y = y0 + (y1 - y0) * i / n
        rows.append([hit_pt((sx * 3, y, z - w / 2), (-sx, 0, 0), 0.0015),
                     hit_pt((sx * 3, y, z + w / 2), (-sx, 0, 0), 0.0015)])
    for a, b in zip(rows, rows[1:]):
        q = [a[0], b[0], b[1], a[1]]
        if all(p is not None for p in q):
            bm.faces.new([bm.verts.new(p) for p in q])


def rear_seam(bm, z0=0.46, z1=2.04, w=0.008, step=0.07):
    # vertical centre line between the two rear doors (rays from behind)
    n = max(2, int((z1 - z0) / step))
    rows = []
    for i in range(n + 1):
        z = z0 + (z1 - z0) * i / n
        rows.append([hit_pt((-w / 2, 6.0, z), (0, -1, 0), 0.0015), hit_pt((w / 2, 6.0, z), (0, -1, 0), 0.0015)])
    for a, b in zip(rows, rows[1:]):
        q = [a[1], a[0], b[0], b[1]]
        if all(p is not None for p in q):
            bm.faces.new([bm.verts.new(p) for p in q])


for sx in (1, -1):
    place(bt, body, (sx * 0.62, -4, 0.72), (0, 1, 0), (0.44, 0.06, 0.15), 0, 0.02, True)    # headlight bezel
    place(bl, body, (sx * 0.62, -4, 0.72), (0, 1, 0), (0.38, 0.09, 0.11), 0, 0.035, True)   # headlight lens
    place(bt, body, (sx * 0.74, 4, 0.84), (0, -1, 0), (0.23, 0.05, 0.46), 0, 0.02, True)    # tail light bezel
    place(bl, body, (sx * 0.74, 4, 0.84), (0, -1, 0), (0.18, 0.07, 0.40), 1, 0.03, True)    # tail light lens
place(bt, body, (0, -4, 0.58), (0, 1, 0), (0.56, 0.014, 0.17), 0, 0.008)
place(bp, body, (0, -4, 0.58), (0, 1, 0), (0.50, 0.012, 0.13), 0, 0.003)         # front plate
place(bt, body, (0, 4, 0.64), (0, -1, 0), (0.56, 0.014, 0.17), 0, 0.008)
place(bp, body, (0, 4, 0.64), (0, -1, 0), (0.50, 0.012, 0.13), 0, 0.003)         # rear plate
place(bt, body, (0, -4, 0.74), (0, 1, 0), (0.62, 0.04, 0.08))                    # grille
place(bt, body, (0, -4, 0.47), (0, 1, 0), (0.80, 0.04, 0.045))                   # lower intake
place(bt, body, (0, 4, 0.46), (0, -1, 0), (1.00, 0.03, 0.05))                    # rear bumper strip
rear_seam(bt)
for sx in (1, -1):
    loc, _ = rc(body, (sx * 3, 0.0, 0.44), (-sx, 0, 0))
    if loc:
        box(bt, (loc.x + sx * 0.004, -0.12, 0.44), (0.016, 2.2, 0.045))          # side sill (between the arches)
    door_seam(bt, sx, -1.78, z0=0.80)                                              # front door, front edge (above the arch)
    door_seam(bt, sx, -0.72)                                                       # front door / sliding door
    door_seam(bt, sx, 0.69)                                                        # sliding door, rear edge
    h_rail(bt, sx, 1.13, -0.72, 2.30)                                              # sliding-door upper rail
    h_rail(bt, sx, 0.58, -0.72, 0.69, step=0.2)                                    # sliding-door lower rail
    for y in (-0.88, 0.58):                                                        # door handles
        place(bt, body, (sx * 3, y, 1.00), (-sx, 0, 0), (0.15, 0.022, 0.028), 0, 0.006)
_loc, _ = rc(body, (0, 1.55, 5.0), (0, 0, -1))
VENT_Z = _loc.z if _loc else ROOF
box(bt, (0, 1.55, VENT_Z + 0.015), (0.55, 0.80, 0.07))                            # low roof vent (top = roof + 0.05)
lights = mk_obj("Lights", bl, [M["head"], M["tail"]])
plate = mk_obj("Plate", bp, [M["plate"]])
trim = mk_obj("Trim", bt, [M["trim"]])


# ---------- wear decals (separate objects, can be toggled) ----------
def decal(bm, pts, ray_dir, off, back=4.0):
    d = Vector(ray_dir).normalized()
    vs, ns = [], Vector()
    for p in pts:
        loc, nor = rc(body, Vector(p) - d * back, d, back * 2)
        if loc is None:
            continue
        vs.append(bm.verts.new(loc + nor * off))
        ns += nor
    if len(vs) >= 3:
        try:
            f = bm.faces.new(vs)
            f.normal_update()
            if f.normal.dot(ns) < 0:
                f.normal_flip()
        except ValueError:
            pass


# scratches on the left front door (+X side)
bs = bmesh.new()
for (ya, za, yb, zb_, w) in ((-1.55, 0.80, -1.10, 0.70, 0.005), (-1.53, 0.73, -1.04, 0.63, 0.004),
                             (-1.50, 0.88, -1.16, 0.83, 0.003)):
    decal(bs, [(1.2, ya, za), (1.2, yb, zb_), (1.2, yb, zb_ + w), (1.2, ya, za + w)], (-1, 0, 0), 0.003)
wear_scratch = mk_obj("wear_scratch_left", bs, [M["scratch"]])

# rust around the rear-left wheel arch
br = bmesh.new()
outer, inner = [], []
for i in range(15):
    th = math.radians(12 + i * (156 / 14))
    ro = ARCH_R + 0.06 + 0.03 * math.sin(7 * th) + 0.015 * math.sin(13 * th + 1)
    outer.append((1.2, AXLES[1] + ro * math.cos(th), WZ + ro * math.sin(th)))
    inner.append((1.2, AXLES[1] + (ARCH_R + 0.003) * math.cos(th), WZ + (ARCH_R + 0.003) * math.sin(th)))
decal(br, outer + inner[::-1], (-1, 0, 0), 0.003)
wear_rust = mk_obj("wear_rust_wheelarch", br, [M["rust"]])

# faded patch on the roof (behind the windshield, in front of the vent)
bf = bmesh.new()
pts = []
for i in range(10):
    a = i * math.tau / 10
    pts.append((0.52 * math.cos(a) * (1 + 0.08 * math.sin(3 * a)), 0.20 + 0.70 * math.sin(a), 3.5))
decal(bf, pts, (0, 0, -1), 0.003, back=2.0)
wear_faded = mk_obj("wear_faded_roof", bf, [M["faded"]])

# scuff on the dent
bd = bmesh.new()
dd = Vector((-0.6, 0.8, 0)).normalized()
uu = dd.cross(Vector((0, 0, 1))).normalized()
pts = []
for i in range(10):
    a = i * math.tau / 10
    ra = 0.14 * (1 + 0.2 * math.sin(3 * a + 0.5))
    rb = 0.09 * (1 + 0.2 * math.cos(2 * a))
    pts.append(DENT_C + uu * ra * math.cos(a) + Vector((0, 0, 1)) * rb * math.sin(a))
decal(bd, pts, dd, 0.003, back=1.0)
wear_scuff = mk_obj("wear_dent_scuff", bd, [M["scuff"]])

# ---------- mirrors (joined into the body last) ----------
MY, MZ = -1.85, 1.30
bmj = bmesh.new()
bmj.from_mesh(body.data)
for sx in (1, -1):
    ell(bmj, (sx * 0.89, MY, MZ), (0.10, 0.19, 0.11))                      # mirror housing (outer face at x 0.94)
    ell(bmj, (sx * 0.89, MY + 0.088, MZ), (0.085, 0.02, 0.085), None, 1)   # dark mirror glass
    box(bmj, (sx * 0.87, MY, MZ - 0.015), (0.08, 0.04, 0.02))              # stalk
bmj.to_mesh(body.data)
bmj.free()
body.name = "Body"

# ---------- shading, export, stats ----------
smooth(body, 35)
smooth(wheels, 40)
car_objs = [body, glass, wheels, lights, trim, plate]
for _ob, _key in ((wear_scratch, "scratch"), (wear_rust, "rust"), (wear_faded, "faded"), (wear_scuff, "dent")):
    if LOOK[_key]:
        car_objs.append(_ob)
    else:
        bpy.data.objects.remove(_ob, do_unlink=True)

inward = sum(1 for p_ in glass.data.polygons if p_.normal.dot(p_.center - _ref) < 0)

tris, mn, mx = {}, Vector((9e9,) * 3), Vector((-9e9,) * 3)
for ob in car_objs:
    tris[ob.name] = sum(len(p.vertices) - 2 for p in ob.data.polygons)
    for v in ob.data.vertices:
        for i in range(3):
            mn[i] = min(mn[i], v.co[i])
            mx[i] = max(mx[i], v.co[i])

glb = os.path.join(OUT, LOOK["name"] + ".glb")
bpy.ops.object.select_all(action="DESELECT")
for ob in car_objs:
    ob.select_set(True)
bpy.context.view_layer.objects.active = body
bpy.ops.export_scene.gltf(filepath=glb, export_format="GLB", use_selection=True, export_apply=True)


def patch_glb_names(path):
    # the SUV objects (same names) live in the scene, so ours carry .001 suffixes: strip them in the file
    b = open(path, "rb").read()
    magic, ver, _total = struct.unpack("<4sII", b[:12])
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
    return [n.get("name") for n in js.get("nodes", [])]


NODE_NAMES = patch_glb_names(glb)

RESULT = {
    "tris_total": sum(tris.values()),
    "tris": tris,
    "size_xyz_m": [round(mx[i] - mn[i], 3) for i in range(3)],
    "bbox_min": [round(mn[i], 3) for i in range(3)],
    "bbox_max": [round(mx[i], 3) for i in range(3)],
    "glb": glb,
    "glb_bytes": os.path.getsize(glb),
    "glass_faces": len(glass.data.polygons),
    "glass_inward_faces": inward,
    "glass_flipped": GLASS_FLIPPED,
    "node_names": NODE_NAMES,
    "vent_z": round(VENT_Z, 3),
    "log": LOG,
}
