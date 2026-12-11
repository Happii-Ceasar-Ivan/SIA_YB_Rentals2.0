# Reference only: needs Blender and hard-codes D:\dev\notes paths. Do not run from the repo.
# Runs INSIDE Blender (Blender MCP). One call per class:
#   g = {"__name__": "yb", "CLASS": "sedan"}; exec(compile(open(P).read(), P, "exec"), g); result = g["RESULT"]
# Contact sheet: IMPORTS the finished <look>.glb files (no rebuild), places them in a grid in the same studio as the
# class render scripts (emissive dome + fading floor, 4 area lights, AgX, exposure -0.45, Eevee). Everything is set here.
# Differences from the single-car studio (wider scene): lights are 2x further and 4x stronger, floor fade starts at
# 25 m instead of 9 m, resolution 2400x1350, camera is auto-fitted to the grid.
import bpy, bmesh, math, os, json
from mathutils import Vector

HERE = r"D:\dev\notes\yb-rental\3d-trial\looks"
CLASS = globals()["CLASS"]
sc = bpy.context.scene
man = json.load(open(os.path.join(HERE, "fleet-manifest.json")))
looks = sorted([(c, l) for c, l in man["looks"].items() if l["slug"] == CLASS], key=lambda t: (-t[1]["weight"], t[0]))
HORIZON = (0.46, 0.49, 0.55, 1)
TOP = (0.17, 0.21, 0.29, 1)
NOTES = []
COLS, DX, DY = 4, 4.6, 10.0

# hide every other collection from render (restored at the end)
SHEET = "YB_LOOKS_Sheet_" + CLASS
_old_hide = {}
for c in bpy.data.collections:
    if c.name != SHEET:
        _old_hide[c.name] = (c.hide_render, c.hide_viewport)
        c.hide_render = True
        c.hide_viewport = True
for _n in ("Cube", "Light", "Camera"):
    _o = bpy.data.objects.get(_n)
    if _o:
        _o.hide_render = True

