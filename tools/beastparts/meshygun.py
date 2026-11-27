# A Meshy AI gun (.glb) into a game gun model, cleaned up:
#   blender -b --factory-startup --python tools/beastparts/meshygun.py -- <gun.glb> <id> <out dir>
# Writes <out>/item_gun_<id>.glb (one node "item|gun_<id>|body": positions,
# normals, uvs; the gun's own frame: muzzle towards +x, up +y, about a unit
# long, render/weapons.js fits it to the gun it stands in for) and its colour
# normal and metal / roughness maps as item_gun_<id>_src.png / _n_src.png /
# _mr_src.png (meshyitemtex.py).
#
# Clean-up, the same for every gun so they look like one set: doubled
# vertices merged, loose bits dropped, normals pointing out, and the shading
# split by angle (flat metal panels flat, curves smooth: Meshy's own
# smoothing blotches the panels).
import bpy, bmesh, sys, os, math

argv = sys.argv[sys.argv.index('--') + 1:]
glb, gid, out = argv[0], argv[1], argv[2]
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

# its maps (before the material goes): base colour and normal map
mat = ob.data.materials[0]
for n in mat.node_tree.nodes:
    if n.type != 'TEX_IMAGE' or not n.image:
        continue
    links = n.outputs[0].links
    tag = 'src' if any(l.to_socket.name == 'Base Color' for l in links) else 'n_src' if any(l.to_node.type == 'NORMAL_MAP' for l in links)         else 'mr_src' if any(l.to_node.type in ('SEPARATE_COLOR', 'SEPRGB', 'SEPARATE_RGB') or l.to_socket.name in ('Metallic', 'Roughness') for l in links) else None
    if not tag:
        continue
    img = n.image
    img.filepath_raw = os.path.join(out, f'item_gun_{gid}_{tag}.png')
    img.file_format = 'PNG'
    img.save()
    print('MAP', tag, img.size[0], img.size[1])

bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

# The same on both sides: Meshy builds the side its picture showed and
# guesses the other, so one half is kept (KEEP=-: the -y side, the picture's;
# KEEP=+: the other) and mirrored across the gun's middle, the seam welded.
# (Its paint is mirrored with it: a decal's lettering reads backwards there.)
keep = os.environ.get('KEEP', '-')
if keep in '+-':
    ys = [v.co.y for v in ob.data.vertices]
    cy = (min(ys) + max(ys)) / 2
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
    bmesh.ops.bisect_plane(bm, geom=geom, plane_co=(0, cy, 0), plane_no=(0, 1, 0), clear_outer=(keep == '-'), clear_inner=(keep == '+'))
    for v in bm.verts:
        v.co.y -= cy
    bm.to_mesh(ob.data)
    bm.free()
    mod = ob.modifiers.new('mirror', 'MIRROR')
    mod.use_axis = (False, True, False)
    mod.use_clip = True
    mod.use_mirror_merge = True
    mod.merge_threshold = 0.002
    bpy.ops.object.modifier_apply(modifier=mod.name)
    # the seam: faces lying on the mirror plane come out doubled inside the
    # gun (drop them), its vertices welded wider (filling holes here also
    # closes barrels and grilles: no)
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    on_plane = [f for f in bm.faces if all(abs(v.co.y) < 1e-4 for v in f.verts)]
    bmesh.ops.delete(bm, geom=on_plane, context='FACES')
    seam = [v for v in bm.verts if abs(v.co.y) < 0.004]
    bmesh.ops.remove_doubles(bm, verts=seam, dist=0.004)
    bm.to_mesh(ob.data)
    bm.free()
    print('MIRRORED keep', keep, 'plane faces dropped', len(on_plane))

# muzzle to +x, the game's gun frame (Meshy's guns point it to -x: the deep
# end at +x is the stock), transforms applied
# (turned 180 degrees about z in the vertex data itself)
for v in ob.data.vertices:
    v.co.x, v.co.y = -v.co.x, -v.co.y
