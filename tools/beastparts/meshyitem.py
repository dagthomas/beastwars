# A Meshy AI item model into the game (its mesh and texture maps):
#   blender -b <meshy.blend> --python tools/beastparts/meshyitem.py -- <id> <scale> [out dir]
# Writes <out>/item_<id>.glb (one node "item|<id>|body": positions, normals,
# uvs, scaled to game units, Y up like the other item models) and the
# model's colour and normal maps as <out>/item_<id>_src.png /
# item_<id>_n_src.png for meshyitemtex.py to turn into the game's maps.
import bpy, sys, os

argv = sys.argv[sys.argv.index('--') + 1:]
item_id, scale = argv[0], float(argv[1])
out = argv[2] if len(argv) > 2 else os.path.join(os.path.dirname(__file__), '..', '..', 'client', 'models')
os.makedirs(out, exist_ok=True)

meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
assert len(meshes) == 1, f'expected one mesh, got {len(meshes)}'
ob = meshes[0]

# its maps: the base colour and the normal map feeding the material
mat = ob.data.materials[0]
for n in mat.node_tree.nodes:
    if n.type != 'TEX_IMAGE' or not n.image:
        continue
    to = [l.to_socket.name for l in n.outputs[0].links]
    tag = 'src' if 'Base Color' in to else 'n_src' if any(l.to_node.type == 'NORMAL_MAP' for l in n.outputs[0].links) else None
    if not tag:
        continue
    img = n.image
    img.filepath_raw = os.path.join(out, f'item_{item_id}_{tag}.png')
    img.file_format = 'PNG'
    img.save()
    print('MAP', tag, img.size[0], img.size[1])

# centred on the floor's middle, scaled to game units, transforms applied
bpy.ops.object.select_all(action='DESELECT')
ob.select_set(True)
bpy.context.view_layer.objects.active = ob
ob.scale = [s * scale for s in ob.scale]
bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
lo = [min(v.co[i] for v in ob.data.vertices) for i in range(3)]
hi = [max(v.co[i] for v in ob.data.vertices) for i in range(3)]
ctr = [(lo[i] + hi[i]) / 2 for i in range(3)]
for v in ob.data.vertices:
    v.co.x -= ctr[0]; v.co.y -= ctr[1]; v.co.z -= ctr[2]
ob.location = (0, 0, 0)
ob.name = f'item|{item_id}|body'
ob.data.materials.clear()
print('SIZE', [round(hi[i] - lo[i], 2) for i in range(3)])
bpy.ops.export_scene.gltf(
    filepath=os.path.join(out, f'item_{item_id}.glb'), export_format='GLB', use_selection=True, export_yup=True,
    export_normals=True, export_texcoords=True, export_materials='NONE', export_apply=True)
# packed for the download (pack.mjs: 16-bit, meshopt-coded); needs node and npm install
import subprocess
subprocess.run(['node', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'pack.mjs'), os.path.join(out, f'item_{item_id}.glb')], check=True)
