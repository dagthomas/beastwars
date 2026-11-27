# Texture maps for the parts: every piece is unwrapped (its own 0..1 UV
# layout, UV1), gets a normal map (baked from the full-resolution sculpt
# where there is one: the muscles and creases the decimation flattened)
# and a tint map (grey, multiplied into the beast's colours: baked ambient
# occlusion to start with), and all pieces are packed into one atlas of
# each, so a beast still draws in a handful of calls.
#
# The per-piece maps are the sources: art/<piece>.normal.png and
# art/<piece>.tint.png, in the piece's own UV layout (open beastparts.blend
# or paint them in any editor). The build bakes the ones that are missing
# and re-bakes its own when the shape changes; a map that was edited (its
# hash no longer the one the build wrote: art/manifest.json) is kept as it
# is, whatever happens to the shape.

import hashlib
import json
import math
import os

import bmesh
import bpy
import numpy as np
from mathutils import Matrix

import lib

C = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))  # game -> Blender
Ci = C.inverted()


# ------------------------------------------------------------------ objects
def piece_object(part, name, col):
    """one object for the whole piece: UVMap (the pattern's, cylindrical),
    UV1 (its own unwrap, then its atlas rect), UV2 (the coat detail's,
    metric); the regions as a face attribute"""
    regions = sorted({r for _, _, r in part.f})
    rid = {r: i for i, r in enumerate(regions)}
    bm = bmesh.new()
    verts = [bm.verts.new(lib.bl(p)) for p in part.v]
    uv0 = bm.loops.layers.uv.new('UVMap')
    uv1 = bm.loops.layers.uv.new('UV1')
    uv2 = bm.loops.layers.uv.new('UV2')
    rl = bm.faces.layers.int.new('region')
    mu = lib.metric_uv(part)
    for q, uv, r in part.f:
        if len(set(q)) < 3:
            continue
        try:
            f = bm.faces.new([verts[i] for i in q])
        except ValueError:
            continue
        f[rl] = rid[r]
        for loop, t in zip(f.loops, uv):
            loop[uv0].uv = t
        if mu:
            us, vs, nu = mu
            uu = [us[i] for i in q]
            if max(uu) - min(uu) > nu / 2:
                uu = [x + nu if x < nu / 2 else x for x in uu]
            for loop, x, i in zip(f.loops, uu, q):
                loop[uv2].uv = (x, vs[i])
    normals = getattr(part, 'n', None)
    if not normals:
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
        p.material_index = me.attributes['region'].data[p.index].value
    # the sculpt's own normals (continuous across the cuts between pieces;
    # the caps' centres, past the list, shade by themselves)
    if normals:
        vn = [tuple(lib.bl(n)) for n in normals] + [(0.0, 0.0, 0.0)] * (len(me.vertices) - len(normals))
        me.normals_split_custom_set_from_vertices(vn)
    # one material per region: the GLB keeps them apart as primitives
    for r in regions:
        me.materials.append(region_material(r))
    ob = bpy.data.objects.new(name, me)
    col.objects.link(ob)
    ob['regions'] = json.dumps(regions)
    return ob


def region_material(r):
    m = bpy.data.materials.get('region:' + r)
    if not m:
        m = bpy.data.materials.new('region:' + r)
        m.use_nodes = True
    return m


def unwrap(ob):
    """UV1: the piece's own layout (Smart UV Project: deterministic, so an
    edited map keeps fitting as long as the shape does)"""
    vl = bpy.context.view_layer
    for o in vl.objects:
        o.select_set(False)
    vl.objects.active = ob
    ob.select_set(True)
    ob.data.uv_layers.active = ob.data.uv_layers['UV1']
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=0.012, area_weight=0.0, scale_to_bounds=False)
    bpy.ops.object.mode_set(mode='OBJECT')
    # a cut's cap has no sculpt to bake: all of it on one neutral texel
    regions = json.loads(ob['regions'])
    if 'cap' in regions:
        cap = regions.index('cap')
        me = ob.data
        attr = me.attributes['region'].data
        uv = me.uv_layers['UV1'].data
        for p in me.polygons:
            if attr[p.index].value == cap:
                for li in p.loop_indices:
                    uv[li].uv = (0.002, 0.002)
    ob.data.uv_layers.active = ob.data.uv_layers['UVMap']


