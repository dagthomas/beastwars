# Beast parts: modelling helpers (Blender Python).
#
# Every part is authored in the game's joint frame: X forward, Y up, Z to
# the side (render/models.js `inner`), in model units. Blender is Z-up, so
# points go in through bl() and the glTF exporter's Y-up conversion turns
# them back into game coordinates exactly.
#
# The forms are lofts: rings of superellipse cross-sections joined into
# quads, capped with fans. That keeps them low poly with clean topology
# and gives every loft cylindrical UVs (u around, v along), the layout the
# game's fur textures and stripe patterns are painted for (the procedural
# lathes use the same one).

import math
import os
import subprocess
import bmesh
import bpy
from mathutils import Vector

TAU = math.tau


def bl(p):
    """game (x fwd, y up, z side) -> Blender (x, -z, y)"""
    return Vector((p[0], -p[2], p[1]))


def gm(v):
    """Blender -> game"""
    return (v.x, v.z, -v.y)


def lerp(a, b, t):
    return a + (b - a) * t


def smooth(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def keys(pts):
    """piecewise smooth interpolation over [(t, value), ...]"""
    def f(t):
        if t <= pts[0][0]:
            return pts[0][1]
        for (t0, v0), (t1, v1) in zip(pts, pts[1:]):
            if t <= t1:
                return lerp(v0, v1, smooth((t - t0) / (t1 - t0)))
        return pts[-1][1]
    return f


def supershape(theta, n):
    """a superellipse's unit point at angle theta (n=2 ellipse, larger: boxier)"""
    c, s = math.cos(theta), math.sin(theta)
    e = 2.0 / n
    return (math.copysign(abs(c) ** e, c), math.copysign(abs(s) ** e, s))


def ring(center, u, v, ru, rv, sides, n=2.4, bulge=None):
    """A cross-section: sides points around center in the plane (u, v),
    radius ru along u and rv along v; bulge(theta) -> radius multiplier.
    theta 0 points along +u, pi/2 along +v."""
    cx, cy, cz = center
    out = []
    for k in range(sides):
        th = TAU * k / sides
        a, b = supershape(th, n)
        m = bulge(th) if bulge else 1.0
        out.append((cx + (u[0] * a * ru + v[0] * b * rv) * m,
                    cy + (u[1] * a * ru + v[1] * b * rv) * m,
                    cz + (u[2] * a * ru + v[2] * b * rv) * m))
    return out


class Part:
    """A mesh under construction, in game coordinates: verts, quads / tris,
    a per-face uv list and a per-face region name."""

    def __init__(self):
        self.v = []
        self.f = []   # (indices, uvs, region)

    def add_v(self, p):
        self.v.append(tuple(p))
        return len(self.v) - 1

    def loft(self, rings, region='fur', cap0=True, cap1=True, v0=0.0, v1=1.0, regions=None):
        """join rings (each a list of points, same count) into a tube;
        regions(face_center, ring_index, side_index) -> region overrides"""
        n = len(rings[0])
        idx = [[self.add_v(p) for p in r] for r in rings]
        # v by arc length through the ring centres
        cents = [tuple(sum(p[i] for p in r) / n for i in range(3)) for r in rings]
        acc = [0.0]
        for a, b in zip(cents, cents[1:]):
            acc.append(acc[-1] + math.dist(a, b))
        tot = acc[-1] or 1.0
        vs = [lerp(v0, v1, a / tot) for a in acc]
        for i in range(len(rings) - 1):
            for k in range(n):
                k2 = (k + 1) % n
                q = [idx[i][k], idx[i][k2], idx[i + 1][k2], idx[i + 1][k]]
                uv = [(k / n, vs[i]), ((k + 1) / n, vs[i]), ((k + 1) / n, vs[i + 1]), (k / n, vs[i + 1])]
                reg = region
                if regions:
                    c = tuple(sum(self.v[j][a] for j in q) / 4 for a in range(3))
                    reg = regions(c, i, k) or region
                self.f.append((q, uv, reg))
        for ci, (cap, ring_i) in enumerate(((cap0, 0), (cap1, len(rings) - 1))):
            if not cap:
                continue
            c = cents[ring_i]
            if callable(cap):
                c = cap(c)
            ctr = self.add_v(c)
            r = idx[ring_i]
            for k in range(n):
                k2 = (k + 1) % n
                tri = [r[k], r[k2], ctr] if ci == 0 else [r[k2], r[k], ctr]
                vv = vs[ring_i]
                uv = [(k / n, vv), ((k + 1) / n, vv), ((k + 0.5) / n, vv)]
                reg = region
                if regions:
                    cc = tuple(sum(self.v[j][a] for j in tri) / 3 for a in range(3))
                    reg = regions(cc, ring_i, k) or region
                self.f.append((tri, uv, reg))
        return self

    def merge(self, other):
        off = len(self.v)
        self.v += other.v
        self.f += [([i + off for i in q], uv, r) for q, uv, r in other.f]
        return self

    def transform(self, fn):
        self.v = [tuple(fn(p)) for p in self.v]
        return self

    def mirrored(self):
        """the other side: z flipped, faces turned back out"""
        p = Part()
        p.v = [(x, y, -z) for x, y, z in self.v]
        p.f = [(list(reversed(q)), list(reversed(uv)), r) for q, uv, r in self.f]
        if getattr(self, 'high', None):
            p.high, p.frame, p.mirror = self.high, self.frame, True
        if getattr(self, 'n', None):
            p.n = [(x, y, -z) for x, y, z in self.n]
        return p

    def recolor(self, fn):
        """fn(face_center, region) -> region"""
        out = []
        for q, uv, r in self.f:
            c = tuple(sum(self.v[j][a] for j in q) / len(q) for a in range(3))
            out.append((q, uv, fn(c, r) or r))
        self.f = out
        return self


def tube(path, radii, sides=8, n=2.2, region='fur', bulge=None, up=(0, 0, 1), squash=1.0, **kw):
    """a loft along a polyline path; radii per point (number, or (r_u, r_v)
    with u across the path in the plane with `up` and v along `up`)"""
    rings = []
    for i, p in enumerate(path):
        a = path[max(0, i - 1)]
        b = path[min(len(path) - 1, i + 1)]
        t = Vector(b) - Vector(a)
        t = t.normalized() if t.length > 1e-9 else Vector((0, 1, 0))
        upv = Vector(up)
        if abs(t.dot(upv)) > 0.95:
            upv = Vector((1, 0, 0)) if abs(t.x) < 0.9 else Vector((0, 1, 0))
        u = t.cross(upv).normalized()
        v = u.cross(t).normalized()
        r = radii[i]
        ru, rv = (r, r * squash) if not isinstance(r, tuple) else r
        bl_ = (lambda th, i=i: bulge(th, i)) if bulge else None
        rings.append(ring(p, tuple(u), tuple(v), ru, rv, sides, n, bl_))
    return Part().loft(rings, region=region, **kw)


def column(y0, y1, prof, sides=10, n=2.4, steps=8, cx=0.0, cz=0.0, bulge=None, region='fur', fwd=None, **kw):
    """a vertical loft (trunk, limb) from y0 to y1: prof(t) -> (rx forward,
    rz side); fwd(t) -> centre x offset; bulge(theta, t) -> multiplier.
    theta 0 points forward (+x), pi/2 to +z."""
    rings = []
    for i in range(steps + 1):
        t = i / steps
        y = lerp(y0, y1, t)
        rx, rz = prof(t)
        ox = fwd(t) if fwd else 0.0
        b = (lambda th, t=t: bulge(th, t)) if bulge else None
        rings.append(ring((cx + ox, y, cz), (1, 0, 0), (0, 0, 1), rx, rz, sides, n, b))
    # rings run bottom -> top when y0 < y1; faces must point out
    if y1 > y0:
        rings = [list(reversed(r)) for r in rings]
    return Part().loft(rings, region=region, **kw)


def box(c, s, region='fur', rot=None):
    """an axis-aligned block (sx, sy, sz) at c; rot(p) optional transform"""
    x, y, z = c
    hx, hy, hz = s[0] / 2, s[1] / 2, s[2] / 2
    p = Part()
    pts = [(x + a * hx, y + b * hy, z + d * hz) for a in (-1, 1) for b in (-1, 1) for d in (-1, 1)]
    if rot:
        pts = [rot(q) for q in pts]
    ids = [p.add_v(q) for q in pts]
    # (a, b, d) bits: index = a*4 + b*2 + d
    faces = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    for fc in faces:
        p.f.append(([ids[i] for i in fc], [(0, 0), (1, 0), (1, 1), (0, 1)], region))
    return p


# ---- Blender side

TILE = 6.0  # model units per tile of the detail normal maps


def metric_uv(part):
    """per-vertex (angle, height) around the part's long axis (PCA), in
    TILE units, the angle wrapping a whole number of tiles: the detail maps
    keep one density from a fingertip to a trunk"""
    import numpy as np
    P = np.array(part.v, dtype=np.float64)
    if len(P) < 3:
        return None
    m = P.mean(0)
    w, V = np.linalg.eigh(np.cov((P - m).T))
    ax = V[:, 2]
    ref = np.array([1.0, 0, 0]) if abs(ax[0]) < 0.9 else np.array([0, 0, 1.0])
    e1 = ref - ax * ref.dot(ax)
    e1 /= np.linalg.norm(e1)
    e2 = np.cross(ax, e1)
    d = P - m
    a, b = d @ e1, d @ e2
    r = np.sqrt(a * a + b * b).mean()
    nu = max(1, round(TAU * r / TILE))
    u = (np.arctan2(b, a) / TAU % 1.0) * nu
    v = (d @ ax) / TILE
    return u, v, nu


def to_objects(part, name, collection):
    """one Blender object per region: name.region. The whole part's faces
    are turned outward first (closed lofts tell inside from out), then
    split by region."""
    regions = sorted({r for _, _, r in part.f})
    rid = {r: i for i, r in enumerate(regions)}
    bm = bmesh.new()
    verts = [bm.verts.new(bl(p)) for p in part.v]
    uvl = bm.loops.layers.uv.new('UVMap')
    uv1 = bm.loops.layers.uv.new('UV1')
    mu = metric_uv(part)
    rl = bm.faces.layers.int.new('region')
    for q, uv, r in part.f:
        if len(set(q)) < 3:
            continue
        try:
            f = bm.faces.new([verts[i] for i in q])
        except ValueError:
            continue  # (a duplicate face)
        f[rl] = rid[r]
        for loop, t in zip(f.loops, uv):
            loop[uvl].uv = t
        if mu:
            us, vs, nu = mu
            uu = [us[i] for i in q]
            if max(uu) - min(uu) > nu / 2:  # (across the seam)
                uu = [x + nu if x < nu / 2 else x for x in uu]
            for loop, x, i in zip(f.loops, uu, q):
                loop[uv1].uv = (x, vs[i])
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    objs = []
    for region in regions:
        sub = bm.copy()
        rl2 = sub.faces.layers.int.get('region')
        bmesh.ops.delete(sub, geom=[f for f in sub.faces if f[rl2] != rid[region]], context='FACES')
        bmesh.ops.delete(sub, geom=[v for v in sub.verts if not v.link_faces], context='VERTS')
        if not sub.faces:
            sub.free()
            continue
        me = bpy.data.meshes.new(f'{name}.{region}')
        sub.normal_update()
        sub.to_mesh(me)
        sub.free()
        for poly in me.polygons:
            poly.use_smooth = True
        ob = bpy.data.objects.new(f'{name}.{region}', me)
        collection.objects.link(ob)
        objs.append(ob)
    bm.free()
    return objs


def fresh_collection(name):
    col = bpy.data.collections.get(name)
    if col:
        for ob in list(col.objects):
            me = ob.data
            bpy.data.objects.remove(ob, do_unlink=True)
            if me and me.users == 0:
                bpy.data.meshes.remove(me)
    else:
        col = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(col)
    return col


def export_glb(collection, path):
    # (three's GLTFLoader drops '.' from node names: '|' separates instead)
    for ob in collection.objects:
        ob.name = ob.name.replace('.', '|')
    bpy.ops.object.select_all(action='DESELECT')
    for ob in collection.objects:
        ob.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=path, export_format='GLB', use_selection=True, export_yup=True,
        export_apply=True, export_normals=True, export_texcoords=True,
        export_materials='EXPORT', export_animations=False, export_skins=False,  # (named regions: no textures in them)
        export_morph=False, export_cameras=False, export_lights=False,
    )
    pack_glb(path)


def pack_glb(path):
    # packed for the download (pack.mjs: 16-bit, meshopt-coded; beastparts.glb's
    # beast pieces split off into beastbody.glb); needs node and npm install
    subprocess.run(['node', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'pack.mjs'), path], check=True)