_c = bpy.data.collections.get(SHEET)
if _c:
    for o in list(_c.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    bpy.data.collections.remove(_c)
for m in [m for m in bpy.data.materials if m.get("yb_sheet_" + CLASS)]:
    bpy.data.materials.remove(m)
coll = bpy.data.collections.new(SHEET)
sc.collection.children.link(coll)
# make the new collection the active one so imported objects land in it
def _find(lc, name):
    if lc.name == name:
        return lc
    for ch in lc.children:
        r = _find(ch, name)
        if r:
            return r
vl = bpy.context.view_layer
vl.active_layer_collection = _find(vl.layer_collection, SHEET)


def new_mat(name):
    m = bpy.data.materials.new("LKS_" + name)
    m["yb_sheet_" + CLASS] = 1
    m.use_nodes = True
    m.node_tree.nodes.clear()
    return m


def node(m, kind, **kw):
    n = m.node_tree.nodes.new(kind)
    for k, v in kw.items():
        n.inputs[k].default_value = v
    return n


def link(m, a, ai, b, bi):
    m.node_tree.links.new(a.outputs[ai], b.inputs[bi])


def mk(name, bm, mat):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    return ob


# studio: dome
dm = new_mat("Dome")
out = node(dm, "ShaderNodeOutputMaterial"); em = node(dm, "ShaderNodeEmission")
tc = node(dm, "ShaderNodeTexCoord"); sep = node(dm, "ShaderNodeSeparateXYZ")
mr = node(dm, "ShaderNodeMapRange", **{"From Min": 0.0, "From Max": 28.0}); ramp = node(dm, "ShaderNodeValToRGB")
ramp.color_ramp.elements[0].color = HORIZON
ramp.color_ramp.elements[1].color = TOP
link(dm, tc, "Object", sep, 0); link(dm, sep, "Z", mr, "Value"); link(dm, mr, 0, ramp, "Fac")
link(dm, ramp, "Color", em, "Color"); link(dm, em, 0, out, "Surface")
bd = bmesh.new()
bmesh.ops.create_uvsphere(bd, u_segments=48, v_segments=24, radius=40.0)
dome = mk("LKS_Dome", bd, dm)
# floor
fm = new_mat("Floor")
out = node(fm, "ShaderNodeOutputMaterial"); mix = node(fm, "ShaderNodeMixShader")
pb = node(fm, "ShaderNodeBsdfPrincipled", **{"Base Color": (0.38, 0.40, 0.44, 1), "Roughness": 0.55})
fe = node(fm, "ShaderNodeEmission", Color=HORIZON); tc = node(fm, "ShaderNodeTexCoord")
vl_ = node(fm, "ShaderNodeVectorMath"); vl_.operation = "LENGTH"
mr = node(fm, "ShaderNodeMapRange", **{"From Min": 25.0, "From Max": 39.0})
link(fm, tc, "Object", vl_, 0); link(fm, vl_, "Value", mr, "Value"); link(fm, mr, 0, mix, "Fac")
link(fm, pb, 0, mix, 1); link(fm, fe, 0, mix, 2); link(fm, mix, 0, out, "Surface")
bf = bmesh.new()
bmesh.ops.create_circle(bf, cap_ends=True, radius=40.0, segments=64)
mk("LKS_Floor", bf, fm)
# world
w = bpy.data.worlds.get("YB_VAN_V2_World") or bpy.data.worlds.new("YB_LOOKS_World")
w.use_nodes = True
wn = w.node_tree; wn.nodes.clear()
wout = wn.nodes.new("ShaderNodeOutputWorld"); wbg = wn.nodes.new("ShaderNodeBackground")
wbg.inputs["Color"].default_value = (0.40, 0.43, 0.50, 1); wbg.inputs["Strength"].default_value = 1.0
wn.links.new(wbg.outputs[0], wout.inputs[0])
sc.world = w

# import the finished files and place them
n = len(looks)
rows = (n + COLS - 1) // COLS
cx_off, cy_off = (COLS - 1) * DX / 2, (rows - 1) * DY / 2
car_objs, placed = [], {}
for i, (code, l) in enumerate(looks):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(HERE, code + ".glb"))
    new = [o for o in bpy.data.objects if o not in before]
    for o in new:  # make sure each lives in the sheet collection only
        for c in list(o.users_collection):
            if c is not coll:
                c.objects.unlink(o)
        if o.name not in coll.objects:
            coll.objects.link(o)
    r, c_ = divmod(i, COLS)
    x, y = c_ * DX - cx_off, r * DY - cy_off
    root = bpy.data.objects.new("LKS_slot_" + code, None)
    coll.objects.link(root)
    root.location = (x, y, 0)
    for o in new:
        if o.parent is None:
            o.parent = root
    car_objs += [o for o in new if o.type == "MESH"]
    placed[code] = [o.name for o in new]
    # label
    cv = bpy.data.curves.new("LKS_lbl_" + code, "FONT")
    cv.body = "%s\n%d cars" % (code, l["cars"])
    cv.size = 0.42
    cv.align_x = "CENTER"
    lab = bpy.data.objects.new("LKS_lbl_" + code, cv)
    coll.objects.link(lab)
    lab.location = (x, y - 3.6, 0.62)  # z 0.62: the 2nd text line hangs below the baseline and must stay above the floor
    lab.rotation_euler = (math.radians(90), 0, math.radians(36))
    lm = new_mat("Label")
    lm_out = node(lm, "ShaderNodeOutputMaterial"); lm_e = node(lm, "ShaderNodeEmission", Color=(0.01, 0.015, 0.03, 1))
    link(lm, lm_e, 0, lm_out, "Surface")
    cv.materials.append(lm)
bpy.context.view_layer.update()

# lights (2x further, 4x stronger than the single-car studio)
target = bpy.data.objects.new("LKS_Target", None)
target.location = (0, 0, 0.8)
coll.objects.link(target)


def track(ob):
    k = ob.constraints.new("TRACK_TO")
    k.target = target
    k.track_axis = "TRACK_NEGATIVE_Z"
    k.up_axis = "UP_Y"


