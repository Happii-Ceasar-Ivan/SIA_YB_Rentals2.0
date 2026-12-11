# Reference only: needs Blender and hard-codes D:\dev\notes paths. Do not run from the repo.
# YB Rental trial: FAMILY_SUV (Innova-like 7-seat MPV, low-poly), v2 pattern.
# Adapted from build_sedan_v2.py (the sedan files are untouched).
# Run inside Blender (via the Blender MCP):
#   g = {"__name__": "yb", "LOOK": {...}}; exec(compile(open(PATH).read(), PATH, "exec"), g); result = g["RESULT"]
# Car faces -Y (front = -Y, left side = +X). Units: metres. Re-running rebuilds only YB_SUV_V2.
import bpy, bmesh, math, os, re
from mathutils import Vector, Matrix

OUT = r"D:\dev\notes\yb-rental\3d-trial\looks"
os.makedirs(OUT, exist_ok=True)
COLL = "YB_SUV_V2"
sc = bpy.context.scene
LOOK = {**{"name": "suv-silver-some_wear_v2", "paint": (0.45, 0.46, 0.48),
           "dent": True, "scratch": True, "rust": True, "faded": True},
        **(globals().get("LOOK") or {})}
_p = LOOK["paint"]
FADED_COL = tuple(c + (0.78 - c) * 0.55 for c in _p)   # chalky, lighter than the paint

try:
    bpy.ops.object.mode_set(mode="OBJECT")
except Exception:
    pass

# ---------- cleanup (own collection only) ----------
_c = bpy.data.collections.get(COLL)
if _c:
    for _o in list(_c.objects):
        bpy.data.objects.remove(_o, do_unlink=True)
    bpy.data.collections.remove(_c)
for _m in [m for m in bpy.data.materials if m.name.startswith("V2_")]:
    bpy.data.materials.remove(_m)
for _n in ("Cube", "Light"):
    _o = bpy.data.objects.get(_n)
    if _o:
        _o.hide_viewport = True
        _o.hide_render = True
for _o in list(bpy.data.objects):  # orphan leftovers (in no collection) would force ".001" names
    if not _o.users_collection and re.match(
            r"^(LowerBody|Body|Glass|Wheels|Lights|Trim|Plate|ArchCutter|wear_\w+?)(\.\d+)?$", _o.name):
        bpy.data.objects.remove(_o, do_unlink=True)
coll = bpy.data.collections.new(COLL)
sc.collection.children.link(coll)


# ---------- materials ----------
def mat(name, color, rough=0.5, metal=0.0, emit=None, estr=0.0, coat=0.0):
    m = bpy.data.materials.new("V2_" + name)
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
    "glass": mat("Glass", (0.015, 0.025, 0.040), 0.04),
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

# glass: less mirror-like, so the upright rear window does not turn pale from the bright studio floor
_gb = M["glass"].node_tree.nodes["Principled BSDF"]
_gb.inputs["Roughness"].default_value = 0.14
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
DECK = 1.02     # hood height at the windshield base; the cabin grows out of the deck above this
BELT = 1.06     # window sill line (belt) of the cabin
ROOF = 1.76     # flat roof height
KNOTS = [(-1.15, DECK), (-0.10, ROOF), (2.02, ROOF), (2.30, DECK)]  # roof height along the car


def zr(y):  # raked windshield up to the roof, flat roof, upright tailgate window down to the deck
    k = KNOTS
    if y <= k[0][0]:
        return k[0][1]
    for (y0, z0), (y1, z1) in zip(k, k[1:]):
        if y <= y1:
            return z0 + (z1 - z0) * (y - y0) / (y1 - y0)
    return k[-1][1]


def xs(z):  # greenhouse side plane: half-width at height z (boxy: little tumblehome)
    return 0.83 - 0.1286 * (z - BELT)


