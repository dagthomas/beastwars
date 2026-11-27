# Sculpting with metaballs: a body is a set of soft "muscles" (balls,
# ellipsoids, capsules) in the game's frame, melted into one surface,
# remeshed evenly and decimated to a faceted low-poly mesh. The mesh is
# then cut into rigid pieces by the nearest bone and each piece moved into
# its joint's frame (lib.Part, game coordinates) with cylindrical UVs
# around the bone.

import math
import bpy
import bmesh
from mathutils import Vector, Matrix, Quaternion

from lib import Part, bl, gm

TAU = math.tau
K = 0.574
HIGH = []  # the full-resolution sculpts (baked from, then cleared)


class Blob:
    def __init__(self, name, resolution=0.45, threshold=0.6):
        self.mb = bpy.data.metaballs.new(name)
        self.mb.resolution = resolution
        self.mb.render_resolution = resolution
        self.mb.threshold = threshold
        self.ob = bpy.data.objects.new(name, self.mb)
        bpy.context.scene.collection.objects.link(self.ob)

    # (sizes are the surface's: at stiffness 2 and threshold 0.6 a lone
    # element's surface sits at K times its radius)
    def ball(self, c, R, stiff=2.0, neg=False):
        e = self.mb.elements.new(type='BALL')
        e.co = bl(c)
        e.radius = R / K
        e.stiffness = stiff
        e.use_negative = neg
        return e

    def ellipsoid(self, c, size, stiff=2.0, rot=None, neg=False):
        """size: the surface's half extents (x fwd, y up, z side), game axes;
        rot: a game-space (axis, angle) turn"""
        e = self.mb.elements.new(type='ELLIPSOID')
        e.co = bl(c)
        e.radius = 1.0 / K
        # game (x, y, z) -> Blender (x, -z, y): sizes along Blender axes
        e.size_x, e.size_y, e.size_z = size[0], size[2], size[1]
        e.stiffness = stiff
        e.use_negative = neg
        if rot:
            ax, ang = rot
            e.rotation = Quaternion(bl(ax), ang)
        return e

    def capsule(self, a, b, R, stiff=2.0):
        """a capsule from game point a to b, surface radius R"""
        A, B = bl(a), bl(b)
        d = B - A
        e = self.mb.elements.new(type='CAPSULE')
        e.co = (A + B) / 2
        e.radius = R / K
        e.size_x = d.length / 2
        e.stiffness = stiff
        e.rotation = Vector((1, 0, 0)).rotation_difference(d.normalized()) if d.length > 1e-6 else Quaternion()
        return e

    def realize(self, faces=3000, voxel=0.45, smooth=1):
        """metaball -> mesh object (Blender coords), remeshed and decimated"""
        dg = bpy.context.evaluated_depsgraph_get()
        ev = self.ob.evaluated_get(dg)
        me = bpy.data.meshes.new_from_object(ev)
        self.ob_name = self.ob.name
        ob = bpy.data.objects.new(self.ob.name + '_mesh', me)
        bpy.context.scene.collection.objects.link(ob)
        bpy.data.objects.remove(self.ob, do_unlink=True)
        bpy.data.metaballs.remove(self.mb)
        rm = ob.modifiers.new('remesh', 'REMESH')
        rm.mode = 'VOXEL'
        rm.voxel_size = voxel
        if smooth:
            sm = ob.modifiers.new('smooth', 'SMOOTH')
            sm.iterations = smooth
            sm.factor = 0.5
        dg = bpy.context.evaluated_depsgraph_get()
        # the full-resolution sculpt stays (hidden) for the normal-map bake
        hi = bpy.data.objects.new(self.ob_name + '_high', bpy.data.meshes.new_from_object(ob.evaluated_get(dg)))
        bpy.context.scene.collection.objects.link(hi)
        hi.hide_render = hi.hide_viewport = True
        HIGH.append(hi)
        dc = ob.modifiers.new('decimate', 'DECIMATE')
        dc.decimate_type = 'COLLAPSE'
        dg = bpy.context.evaluated_depsgraph_get()
        n0 = len(ob.evaluated_get(dg).data.polygons)
        # (faces: triangles; the remesh is quads, two triangles each)
        dc.ratio = min(1.0, faces / max(1, 2 * n0))
        dg = bpy.context.evaluated_depsgraph_get()
        me2 = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
        old = ob.data
        ob.modifiers.clear()
        ob.data = me2
        bpy.data.meshes.remove(old)
        ob['high'] = hi.name
        return ob