def tex_size(ob):
    """texels: ~12 per unit across, a power of two from 32 to 256 (every
    piece then fits one 2048 atlas)"""
    area = sum(p.area for p in ob.data.polygons)
    s = math.sqrt(area) * 12
    top = 64 if ob.name.startswith('gear.') else 256  # (armour: flat colours, a little shading)
    if ob.name.startswith('gun.'):
        s, top = s * 2.2, (512 if ob.name.endswith('.body') else 256)  # (guns: seen up close in first person; moving parts less)
    if ob.name.startswith('item.'):
        s, top = s * 0.9, 128
    return int(min(top, max(32, 2 ** round(math.log2(max(1, s))))))


def geo_hash(ob):
    a = np.empty(len(ob.data.vertices) * 3)
    ob.data.vertices.foreach_get('co', a)
    return hashlib.sha1(np.round(a, 3).tobytes() + str(len(ob.data.polygons)).encode()).hexdigest()[:16]


def file_hash(path):
    with open(path, 'rb') as f:
        return hashlib.sha1(f.read()).hexdigest()[:16]


# ------------------------------------------------------------------ baking
def _setup_cycles():
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = 24
    sc.cycles.use_denoising = False
    sc.render.bake.margin = 6
    sc.render.bake.margin_type = 'EXTEND'


def _target(ob, img):
    """the bake writes into img through every region material of the piece"""
    for mat in ob.data.materials:
        nt = mat.node_tree
        node = nt.nodes.get('bake_target') or nt.nodes.new('ShaderNodeTexImage')
        node.name = 'bake_target'
        node.image = img
        nt.nodes.active = node


def _image(name, size, color=(1, 1, 1, 1), data=True):
    img = bpy.data.images.get(name)
    if img:
        bpy.data.images.remove(img)
    img = bpy.data.images.new(name, size, size, alpha=False, float_buffer=False)
    img.colorspace_settings.name = 'Non-Color' if data else 'sRGB'
    img.generated_color = color
    return img


def _pixels(img):
    a = np.empty(img.size[0] * img.size[1] * 4, np.float32)
    img.pixels.foreach_get(a)
    return a.reshape(img.size[1], img.size[0], 4)


def bake_piece(ob, part, size):
    """-> (normal rgb array, tint grey array), size x size, rows bottom-up"""
    sc = bpy.context.scene
    vl = bpy.context.view_layer
    hi = bpy.data.objects.get(getattr(part, 'high', '') or '')
    tmp = None
    if hi is not None:
        # the sculpt where the piece sat when it was cut (its joint's place
        # in the reference pose); a mirrored piece bakes from a mirrored copy
        ob.matrix_world = C @ part.frame @ Ci
        if getattr(part, 'mirror', False):
            tmp = hi.copy()
            tmp.data = hi.data.copy()
            tmp.data.transform(Matrix.Diagonal((1, -1, 1, 1)))
            tmp.data.flip_normals()
            sc.collection.objects.link(tmp)
            hi = tmp
    hidden = []
    for o in sc.objects:
        if o not in (ob, hi) and not o.hide_render:
            o.hide_render = True
            hidden.append(o)
    if hi is not None:
        hi.hide_render = False
        hi.hide_viewport = False
    for o in vl.objects:
        o.select_set(False)
    vl.objects.active = ob
    ob.select_set(True)
    if hi is not None:
        hi.select_set(True)
    sel = hi is not None
    kw = dict(use_selected_to_active=sel, uv_layer='UV1', margin=6)
    if sel:
        kw.update(cage_extrusion=getattr(part, 'cage', 0.35), max_ray_distance=getattr(part, 'ray', 1.2))
    # the normal map: what the full sculpt's surface does over the piece
    nimg = _image(f'n_{ob.name}', size, (0.5, 0.5, 1, 1))
    if sel:
        _target(ob, nimg)
        bpy.ops.object.bake(type='NORMAL', normal_space='TANGENT', **kw)
    normal = _pixels(nimg)[..., :3].copy()
    normal[:3, :3] = (0.5, 0.5, 1.0)  # (the caps' texel)
    # the tint: ambient occlusion, lifted so creases darken but never go black
    timg = _image(f't_{ob.name}', size)
    _target(ob, timg)
    bpy.ops.object.bake(type='AO', **kw)
    ao = _pixels(timg)[..., 0]
    tint = 0.5 + 0.5 * np.clip(ao, 0, 1)
    tint[:3, :3] = 1.0
    if getattr(part, 'wear', False):
        # guns and items: G the worn edges (where the high mesh's rounded
        # edges turn: a bevel node's normal against the true one), B open
        # surface vs cavity (a short-range occlusion); render/beastskin.js
        # wears paint off the edges and keeps grime in the cavities
        edge = _emit_bake(ob, timg, 'edge', kw)
        cav = _emit_bake(ob, timg, 'cavity', kw)
        tint = np.stack([tint, edge, cav], -1)
        tint[:3, :3] = (1.0, 0.0, 1.0)
    for o in hidden:
        o.hide_render = False
    if hi is not None:
        hi.hide_render = hi.hide_viewport = True
    if tmp is not None:
        me = tmp.data
        bpy.data.objects.remove(tmp, do_unlink=True)
        bpy.data.meshes.remove(me)
    ob.matrix_world = Matrix.Identity(4)
    for mat in ob.data.materials:
        node = mat.node_tree.nodes.get('bake_target')
        if node:
            mat.node_tree.nodes.remove(node)
    bpy.data.images.remove(nimg)
    bpy.data.images.remove(timg)
    return normal, tint


