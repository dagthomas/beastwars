# A cleaned gun or missile (.glb, already low-poly, symmetric and repaired
# in Blender: X:/weapons/cleaned) into a game model:
#   blender -b --factory-startup --python tools/beastparts/cleanedgun.py -- <model.glb> <id> <out dir> [gun|missile]
# Writes <out>/item_<id>.glb (one node "item|<id>|body": positions, normals,
# uvs; a primitive per finish: "paint" takes the colour map, "bore" is plain
# dark metal (the barrels' insides)) and its maps as item_<id>_src.png
# (colour), _mr_src.png (occlusion / roughness / metal) and _e_src.png (glow)
# for meshyitemtex.py.
#
# Unlike meshygun.py nothing is mirrored or repaired: the cleaned models are
# closed parts that may cut through each other on purpose.
#   gun:     muzzle towards +x, up +y, centred, a unit long (render/weapons.js
#            fits it to the gun it stands in for)
#   missile: nose towards +x (the end away from its bore), centred, a unit
#            along its longest axis (render/effects.js sizes it)
import bpy, sys, os, math

argv = sys.argv[sys.argv.index('--') + 1:]
glb, gid, out = argv[0], argv[1], argv[2]
kind = argv[3] if len(argv) > 3 else 'gun'
os.makedirs(out, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=glb)
meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
assert meshes, 'no mesh'
bpy.ops.object.select_all(action='DESELECT')
for o in meshes:
    o.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
if len(meshes) > 1:
    bpy.ops.object.join()
ob = bpy.context.view_layer.objects.active
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

# the painted material's maps; the untextured ones are bore metal
paint = None
for mat in ob.data.materials:
    imgs = [n for n in mat.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image] if mat.use_nodes else []
    if not imgs:
        mat.name = 'bore'
        continue
    assert paint is None, 'more than one painted material'
    paint = mat
    for n in imgs:
        links = n.outputs[0].links
        to = [(l.to_node.type, l.to_socket.name) for l in links]
        tag = ('src' if any(s == 'Base Color' for _, s in to) else
               'e_src' if any(s.startswith('Emission') for _, s in to) else
               'mr_src' if any(t in ('SEPARATE_COLOR', 'SEPRGB', 'SEPARATE_RGB') or s in ('Metallic', 'Roughness') for t, s in to) else None)
        if not tag:  # (the normal map: the cleaned models do without)
            continue
        n.image.filepath_raw = os.path.join(out, f'item_{gid}_{tag}.png')
        n.image.file_format = 'PNG'
        n.image.save()
        print('MAP', tag, n.image.size[0], n.image.size[1])
assert paint, 'no painted material'
paint.name = 'paint'

V = ob.data.vertices
if kind == 'missile':
    # longest axis along x
    span = [max(v.co[i] for v in V) - min(v.co[i] for v in V) for i in range(3)]
    ax = span.index(max(span))
    if ax == 1:
        for v in V: v.co.x, v.co.y = v.co.y, -v.co.x
    elif ax == 2:
        for v in V: v.co.x, v.co.z = v.co.z, -v.co.x
    # the bore (the nozzle) is the tail: nose to +x
    bore = [i for i, m in enumerate(ob.data.materials) if m.name.startswith('bore')]
    bv = {vi for p in ob.data.polygons if p.material_index in bore for vi in p.vertices}
    if bv:
        cx = (max(v.co.x for v in V) + min(v.co.x for v in V)) / 2
        if sum(V[i].co.x for i in bv) / len(bv) > cx:
            for v in V: v.co.x, v.co.y = -v.co.x, -v.co.y
else:
    # muzzle to +x (the cleaned guns keep Meshy's frame: muzzle at -x)
    for v in V:
        v.co.x, v.co.y = -v.co.x, -v.co.y
ob.data.update()

# centred, a unit long
xs = [v.co.x for v in V]; ys = [v.co.y for v in V]; zs = [v.co.z for v in V]
L = max(xs) - min(xs)
c = ((max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2, (max(zs) + min(zs)) / 2)
for v in V:
    v.co.x = (v.co.x - c[0]) / L; v.co.y = (v.co.y - c[1]) / L; v.co.z = (v.co.z - c[2]) / L
ob.data.update()
ob.name = f'item|{gid}|body'

# materials by name only (their maps are written above)
for mat in ob.data.materials:
    if mat.node_tree:
        for n in [n for n in mat.node_tree.nodes if n.type == 'TEX_IMAGE']:
            mat.node_tree.nodes.remove(n)
# merge the slots that share a name (several bore materials)
names = [m.name.split('.')[0] for m in ob.data.materials]
first = {}
for i, n in enumerate(names):
    first.setdefault(n, i)
for p in ob.data.polygons:
    p.material_index = first[names[p.material_index]]
for m in ob.data.materials:
    m.name = m.name.split('.')[0]
# Blender's +z up becomes glTF's +y up
bpy.ops.export_scene.gltf(filepath=os.path.join(out, f'item_{gid}.glb'), export_format='GLB', use_selection=False,
    export_yup=True, export_normals=True, export_texcoords=True, export_materials='EXPORT', export_image_format='NONE', export_apply=True)
# packed for the download (pack.mjs: 16-bit, meshopt-coded); needs node and npm install
import subprocess
subprocess.run(['node', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'pack.mjs'), os.path.join(out, f'item_{gid}.glb')], check=True)
print('DONE', gid, kind, 'tris', sum(len(p.vertices) - 2 for p in ob.data.polygons), 'size', [round((max(a) - min(a)) / L, 3) for a in (xs, ys, zs)])