def mesh_tris(ob):
    """the object's faces as game-space polygons, and its smooth vertex
    normals (game space)"""
    me = ob.data
    M = ob.matrix_world
    N = M.to_3x3()
    verts = [gm(M @ v.co) for v in me.vertices]
    normals = [gm((N @ v.normal).normalized()) for v in me.vertices]
    return verts, [list(p.vertices) for p in me.polygons], normals


def seg_dist(p, a, b):
    ab = (b[0] - a[0], b[1] - a[1], b[2] - a[2])
    ap = (p[0] - a[0], p[1] - a[1], p[2] - a[2])
    L2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2
    t = 0.0 if L2 < 1e-9 else max(0.0, min(1.0, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / L2))
    q = (a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t)
    return math.dist(p, q), t


class Bone:
    """a piece's bone: a segment (game coords, reference pose) whose faces
    nearest it become the piece; frame: the joint's world matrix (game
    coords) the piece is stored relative to; bias: subtracted from the
    distance (thick parts claim more)"""

    def __init__(self, name, a, b, frame, bias=0.0, region=None, clip=None, radius=None, uv=None):
        self.name, self.a, self.b, self.frame, self.bias = name, a, b, frame, bias
        self.uv = uv          # (a, b): the pattern's axis, if not the bone's
        self.region = region  # (local point) -> region
        self.clip = clip      # (world point) -> False: never this bone
        self.radius = radius  # only faces this close to the segment


def adjacency(faces):
    """edge-neighbour lists per face"""
    by_edge = {}
    for fi, f in enumerate(faces):
        for i in range(len(f)):
            e = (min(f[i], f[i - 1]), max(f[i], f[i - 1]))
            by_edge.setdefault(e, []).append(fi)
    nb = [[] for _ in faces]
    for fs in by_edge.values():
        for a in fs:
            for b in fs:
                if a != b:
                    nb[a].append(b)
    return nb