def _emit_bake(ob, img, kind, kw):
    """an EMIT bake of a mask the region materials compute for a moment"""
    saved = []
    for mat in ob.data.materials:
        nt = mat.node_tree
        out = next(n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL')
        old = out.inputs['Surface'].links[0].from_socket if out.inputs['Surface'].links else None
        em = nt.nodes.new('ShaderNodeEmission')
        made = [em]
        if kind == 'edge':
            bev = nt.nodes.new('ShaderNodeBevel')
            bev.samples = 8
            bev.inputs['Radius'].default_value = 0.14
            geo = nt.nodes.new('ShaderNodeNewGeometry')
            dot = nt.nodes.new('ShaderNodeVectorMath')
            dot.operation = 'DOT_PRODUCT'
            m = nt.nodes.new('ShaderNodeMath')
            m.operation = 'MULTIPLY_ADD'
            m.inputs[1].default_value = -9.0
            m.inputs[2].default_value = 9.0
            m.use_clamp = True
            nt.links.new(bev.outputs['Normal'], dot.inputs[0])
            nt.links.new(geo.outputs['True Normal'], dot.inputs[1])
            nt.links.new(dot.outputs['Value'], m.inputs[0])  # (1 - dot) * 9
            nt.links.new(m.outputs[0], em.inputs['Color'])
            made += [bev, geo, dot, m]
        else:
            ao = nt.nodes.new('ShaderNodeAmbientOcclusion')
            ao.samples = 16
            ao.inputs['Distance'].default_value = 0.6
            nt.links.new(ao.outputs['AO'], em.inputs['Color'])
            made += [ao]
        nt.links.new(em.outputs[0], out.inputs['Surface'])
        saved.append((mat, out, old, made))
    bpy.ops.object.bake(type='EMIT', **kw)
    res = _pixels(img)[..., 0].copy()
    for mat, out, old, made in saved:
        nt = mat.node_tree
        for n in made:
            nt.nodes.remove(n)
        if old is not None:
            nt.links.new(old, out.inputs['Surface'])
    return np.clip(res, 0, 1)


def save_png(arr, path, grey=False):
    """arr: rows bottom-up (Blender's), floats 0..1"""
    h, w = arr.shape[:2]
    img = bpy.data.images.new('save_tmp', w, h, alpha=False)
    img.colorspace_settings.name = 'Non-Color'
    rgba = np.ones((h, w, 4), np.float32)
    if grey:
        rgba[..., 0] = rgba[..., 1] = rgba[..., 2] = arr
    else:
        rgba[..., :3] = arr
    img.pixels.foreach_set(rgba.ravel())
    img.filepath_raw = path
    img.file_format = 'PNG'
    img.save()
    bpy.data.images.remove(img)


def load_png(path, grey=False):
    img = bpy.data.images.load(path)
    img.colorspace_settings.name = 'Non-Color'
    a = _pixels(img)
    bpy.data.images.remove(img)
    return a[..., 0].copy() if grey else a[..., :3].copy()


def textures(objs, parts, art):
    """the per-piece maps: from art/ if they are there and still fit (or
    were edited), else baked and written there"""
    os.makedirs(art, exist_ok=True)
    mpath = os.path.join(art, 'manifest.json')
    man = json.load(open(mpath)) if os.path.exists(mpath) else {}
    _setup_cycles()
    maps, baked, kept = {}, 0, []
    for name, ob in objs.items():
        size = tex_size(ob)
        gh = f'{geo_hash(ob)}:{size}' + (':wear1' if getattr(parts[name], 'wear', False) else '')
        paths = {k: os.path.join(art, f'{name}.{k}.png') for k in ('normal', 'tint')}
        rec = man.get(name, {})
        ok = {}
        for k, p in paths.items():
            if not os.path.exists(p):
                continue
            edited = rec.get(k) != file_hash(p)
            if edited:
                ok[k] = True
                if rec.get('geo') != gh:
                    kept.append(name)
            elif rec.get('geo') == gh:
                ok[k] = True
        if len(ok) < 2:
            normal, tint = bake_piece(ob, parts[name], size)
            baked += 1
            if 'normal' not in ok:
                save_png(normal, paths['normal'])
            if 'tint' not in ok:
                save_png(tint, paths['tint'], grey=tint.ndim == 2)
            rec = {**rec, 'geo': gh}
            for k in ('normal', 'tint'):
                if k not in ok:
                    rec[k] = file_hash(paths[k])
            man[name] = rec
        maps[name] = (load_png(paths['normal']), load_png(paths['tint']))
    json.dump(man, open(mpath, 'w'), indent=1, sort_keys=True)
    if kept:
        print('beastparts: edited maps kept though the shape changed:', ', '.join(sorted(set(kept))))
    print(f'beastparts: baked {baked} pieces, {len(objs) - baked} from art/')
    return maps


# ------------------------------------------------------------------ atlas
def pack(objs, maps, sizes=(2048, 4096)):
    """shelf-pack every piece's maps into one square atlas (rows bottom-up,
    like Blender's images and UVs) and move each piece's UV1 into its rect"""
    items = sorted(objs, key=lambda n: (-maps[n][1].shape[0], n))
    for A in sizes:
        x = y = shelf = 0
        rects = {}
        for n in items:
            s = maps[n][1].shape[0]
            if x + s > A:
                x, y, shelf = 0, y + shelf, 0
            if y + s > A:
                break
            rects[n] = (x, y, s)
            x += s
            shelf = max(shelf, s)
        if len(rects) == len(items):
            break
    normal = np.zeros((A, A, 3), np.float32)
    normal[...] = (0.5, 0.5, 1.0)
    tint = np.ones((A, A, 3), np.float32)
    tint[..., 1] = 0.0  # (no wear, open surface)
    for n, (x, y, s) in rects.items():
        normal[y:y + s, x:x + s] = maps[n][0]
        tint[y:y + s, x:x + s] = maps[n][1]
        uv = objs[n].data.uv_layers['UV1']
        a = np.empty(len(uv.data) * 2, np.float32)
        uv.data.foreach_get('uv', a)
        a = a.reshape(-1, 2)
        a[:, 0] = (x + np.clip(a[:, 0], 0, 1) * s) / A
        a[:, 1] = (y + np.clip(a[:, 1], 0, 1) * s) / A
        uv.data.foreach_set('uv', a.ravel())
    return normal, tint, A


def save_atlas(arr, path, grey=False, quality=90):
    """the game's copy: WebP (lossy, small)"""
    h, w = arr.shape[:2]
    img = bpy.data.images.new('atlas_tmp', w, h, alpha=False)
    img.colorspace_settings.name = 'Non-Color'
    rgba = np.ones((h, w, 4), np.float32)
    if grey:
        rgba[..., 0] = rgba[..., 1] = rgba[..., 2] = arr
    else:
        rgba[..., :3] = arr
    img.pixels.foreach_set(rgba.ravel())
    sc = bpy.context.scene
    st = sc.render.image_settings
    st.file_format = 'WEBP'
    st.color_mode = 'RGB'  # (WebP has no grey-only mode)
    st.quality = quality
    img.save_render(path, scene=sc)
    bpy.data.images.remove(img)


# ------------------------------------------------------------------ export
def split(ob, col):
    """the piece's region objects for the GLB: name.region"""
    regions = json.loads(ob['regions'])
    out = []
    for i, r in enumerate(regions):
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        rl = bm.faces.layers.int.get('region')
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if f[rl] != i], context='FACES')
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
        if not bm.faces:
            bm.free()
            continue
        me = bpy.data.meshes.new(f'{ob.name}.{r}')
        bm.to_mesh(me)
        bm.free()
        o = bpy.data.objects.new(f'{ob.name}.{r}', me)
        col.objects.link(o)
        out.append(o)
    return out