def area(name, loc, energy, size):
    ld = bpy.data.lights.new(name, "AREA")
    ld.energy = energy
    ld.size = size
    ob = bpy.data.objects.new(name, ld)
    ob.location = loc
    coll.objects.link(ob)
    track(ob)


area("LKS_Key", (12.0, -13.0, 12.0), 6800, 10.0)
area("LKS_Fill", (-13.0, -9.0, 6.0), 2400, 10.0)
area("LKS_Rim", (-8.0, 14.0, 7.0), 4800, 8.0)
area("LKS_Top", (0.0, 1.0, 14.0), 2000, 12.0)

# camera auto-fit: back off along a fixed front-left 3/4 direction until every car vertex is inside the frame
cd = bpy.data.cameras.new("LKS_Cam")
cd.lens = 45
cam = bpy.data.objects.new("LKS_Cam", cd)
coll.objects.link(cam)
track(cam)
sc.camera = cam
sc.render.resolution_x = 2400
sc.render.resolution_y = 1350
sc.render.resolution_percentage = 100
from bpy_extras.object_utils import world_to_camera_view
pts = []
for o in car_objs:
    mw = o.matrix_world
    pts += [mw @ Vector(c) for c in o.bound_box]
for o in coll.objects:  # labels count too
    if o.name.startswith("LKS_lbl_"):
        pts += [o.location + Vector((dx, 0, dz)) for dx in (-2.3, 2.3) for dz in (0, 0.0)]
d = Vector((0.52, -0.78, 0.36)).normalized()
fit = None
AR = sc.render.resolution_y / sc.render.resolution_x
for dist in [x * 0.5 for x in range(20, 160)]:
    cam.location = target.location + d * dist
    cd.shift_x = cd.shift_y = 0.0
    bpy.context.view_layer.update()
    vs = [world_to_camera_view(sc, cam, p) for p in pts]
    if any(v.z <= 0 for v in vs):
        continue
    x0, x1 = min(v.x for v in vs), max(v.x for v in vs)
    y0, y1 = min(v.y for v in vs), max(v.y for v in vs)
    if (x1 - x0) < 0.90 and (y1 - y0) < 0.90:
        cd.shift_x = (x0 + x1) / 2 - 0.5          # centre the cars (shift is in width units)
        cd.shift_y = ((y0 + y1) / 2 - 0.5) * AR
        fit = dist
        break
NOTES.append("camera dist %s" % fit)

# render settings, all set here
for eng in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
    try:
        sc.render.engine = eng
        break
    except TypeError:
        continue
sc.render.film_transparent = False
sc.render.image_settings.file_format = "PNG"
for attr, val in (("taa_render_samples", 64), ("use_raytracing", True)):
    try:
        setattr(sc.eevee, attr, val)
    except Exception as e:
        NOTES.append("eevee %s: %s" % (attr, e))
for vt in ("AgX", "Filmic", "Standard"):
    try:
        sc.view_settings.view_transform = vt
        break
    except TypeError:
        continue
try:
    sc.view_settings.look = "None"
except Exception as e:
    NOTES.append("look: %s" % e)
sc.view_settings.exposure = -0.45
sc.view_settings.gamma = 1.0
try:
    sc.display_settings.display_device = "sRGB"
except Exception as e:
    NOTES.append("display: %s" % e)
path = os.path.join(HERE, "sheet-%s.png" % CLASS)
sc.render.filepath = path
bpy.ops.render.render(write_still=True)

for cn, (hr, hv) in _old_hide.items():
    c = bpy.data.collections.get(cn)
    if c:
        c.hide_render, c.hide_viewport = hr, hv
RESULT = {"png": path, "bytes": os.path.getsize(path), "engine": sc.render.engine,
          "view_transform": sc.view_settings.view_transform, "look": sc.view_settings.look,
          "exposure": sc.view_settings.exposure, "order": [c for c, _ in looks], "notes": NOTES}
