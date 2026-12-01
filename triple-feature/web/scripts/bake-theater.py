# Bakes the theater's lighting into one lightmap, then saves a copy of the .blend ready for export-theater.py.
#
#   blender -b "Theater 3d Model.blend" --python scripts/bake-theater.py -- <out.blend> <bake.png> 2048 128   (then: node scripts/pack-bake.mjs)
#
# One image, three light groups in its channels, so the browser can still fade and tint each one on its own:
#   R  the six ceiling fixtures (a downlight plus a soft glow under each; bounce light reaches the ceiling and walls)
#   G  the light thrown back off the screen
#   B  ambient occlusion (soft darkening in corners and under things), for the ambient term
# Each channel is light only (no surface colour), normalised and gamma-encoded; the scales go in bake.json.
# The seats are left out (they're drawn instanced in the browser and lit live) but still cast shadows here.
import bpy, sys, json, math, time
import numpy as np
from mathutils import Vector

args = sys.argv[sys.argv.index('--') + 1:]
out_blend, out_img = args[0], args[1]
RES = int(args[2]) if len(args) > 2 else 2048
SAMPLES = int(args[3]) if len(args) > 3 else 128
t0 = time.time()
log = lambda *a: print(f"[bake {time.time() - t0:6.1f}s]", *a, flush=True)

# ---- the same clean-up as the export: no cameras, lights, bolts
for o in list(bpy.data.objects):
    mats = [s.material.name for s in o.material_slots if s.material] if o.type == 'MESH' else []
    if o.type in ('CAMERA', 'LIGHT') or 'bolt' in mats or o.name == 'Cylinder.001':
        bpy.data.objects.remove(o, do_unlink=True)

screen = bpy.data.objects['Cube.001']
seat = bpy.data.objects['Cube.008']
room = [o for o in bpy.data.objects if o.type == 'MESH' and o not in (screen, seat) and o.visible_get()]
log("room objects", len(room))

# ---- every room object gets its own mesh (linked duplicates would share one patch of the lightmap) with its
# modifiers applied (array copies would too), a material, a base UV map and the lightmap UV map
bpy.ops.object.select_all(action='DESELECT')
for o in room:
    if o.data.users > 1:
        o.data = o.data.copy()
    o.select_set(True)
bpy.context.view_layer.objects.active = room[0]
bpy.ops.object.convert(target='MESH')
grey = bpy.data.materials.new('BakeGrey')
grey.use_nodes = True
for o in room:
    if not o.data.materials:
        o.data.materials.append(grey)
    if len(o.data.uv_layers) == 0:
        o.data.uv_layers.new(name='UVMap')
    lm = o.data.uv_layers.get('Lightmap') or o.data.uv_layers.new(name='Lightmap')
    o.data.uv_layers.active = lm  # baking and unwrapping use the active map; the render (texture) map stays first

# one shared layout across all of them, at even texel density
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=0.0, area_weight=0.0, scale_to_bounds=False)
bpy.ops.uv.average_islands_scale()
bpy.ops.uv.pack_islands(rotate=True, margin=0.004)
bpy.ops.object.mode_set(mode='OBJECT')
log("unwrapped")

# ---- materials: the lightmap holds light only (the browser multiplies in each surface's own colour), so every
# surface bakes as plain white matte: no metal, no emission (the browser draws the glowing parts itself). Glass is
# kept, so light still passes through the lamp lenses. The real materials go back before the .blend is saved.
img = bpy.data.images.new('Bake', RES, RES, float_buffer=True, alpha=False)
white = bpy.data.materials.new('BakeWhite')
white.use_nodes = True
nt = white.node_tree
for n in list(nt.nodes):
    nt.nodes.remove(n)
diffuse = nt.nodes.new('ShaderNodeBsdfDiffuse')
diffuse.inputs['Color'].default_value = (1, 1, 1, 1)
nt.links.new(diffuse.outputs[0], nt.nodes.new('ShaderNodeOutputMaterial').inputs[0])
is_glass = lambda m: m and m.use_nodes and any(n.type == 'BSDF_GLASS' for n in m.node_tree.nodes)
originals = {}
for o in room:
    originals[o.name] = list(o.data.materials)
    for i, m in enumerate(o.data.materials):
        if not is_glass(m):
            o.data.materials[i] = white
mats = {m for o in room for m in o.data.materials if m}
for m in mats:
    nt = m.node_tree
    tex = nt.nodes.new('ShaderNodeTexImage')
    tex.name = 'BakeTarget'
    tex.image = img
    for n in nt.nodes:
        n.select = False
    tex.select = True
    nt.nodes.active = tex

# ---- the lights
# the fixtures: the small pieces hanging at ceiling height, grouped by position (as Theater3D.tsx finds them)
fixtures = {}
for o in room:
    bb = [o.matrix_world @ Vector(c) for c in o.bound_box]
    lo = Vector((min(v.x for v in bb), min(v.y for v in bb), min(v.z for v in bb)))
    hi = Vector((max(v.x for v in bb), max(v.y for v in bb), max(v.z for v in bb)))
    if lo.z < 22 or hi.x - lo.x > 4 or hi.y - lo.y > 4:
        continue
    c = (lo + hi) / 2
    k = (round(c.x), round(c.y))
    f = fixtures.setdefault(k, [c.x, c.y, lo.z])
    f[2] = min(f[2], lo.z)
