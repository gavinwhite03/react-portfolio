# Exports the theater model for the web: one decimated seat + its 204 placements (drawn instanced), Draco-compressed.
# blender -b "Theater 3d Model.blend" --python scripts/export-theater.py -- public/theater/theater.glb 0.05
import bpy, sys, json
from mathutils import Vector, Matrix
out=sys.argv[sys.argv.index('--')+1]
for o in list(bpy.data.objects):
    mats=[s.material.name for s in o.material_slots if s.material] if o.type=='MESH' else []
    if o.type in ('CAMERA','LIGHT') or 'bolt' in mats or o.name=='Cylinder.001':
        bpy.data.objects.remove(o, do_unlink=True)
scr=bpy.data.objects['Cube.001']; scr.name='Screen'
m=bpy.data.materials.new('ScreenSurface'); m.use_nodes=True
b=m.node_tree.nodes['Principled BSDF']; b.inputs['Base Color'].default_value=(0.02,0.02,0.025,1); b.inputs['Roughness'].default_value=0.9
scr.data.materials.clear(); scr.data.materials.append(m)
seat=bpy.data.objects['Cube.008']; seat.name='Seat'
vs=[v.co for v in seat.data.vertices]
d=[max(v[i] for v in vs)-min(v[i] for v in vs) for i in range(3)]
a1,a2=seat.modifiers[0],seat.modifiers[1]
s1=Vector([a1.relative_offset_displace[i]*d[i] for i in range(3)])
s2=Vector([a2.relative_offset_displace[i]*d[i] for i in range(3)])
C=Matrix.Rotation(-1.5707963267948966,4,'X')
inst=[]
for j in range(a2.count):
    for i in range(a1.count):
        M=C @ seat.matrix_world @ Matrix.Translation(i*s1+j*s2) @ C.inverted()
        inst.append([M[r][c] for c in range(4) for r in range(4)])  # column-major for three.js
for mo in list(seat.modifiers): seat.modifiers.remove(mo)
dec=seat.modifiers.new('dec','DECIMATE'); dec.ratio=float(sys.argv[-1])
json.dump({"seats":inst}, open(out.replace('.glb','.json'),'w'))
for i in bpy.data.images:
    if i.size[0]>1024:
        r=1024/i.size[0]; i.scale(1024,max(1,int(i.size[1]*r)))
dg=bpy.context.evaluated_depsgraph_get()
print("POLYS",sum(len(o.evaluated_get(dg).data.polygons) for o in bpy.data.objects if o.type=='MESH'), "seat", len(seat.evaluated_get(dg).data.polygons))
bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_apply=True, export_cameras=False, export_lights=False,
  export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=6, export_image_format='JPEG', export_jpeg_quality=80)