ST = [  # y, half-width, bottom z, shoulder z, top-edge z, top-centre z
    (-2.34, 0.74, 0.36, 0.64, 0.82, 0.84),
    (-2.26, 0.84, 0.28, 0.68, 0.86, 0.88),
    (-2.10, 0.895, 0.26, 0.74, 0.91, 0.93),
    (-1.85, 0.912, 0.25, 0.78, 0.94, 0.96),
    (-1.50, 0.915, 0.24, 0.80, 0.97, 0.99),
    (-1.15, 0.915, 0.24, 0.83, 1.00, 1.02),
    (1.70, 0.915, 0.24, 0.84, 1.00, 1.02),
    (2.02, 0.910, 0.25, 0.84, 1.00, 1.02),
    (2.16, 0.900, 0.26, 0.83, 1.00, 1.02),
    (2.30, 0.870, 0.28, 0.80, 0.99, 1.01),
    (2.34, 0.780, 0.36, 0.76, 0.95, 0.97),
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
    # ONE cross-section for the whole car: hood/tail stations have no greenhouse,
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


YS = [-2.34, -2.26, -2.10, -1.85, -1.50, -1.30, -1.15, -0.80, -0.45, -0.10, 0.90, 1.70, 2.02, 2.16, 2.30, 2.34]
lower = mk_obj("LowerBody", loft([ring_at(y) for y in YS]), [M["paint"], M["dark"]])
sub = lower.modifiers.new("Sub", "SUBSURF")
sub.levels = 2
sub.render_levels = 2
apply_all(lower)

# dent at the front-left corner (baked into the body mesh)
bm = bmesh.new()
bm.from_mesh(lower.data)
bm.normal_update()
DENT_C = Vector((0.62, -2.26, 0.58))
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
AXLES = (-1.42, 1.33)       # wheelbase 2.75
WZ = 0.34                   # tyre radius 0.34, tyre bottom on the ground
WX = 0.78
ARCH_R = 0.41
bmc = bmesh.new()
rotY = Matrix.Rotation(math.pi / 2, 4, "Y")
for sx in (1, -1):
    for ay in AXLES:
        cyl(bmc, ARCH_R, 0.70, 36, Matrix.Translation((sx * 0.82, ay, WZ)) @ rotY)
cutter = mk_obj("ArchCutter", bmc, [M["dark"]])
bo = lower.modifiers.new("Arch", "BOOLEAN")
bo.operation = "DIFFERENCE"
bo.solver = "EXACT"
bo.object = cutter
apply_all(lower)
bpy.data.objects.remove(cutter, do_unlink=True)
for p in lower.data.polygons:  # dark wheel-well faces: only faces lying ON the cut cylinder
    vs = [lower.data.vertices[i].co for i in p.vertices]
    for ay in AXLES:
        if all(abs(v.x) > 0.435 and math.hypot(v.y - ay, v.z - WZ) <= ARCH_R + 0.004 for v in vs):
            p.material_index = 1


# ---------- mirrors, rename to Body ----------
MY, MZ = -0.80, 1.15
bmj = bmesh.new()
bmj.from_mesh(lower.data)
for sx in (1, -1):
    ell(bmj, (sx * 0.865, MY, MZ), (0.10, 0.19, 0.11))                      # mirror housing
    ell(bmj, (sx * 0.865, MY + 0.088, MZ), (0.085, 0.02, 0.085), None, 1)   # dark mirror glass
    box(bmj, (sx * 0.83, MY, MZ - 0.015), (0.08, 0.04, 0.02))               # stalk
bmj.to_mesh(lower.data)
bmj.free()
body = lower
body.name = "Body"
bpy.context.view_layer.update()


# ---------- wheels (bigger: tyre radius 0.34, spoked, recessed face) ----------
def lathe(bm, pts, mat_idx, steps=20):
    before = set(bm.faces)
    vs = [bm.verts.new((a, r, 0.0)) for a, r in pts]
    es = [bm.edges.new((vs[i], vs[i + 1])) for i in range(len(vs) - 1)]
    bmesh.ops.spin(bm, geom=vs + es, cent=(0, 0, 0), axis=(1, 0, 0), dvec=(0, 0, 0),
                   angle=math.tau, steps=steps, use_duplicate=False)
    bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=1e-5)
    for f in bm.faces:
        if f not in before:
            f.material_index = mat_idx


bw = bmesh.new()
lathe(bw, [(0.110, 0.238), (0.115, 0.312), (0.082, 0.335), (0.0, 0.340),
           (-0.082, 0.335), (-0.115, 0.312), (-0.110, 0.238)], 0)          # tyre
for s in (1, -1):
    lathe(bw, [(s * 0.092, 0.0), (s * 0.092, 0.19)], 2)                    # dark recess
    lathe(bw, [(s * 0.092, 0.19), (s * 0.122, 0.212), (s * 0.122, 0.248), (s * 0.107, 0.248)], 1)  # rim lip
set_mat(cyl(bw, 0.055, 0.244, 14, rotY), 1)                                 # hub cap
for k in range(5):                                                          # 10 spokes
    ang = math.radians(36 * k + 10)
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


def roof_glass(y0, y1, n=8, hwmax=9.0):  # rays straight down onto the windshield / rear window faces
    rows = []
    for i in range(n + 1):
        y = y0 + (y1 - y0) * i / n
        hw = min(xs(zr(y)) - 0.12, hwmax)
        rows.append([hit_pt((hw * (-1 + 2 * j / 4), y, 4.0), (0, 0, -1), 0.014) for j in range(5)])
    grid_glass(rows)


def side_pt(sx, y, z):
    p = hit_pt((sx * 3, y, z), (-sx, 0, 0), 0.008)
    xp = sx * (xs(z) + 0.010)
    if p is None or abs(p.x - xp) > 0.025:
        return Vector((xp, y, z))
    return p


GB = 1.12  # side glass bottom


def side_glass(sx, y0, y1, zb=GB, step=0.06):  # rays sideways onto the greenhouse side
    rows = []
    y = y0
    while y <= y1 + 1e-9:
        zt = zr(y) - 0.11
        if zt >= zb + 0.035:
            rows.append([side_pt(sx, y, zb + (zt - zb) * j / 2) for j in range(3)])
        y += step
    grid_glass(rows)