log("fixtures", len(fixtures), [tuple(round(x, 2) for x in f) for f in fixtures.values()])

def add_light(name, kind, loc, power, **kw):
    d = bpy.data.lights.new(name, kind)
    d.energy = power
    for k, v in kw.items():
        setattr(d, k, v)
    o = bpy.data.objects.new(name, d)
    o.location = loc
    bpy.context.scene.collection.objects.link(o)
    return o

fix_lights = []
for x, y, z in fixtures.values():
    fix_lights.append(add_light('FixSpot', 'SPOT', (x, y, z - 0.15), 2600, spot_size=math.radians(125), spot_blend=0.7, shadow_soft_size=0.35))
    fix_lights.append(add_light('FixGlow', 'POINT', (x, y, z - 1.2), 260, shadow_soft_size=0.4))

# the screen: a soft panel over the whole (taller) screen, facing the audience (+X). Matches SCREEN in Theater3D.tsx
# (glTF y-up there: x -24.33, centre height 12.5, 37.3 x 17.6)
scr_light = add_light('ScreenGlow', 'AREA', (-24.0, 0.0, 12.5), 9000, shape='RECTANGLE', size=17.6, size_y=37.3)
scr_light.rotation_euler = (0.0, -math.pi / 2, 0.0)

# ---- bake
sc = bpy.context.scene
sc.render.engine = 'CYCLES'
sc.cycles.device = 'CPU'
sc.cycles.samples = SAMPLES
sc.cycles.use_denoising = False
sc.render.bake.margin = 6
sc.render.bake.use_clear = True
sc.render.bake.target = 'IMAGE_TEXTURES'
if sc.world:
    sc.world.use_nodes = True
    bg = sc.world.node_tree.nodes.get('Background')
    if bg:
        bg.inputs['Strength'].default_value = 0.0

bpy.ops.object.select_all(action='DESELECT')
for o in room:
    o.select_set(True)
bpy.context.view_layer.objects.active = room[0]
# the seats' array modifiers make 204 full-detail seats (millions of triangles): far too slow to trace, and the
# floor under them is out of sight anyway
seat.hide_render = True

# COMBINED, not DIFFUSE: Blender's diffuse pass comes back empty on this file, and with every surface white matte
# and no world light, the combined result is just the light arriving at each texel
def bake(kind, lights_on, **kw):
    for l in fix_lights + [scr_light]:
        l.hide_render = l not in lights_on
    log("baking", kind, "...")
    bpy.ops.object.bake(type=kind, **kw)
    px = np.empty(RES * RES * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    px = px.reshape(RES, RES, 4)[:, :, :3]
    log("baked", kind)
    return px @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)  # light only: keep its brightness

fix = bake('COMBINED', fix_lights)
scr = bake('COMBINED', [scr_light])
ao = bake('AO', [])

# ---- a light blur takes the edge off the sampling noise (the lighting is soft anyway); covered texels only, so
# the islands' padding doesn't bleed in darker values
def soften(a):
    cov = (a > 0).astype(np.float32)
    k = lambda x: (x + np.roll(x, 1, 0) + np.roll(x, -1, 0) + np.roll(x, 1, 1) + np.roll(x, -1, 1)) / 5
    s = k(k(a * cov))
    w = k(k(cov))
    return np.where(w > 0, s / np.maximum(w, 1e-6), a)

def encode(a, q=99.6):
    v = a[a > 0]
    scale = float(np.percentile(v, q)) if v.size else 1.0
    return np.clip(a / scale, 0, 1) ** (1 / 2.2), scale

fix_e, fix_s = encode(soften(fix))
scr_e, scr_s = encode(soften(scr))
ao_e, _ = encode(ao, 100)
out = np.dstack([fix_e, scr_e, ao_e, np.ones_like(fix_e)]).astype(np.float32)
# saved as a lossless PNG (data, not a picture: no colour management); compress it for the web afterwards
packed = bpy.data.images.new('BakePacked', RES, RES, alpha=False)
packed.colorspace_settings.name = 'Non-Color'
packed.pixels.foreach_set(out.ravel())
packed.filepath_raw = out_img
packed.file_format = 'PNG'
packed.save()
json.dump({"fix": fix_s, "scr": scr_s, "res": RES, "samples": SAMPLES}, open(out_img.rsplit('.', 1)[0] + '.json', 'w'))
log("saved", out_img, "scales fix", round(fix_s, 4), "scr", round(scr_s, 4))

# ---- put the materials back (no bake nodes), drop the bake lights, save for the export
for m in mats:
    for n in list(m.node_tree.nodes):
        if n.name == 'BakeTarget':
            m.node_tree.nodes.remove(n)
for o in room:
    for i, m in enumerate(originals[o.name]):
        o.data.materials[i] = m
bpy.data.materials.remove(white)
for l in fix_lights + [scr_light]:
    bpy.data.objects.remove(l, do_unlink=True)
bpy.data.images.remove(img)
bpy.data.images.remove(packed)
bpy.ops.wm.save_as_mainfile(filepath=out_blend, compress=True)
log("saved", out_blend)