ob.data.update()

# clean-up
bm = bmesh.new()
bm.from_mesh(ob.data)
before = (len(bm.verts), len(bm.faces))
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0004)
# loose bits: islands under 0.3% of the faces (specks floating off the model)
seen, islands = set(), []
for f in bm.faces:
    if f in seen:
        continue
    stack, isl = [f], []
    seen.add(f)
    while stack:
        g = stack.pop()
        isl.append(g)
        for e in g.edges:
            for h in e.link_faces:
                if h not in seen:
                    seen.add(h)
                    stack.append(h)
    islands.append(isl)
small = [f for isl in islands if len(isl) < max(8, len(bm.faces) * 0.02) for f in isl]
bmesh.ops.delete(bm, geom=small, context='FACES')
bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
bm.to_mesh(ob.data)
bm.free()
print('CLEAN', before, '->', (len(ob.data.vertices), len(ob.data.polygons)), 'islands', len(islands), 'dropped', len(small), 'faces')
# Repairs (found by hand on these models): faces sealed inside the model
# deleted (Meshy fuses parts through each other: they made most of the
# overlapping edges and open seams), zero-area slivers dissolved, the thin
# parts still joined through one edge (fins, plates: 3+ faces on an edge)
# split apart there, and tiny holes (up to 8 sides) filled; bigger openings
# are real (barrels, vents) and stay open
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.select_mode(type='FACE')
bpy.ops.mesh.select_all(action='DESELECT')
bpy.ops.mesh.select_interior_faces()
interior = sum(1 for f in ob.data.polygons if f.select)
bpy.ops.object.mode_set(mode='OBJECT')
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.mesh.delete(type='FACE')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.mesh.dissolve_degenerate(threshold=1e-5)
bpy.ops.object.mode_set(mode='OBJECT')
bm = bmesh.new()
bm.from_mesh(ob.data)
fins = [e for e in bm.edges if len(e.link_faces) > 2]
bmesh.ops.split_edges(bm, edges=fins)
holes = bmesh.ops.holes_fill(bm, edges=[e for e in bm.edges if e.is_boundary], sides=8)
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
bm.to_mesh(ob.data)
bm.free()
print('REPAIR interior faces', interior, 'joined edges split', len(fins), 'small holes', len(holes['faces']))

# shading split by angle: one rule for every gun
ob.data.shade_smooth_by_angle(angle=math.radians(35), keep_sharp_edges=False) if hasattr(ob.data, 'shade_smooth_by_angle') else bpy.ops.object.shade_smooth_by_angle(angle=math.radians(35))

# centred, about a unit long (the game fits it to its gun)
xs = [v.co.x for v in ob.data.vertices]; ys = [v.co.y for v in ob.data.vertices]; zs = [v.co.z for v in ob.data.vertices]
L = max(xs) - min(xs)
c = ((max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2, (max(zs) + min(zs)) / 2)
for v in ob.data.vertices:
    v.co.x = (v.co.x - c[0]) / L; v.co.y = (v.co.y - c[1]) / L; v.co.z = (v.co.z - c[2]) / L
ob.name = f'item|gun_{gid}|body'
ob.data.materials.clear()
# Blender's +z up becomes glTF's +y up: the gun's own frame (x forward, y up)
bpy.ops.export_scene.gltf(filepath=os.path.join(out, f'item_gun_{gid}.glb'), export_format='GLB', use_selection=False,
    export_yup=True, export_normals=True, export_texcoords=True, export_materials='NONE', export_apply=True)
# packed for the download (pack.mjs: 16-bit, meshopt-coded); needs node and npm install
import subprocess
subprocess.run(['node', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'pack.mjs'), os.path.join(out, f'item_gun_{gid}.glb')], check=True)
print('DONE', gid, 'tris', sum(len(p.vertices) - 2 for p in ob.data.polygons))