roof_glass(-1.02, -0.30)                 # windshield
def back_glass(z0, z1, hw, nz=7):  # tailgate window: rays from behind (the surface is near vertical)
    rows = []
    for i in range(nz + 1):
        z = z0 + (z1 - z0) * i / nz
        rows.append([hit_pt((hw * (-1 + 2 * j / 8), 5.0, z), (0, -1, 0), 0.020) for j in range(9)])
    rows.reverse()  # winding: normals must point out of the car (+Y)
    grid_glass(rows)


back_glass(1.22, 1.60, 0.52)             # tailgate window (upright)
for sx in (1, -1):
    side_glass(sx, -0.74, -0.10)   # row 1: front door window
    side_glass(sx, 0.02, 0.72)     # row 2: rear door window
    side_glass(sx, 0.88, 1.86)     # row 3: third-row quarter window
glass = mk_obj("Glass", bg, [M["glass"]])
# glass normals must point away from the car: outward = normal . (centre - point inside the car) > 0
_ref = Vector((0.0, 0.5, 0.9))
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


def door_seam(bm, sx, y, z0=0.34, w=0.008):
    # thin dark ribbon that follows the body from the sill up the pillar between two windows
    ztop = zr(y) - 0.03
    n = max(2, int((ztop - z0) / 0.05))
    rows = []
    for i in range(n + 1):
        z = z0 + (ztop - z0) * i / n
        rows.append([hit_pt((sx * 3, y - w / 2, z), (-sx, 0, 0), 0.0015),
                     hit_pt((sx * 3, y + w / 2, z), (-sx, 0, 0), 0.0015)])
    for a, b in zip(rows, rows[1:]):
        q = [a[0], a[1], b[1], b[0]]
        if all(p is not None for p in q):
            bm.faces.new([bm.verts.new(p) for p in q])


for sx in (1, -1):
    place(bt, body, (sx * 0.62, -4, 0.70), (0, 1, 0), (0.44, 0.06, 0.15), 0, 0.02, True)    # headlight bezel
    place(bl, body, (sx * 0.62, -4, 0.70), (0, 1, 0), (0.38, 0.09, 0.11), 0, 0.035, True)   # headlight lens
    place(bt, body, (sx * 0.66, 4, 0.72), (0, -1, 0), (0.22, 0.05, 0.40), 0, 0.02, True)    # tail light bezel
    place(bl, body, (sx * 0.66, 4, 0.72), (0, -1, 0), (0.17, 0.07, 0.35), 1, 0.03, True)    # tail light lens
place(bt, body, (0, -4, 0.52), (0, 1, 0), (0.56, 0.014, 0.17), 0, 0.008)
place(bp, body, (0, -4, 0.52), (0, 1, 0), (0.50, 0.012, 0.13), 0, 0.003)         # front plate
place(bt, body, (0, 4, 0.58), (0, -1, 0), (0.56, 0.014, 0.17), 0, 0.008)
place(bp, body, (0, 4, 0.58), (0, -1, 0), (0.50, 0.012, 0.13), 0, 0.003)         # rear plate
place(bt, body, (0, -4, 0.73), (0, 1, 0), (0.62, 0.04, 0.08))                    # grille
place(bt, body, (0, -4, 0.43), (0, 1, 0), (0.80, 0.04, 0.045))                   # lower intake
place(bt, body, (0, 4, 0.42), (0, -1, 0), (1.00, 0.03, 0.05))                    # rear bumper strip
for sx in (1, -1):
    loc, _ = rc(body, (sx * 3, 0.0, 0.33), (-sx, 0, 0))
    if loc:
        box(bt, (loc.x + sx * 0.004, 0.0, 0.33), (0.016, 1.6, 0.045))             # side sill
    for y in (-0.86, -0.04, 0.80):                                                # door seams (full height)
        door_seam(bt, sx, y)
    for y in (-0.19, 0.66):                                                       # door handles, by the rear edge
        place(bt, body, (sx * 3, y, 0.92), (-sx, 0, 0), (0.15, 0.022, 0.028), 0, 0.006)
    box(bt, (sx * 0.60, 0.97, 1.781), (0.035, 1.80, 0.018))                       # roof rail bar
    for y in (0.20, 0.97, 1.74):                                                  # roof rail feet
        box(bt, (sx * 0.60, y, 1.767), (0.035, 0.05, 0.016))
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
for (ya, za, yb, zb_, w) in ((-0.70, 0.80, -0.30, 0.70, 0.005), (-0.68, 0.73, -0.24, 0.63, 0.004),
                             (-0.64, 0.88, -0.38, 0.83, 0.003)):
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

# faded patch on the roof
bf = bmesh.new()
pts = []
for i in range(10):
    a = i * math.tau / 10
    pts.append((0.34 * math.cos(a) * (1 + 0.08 * math.sin(3 * a)), 0.80 + 0.36 * math.sin(a), 3.0))
decal(bf, pts, (0, 0, -1), 0.003)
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
    "log": LOG,
}