def cut(ob, bones, uv_len=None):
    """split the mesh by nearest bone -> {name: Part in the bone's frame}.
    The labels are then cleaned up: smoothed over neighbouring faces, and
    each bone keeps only its biggest connected piece (stray islands join
    the piece around them), so nothing flies off when the joint turns."""
    verts, faces, normals = mesh_tris(ob)
    cents = [tuple(sum(verts[i][k] for i in f) / len(f) for k in range(3)) for f in faces]
    label = []
    for c in cents:
        best, bd = 0, 1e9
        for bi, b in enumerate(bones):
            if b.clip and not b.clip(c):
                continue
            d, _ = seg_dist(c, b.a, b.b)
            if b.radius and d > b.radius:
                continue
            d -= b.bias
            if d < bd:
                best, bd = bi, d
        label.append(best)
    nb = adjacency(faces)

    def ok(bi, fi):
        b = bones[bi]
        return not b.clip or b.clip(cents[fi])
    for _ in range(3):
        nxt = list(label)
        for fi, ns in enumerate(nb):
            if not ns:
                continue
            counts = {}
            for n in ns:
                counts[label[n]] = counts.get(label[n], 0) + 1
            top = max(counts, key=counts.get)
            if top != label[fi] and counts[top] >= 2 and ok(top, fi):
                nxt[fi] = top
        label = nxt
    for _ in range(4):
        changed = False
        seen = [False] * len(faces)
        comps = {}
        for fi in range(len(faces)):
            if seen[fi]:
                continue
            stack, comp = [fi], []
            seen[fi] = True
            while stack:
                f = stack.pop()
                comp.append(f)
                for n in nb[f]:
                    if not seen[n] and label[n] == label[fi]:
                        seen[n] = True
                        stack.append(n)
            comps.setdefault(label[fi], []).append(comp)
        for lb, cs in comps.items():
            cs.sort(key=len, reverse=True)
            for comp in cs[1:]:
                counts = {}
                for f in comp:
                    for n in nb[f]:
                        if label[n] != lb:
                            counts[label[n]] = counts.get(label[n], 0) + 1
                for to in sorted(counts, key=counts.get, reverse=True):
                    if all(ok(to, f) for f in comp):
                        for f in comp:
                            label[f] = to
                        changed = True
                        break
        if not changed:
            break
    groups = {b.name: [] for b in bones}
    for fi, f in enumerate(faces):
        groups[bones[label[fi]].name].append(f)
    out = {}
    for b in bones:
        fs = groups[b.name]
        if not fs:
            continue
        inv = b.frame.inverted()
        used = sorted({i for f in fs for i in f})
        remap = {o: n for n, o in enumerate(used)}
        p = Part()
        p.v = [tuple(inv @ Vector(verts[i])) for i in used]
        R = inv.to_3x3()
        p.n = [tuple((R @ Vector(normals[i])).normalized()) for i in used]
        # the bone's axis in its own frame, for the UVs
        ua, ub = b.uv or (b.a, b.b)
        la, lb = inv @ Vector(ua), inv @ Vector(ub)
        axis = (lb - la)
        L = axis.length or 1.0
        axis = axis.normalized() if axis.length > 1e-6 else Vector((0, -1, 0))
        ref = Vector((1, 0, 0)) if abs(axis.x) < 0.9 else Vector((0, 0, 1))
        e1 = (ref - axis * ref.dot(axis)).normalized()
        e2 = axis.cross(e1)
        for f in fs:
            q = [remap[i] for i in f]
            uv = []
            for i in q:
                d = Vector(p.v[i]) - la
                u = (math.atan2(d.dot(e2), d.dot(e1)) / TAU) % 1.0
                v = d.dot(axis) / (uv_len or L)
                uv.append([u, v])
            # a face across the seam: keep its u's together
            us = [t[0] for t in uv]
            if max(us) - min(us) > 0.5:
                for t in uv:
                    if t[0] < 0.5:
                        t[0] += 1.0
            c = tuple(sum(p.v[i][k] for i in q) / len(q) for k in range(3))
            reg = (b.region(c) if b.region else None) or 'fur'
            p.f.append((q, [tuple(t) for t in uv], reg))
        if 'high' in ob:
            p.high, p.frame = ob['high'], b.frame  # (for the normal-map bake)
        out[b.name] = p
    return out


def bisect(ob, y):
    """cut the mesh along the horizontal plane at game height y (an exact
    edge loop there, so pieces split by height part along a straight seam)"""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
    bmesh.ops.bisect_plane(bm, geom=geom, plane_co=(0, 0, y), plane_no=(0, 0, 1))
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bm.to_mesh(ob.data)
    bm.free()


def remove(ob):
    me = ob.data
    bpy.data.objects.remove(ob, do_unlink=True)
    if me and me.users == 0:
        bpy.data.meshes.remove(me)


def close_holes(p, region='cap'):
    """cap every open boundary loop of a Part with a fan to its centre
    (the cut seams of the trunk: a bending spine shows the cap, not the
    hollow inside)"""
    edges = set()
    for q, _, _ in p.f:
        for i in range(len(q)):
            edges.add((q[i - 1], q[i]))
    nxt = {}
    for a, b in edges:
        if (b, a) not in edges:
            nxt[a] = b  # a boundary edge, as its face runs it
    seen = set()
    for start in list(nxt):
        if start in seen:
            continue
        loop, v = [], start
        while v not in seen and v in nxt:
            seen.add(v)
            loop.append(v)
            v = nxt[v]
        if len(loop) < 3:
            continue
        c = tuple(sum(p.v[i][k] for i in loop) / len(loop) for k in range(3))
        ci = p.add_v(c)
        for i in range(len(loop)):
            a, b = loop[i], loop[(i + 1) % len(loop)]
            # (the cap runs the edge the other way: it faces out of the cut)
            p.f.append(([b, a, ci], [(0.5, 0.5)] * 3, region))
    return p


def clear_highs():
    for hi in HIGH:
        if hi.name in bpy.data.objects:
            me = hi.data
            bpy.data.objects.remove(hi, do_unlink=True)
            if me.users == 0:
                bpy.data.meshes.remove(me)
    HIGH.clear()
