# The guns, modelled in Blender (built with the beast parts: build.py).
#
# Each gun is built twice from the same calls: low (what the game draws:
# edges chamfered once, a few thousand triangles) and high (edges rounded in
# four steps, plus the fine detail: rivets, panel lines, grilles, knurling),
# and the high one bakes into the low one's normal map. Game frame: +x
# forward, y up, z to the side, the grip round the origin (render/weapons.js),
# the right hand just behind it, the left under the barrel at 0.38 x the
# muzzle's distance (at most 6.5).
#
# Parts: gun.<id>.body, and the moving parts render/weapons.js animates,
# each authored round its pivot (ANCHORS: the pivots, the muzzle, repeats).
# Regions are finishes (render/weapons.js FINISHES: colour, shine, glow).

import math
import os

import bmesh
import bpy
from mathutils import Matrix, Vector

TAU = math.tau
C = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))  # game -> Blender

FINISHES = ['gunmetal', 'dark', 'steel', 'panel', 'rubber', 'brass', 'bone', 'white', 'red', 'orange', 'yellow', 'slate',
            'armor', 'olive', 'bore', 'heat', 'glass', 'chrome',
            'glow_red', 'glow_orange', 'glow_lime', 'glow_blue', 'glow_green', 'glow_cyan', 'glow_white', 'sawglow', 'saweye', 'coil']
ANCHORS = {}


def finish_index(f):
    """a finish's material slot; items add their own colours as they go
    (g_<hex> a glow, p_<hex> a paint, x_<hex> tinted glass, l_<hex> a lit liquid)"""
    if f not in FINISHES:
        FINISHES.append(f)
    return FINISHES.index(f)


def V(*a):
    return Vector(a)


class Gun:
    """parts[part][level] -> bmesh (game coordinates)"""

    def __init__(self, gid):
        self.id = gid
        self.parts = {}
        self.part = 'body'
        self.pivot = Vector((0, 0, 0))

    def use(self, part, pivot=(0, 0, 0)):
        """author the next calls into a moving part, round its pivot"""
        self.part = part
        self.pivot = Vector(pivot)
        return self

    def _acc(self, level):
        d = self.parts.setdefault(self.part, {})
        if level not in d:
            d[level] = bmesh.new()
            d[level + '_pivot'] = self.pivot.copy()
        return d[level]

    def _put(self, make, finish, bevel, M, detail=False, low_seg=1, high_seg=4, angle=35):
        """make(bm) builds a unit primitive; M places it (game coords)"""
        if not detail:
            # (its surface, for the floating-parts check: check_connected)
            bm = bmesh.new()
            make(bm)
            bmesh.ops.transform(bm, matrix=M, verts=bm.verts)
            from mathutils.bvhtree import BVHTree
            self.trees = getattr(self, 'trees', [])
            self.trees.append((self.part, BVHTree.FromBMesh(bm, epsilon=0.08)))
            pts = [v.co.copy() for v in bm.verts]
            bm.free()
            lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
            hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
            self.boxes = getattr(self, 'boxes', [])
            self.boxes.append((self.part, lo, hi, getattr(self, 'label', '')))
        for level in (('high',) if detail else ('low', 'high')):
            bm = bmesh.new()
            make(bm)
            if bevel > 0:
                edges = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0) > math.radians(angle)]
                if edges:
                    bmesh.ops.bevel(bm, geom=edges, offset=bevel, offset_type='OFFSET', segments=low_seg if level == 'low' else high_seg,
                                    profile=0.5, affect='EDGES', clamp_overlap=True)
            bmesh.ops.transform(bm, matrix=Matrix.Translation(-self.pivot) @ M, verts=bm.verts)
            fi = finish_index(finish)
            for f in bm.faces:
                f.material_index = fi
            me = bpy.data.meshes.new('tmp')
            bm.to_mesh(me)
            bm.free()
            self._acc(level).from_mesh(me)
            bpy.data.meshes.remove(me)

    # ---- primitives (sizes in game units)
    def box(self, c, s, finish='gunmetal', bevel=0.25, rot=None, detail=False):
        def make(bm):
            bmesh.ops.create_cube(bm, size=1.0)
            bmesh.ops.scale(bm, vec=s, verts=bm.verts)  # (sized before the bevel rounds it)
        R = rot or Matrix.Identity(4)
        self._put(make, finish, min(bevel, min(s) * 0.45), Matrix.Translation(c) @ R, detail)

    def cyl(self, a, b, r, r2=None, finish='gunmetal', sides=16, bevel=0.15, detail=False, caps=True):
        a, b = Vector(a), Vector(b)
        d = b - a
        L = d.length

        def make(bm):
            bmesh.ops.create_cone(bm, cap_ends=caps, cap_tris=False, segments=sides, radius1=r, radius2=r if r2 is None else r2, depth=L)
        q = Vector((0, 0, 1)).rotation_difference(d.normalized()).to_matrix().to_4x4()
        self._put(make, finish, min(bevel, r * 0.4, L * 0.3), Matrix.Translation((a + b) / 2) @ q, detail)

    def xcyl(self, x0, x1, y, z, r, r2=None, **kw):
        self.cyl((x0, y, z), (x1, y, z), r, r2, **kw)

    def ring(self, c, axis, R, r, finish='steel', sides=24, tube=8, arc=1.0, detail=False):
        """a torus round axis (or an arc of one)"""
        def make(bm):
            vs = []
            n = max(3, int(sides * arc))
            closed = arc >= 0.999
            for i in range(n + (0 if closed else 1)):
                a = TAU * arc * i / n
                row = []
                for j in range(tube):
                    t = TAU * j / tube
                    rr = R + r * math.cos(t)
                    row.append(bm.verts.new((rr * math.cos(a), rr * math.sin(a), r * math.sin(t))))
                vs.append(row)
            m = len(vs)
            for i in range(m if closed else m - 1):
                for j in range(tube):
                    i2, j2 = (i + 1) % m, (j + 1) % tube
                    bm.faces.new((vs[i][j], vs[i2][j], vs[i2][j2], vs[i][j2]))
            if not closed:
                bm.faces.new(list(reversed(vs[0])))
                bm.faces.new(vs[-1])
        q = Vector((0, 0, 1)).rotation_difference(Vector(axis).normalized()).to_matrix().to_4x4()
        self._put(make, finish, 0, Matrix.Translation(c) @ q, detail)

    def tube(self, pts, r, finish='dark', sides=8, detail=False):
        """a hose / cable along points"""
        pts = [Vector(p) for p in pts]

        def make(bm):
            rings = []
            for i, p in enumerate(pts):
                t = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
                ref = Vector((0, 1, 0)) if abs(t.y) < 0.9 else Vector((1, 0, 0))
                u = t.cross(ref).normalized()
                v = t.cross(u)
                rings.append([bm.verts.new(p + (u * math.cos(TAU * k / sides) + v * math.sin(TAU * k / sides)) * r) for k in range(sides)])
            for i in range(len(rings) - 1):
                for k in range(sides):
                    k2 = (k + 1) % sides
                    bm.faces.new((rings[i][k], rings[i][k2], rings[i + 1][k2], rings[i + 1][k]))
            bm.faces.new(list(reversed(rings[0])))
            bm.faces.new(rings[-1])
        self._put(make, finish, 0, Matrix.Identity(4), detail)

    def sphere(self, c, r, finish='glow_green', sub=2, scale=(1, 1, 1), detail=False):
        def make(bm):
            bmesh.ops.create_icosphere(bm, subdivisions=sub, radius=r)
            bmesh.ops.scale(bm, vec=scale, verts=bm.verts)
        self._put(make, finish, 0, Matrix.Translation(c), detail)

    def cone(self, a, b, r, finish='steel', sides=8, detail=False):
        self.cyl(a, b, r, 0.02, finish=finish, sides=sides, bevel=0.05, detail=detail)

    def blob(self, elems, finish, faces=800, res=0.3):
        """a smooth sculpted form (sculpt.py metaballs, game coordinates):
        elems: ('ellipsoid', c, half) | ('ball', c, r) | ('capsule', a, b, r);
        the decimated mesh is the low one, the full one the high"""
        import sculpt
        b = sculpt.Blob('item_blob', resolution=res)
        for e in elems:
            getattr(b, e[0])(*e[1:])
        ob = b.realize(faces=faces, voxel=res)
        hi = bpy.data.objects[ob['high']]
        Ci = C.inverted()
        # (registered for the floating-parts check, as a primitive is)
        from mathutils.bvhtree import BVHTree
        cbm = bmesh.new()
        cbm.from_mesh(ob.data)
        bmesh.ops.transform(cbm, matrix=Ci @ ob.matrix_world, verts=cbm.verts)
        pts = [v.co.copy() for v in cbm.verts]
        self.trees = getattr(self, 'trees', [])
        self.trees.append((self.part, BVHTree.FromBMesh(cbm, epsilon=0.08)))
        self.boxes = getattr(self, 'boxes', [])
        self.boxes.append((self.part, Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts))),
                           Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts))), ''))
        cbm.free()
        for level, src in (('low', ob), ('high', hi)):
            bm = bmesh.new()
            bm.from_mesh(src.data)
            bmesh.ops.transform(bm, matrix=Matrix.Translation(-self.pivot) @ Ci @ src.matrix_world, verts=bm.verts)
            fi = finish_index(finish)
            for f in bm.faces:
                f.material_index = fi
                f.smooth = True
            me = bpy.data.meshes.new('tmp')
            bm.to_mesh(me)
            bm.free()
            self._acc(level).from_mesh(me)
            bpy.data.meshes.remove(me)
        sculpt.HIGH.remove(hi)
        for o in (ob, hi):
            m = o.data
            bpy.data.objects.remove(o, do_unlink=True)
            bpy.data.meshes.remove(m)

    def subd(self, make_cage, finish, low=1, high=3, crease=0.0):
        """a form modelled the clean way: a low cage (make_cage(bm) builds it,
        game coordinates), smoothed by a Subdivision Surface modifier: one
        level for the game, three for the bake; crease: how sharp the cage's
        edges stay (0 soft .. 1 hard)"""
        from mathutils.bvhtree import BVHTree
        cage = bmesh.new()
        make_cage(cage)
        bmesh.ops.recalc_face_normals(cage, faces=cage.faces)
        pts = [v.co.copy() for v in cage.verts]
        self.trees = getattr(self, 'trees', [])
        self.trees.append((self.part, BVHTree.FromBMesh(cage, epsilon=0.08)))
        self.boxes = getattr(self, 'boxes', [])
        self.boxes.append((self.part, Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts))),
                           Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts))), ''))
        bmesh.ops.transform(cage, matrix=C, verts=cage.verts)
        me = bpy.data.meshes.new('cage')
        cage.to_mesh(me)
        cage.free()
        if crease:
            attr = me.attributes.get('crease_edge') or me.attributes.new('crease_edge', 'FLOAT', 'EDGE')
            for i in range(len(me.edges)):
                attr.data[i].value = crease
        ob = bpy.data.objects.new('cage', me)
        bpy.context.scene.collection.objects.link(ob)
        mod = ob.modifiers.new('subd', 'SUBSURF')
        Ci = C.inverted()
        fi = finish_index(finish)
        for level, n in (('low', low), ('high', high)):
            mod.levels = n
            dg = bpy.context.evaluated_depsgraph_get()
            ev = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
            bm = bmesh.new()
            bm.from_mesh(ev)
            bmesh.ops.transform(bm, matrix=Matrix.Translation(-self.pivot) @ Ci, verts=bm.verts)
            for f in bm.faces:
                f.material_index = fi
                f.smooth = True
            tmp = bpy.data.meshes.new('tmp')
            bm.to_mesh(tmp)
            bm.free()
            self._acc(level).from_mesh(tmp)
            bpy.data.meshes.remove(tmp)
            bpy.data.meshes.remove(ev)
        bpy.data.objects.remove(ob, do_unlink=True)
        bpy.data.meshes.remove(me)

    # ---- details
    def rivets(self, pts, normal, r=0.22, finish='steel'):
        """small domed heads on a surface (the high mesh only: they bake)"""
        n = Vector(normal)
        for p in pts:
            p = Vector(p)
            self.cyl(p - n * 0.05, p + n * 0.16, r, r * 0.75, finish=finish, sides=8, bevel=0.06, detail=True)

    def grille(self, c, size, n, axis='x', finish='dark', depth=0.12):
        """a row of raised slats across a face (high: they bake as vents)"""
        cx, cy, cz = c
        for i in range(n):
            t = (i + 0.5) / n - 0.5
            if axis == 'x':
                self.box((cx + t * size[0], cy, cz), (size[0] / n * 0.45, size[1], depth), finish, bevel=0.03, detail=True)
            else:
                self.box((cx, cy + t * size[1], cz), (size[0], size[1] / n * 0.45, depth), finish, bevel=0.03, detail=True)

    def plate(self, c, s, finish, inset=0.08):
        """an armour plate: proud of the surface in the high mesh only"""
        self.box(c, s, finish, bevel=0.12, detail=True)

    def knurl(self, x0, x1, y, z, r, n=10, finish='rubber'):
        for i in range(n):
            x = x0 + (x1 - x0) * (i + 0.5) / n
            self.xcyl(x - 0.1, x + 0.1, y, z, r * 1.06, finish=finish, sides=14, bevel=0.03, detail=True)

    # ---- extruded outlines (hard-surface plates)
    def prism(self, pts, x0, depth, finish, bevel=0.3, hole=None, rot=None, at=(0, 0, 0)):
        """a plate: the outline pts [(y, z), ...] (counter-clockwise seen from
        +x) extruded from x0 to x0 + depth, its face towards +x; hole: an
        inner outline, which makes it a frame; rot / at: turned and placed"""
        def make(bm):
            def wall(loop):
                lo = [bm.verts.new((x0, y, z)) for y, z in loop]
                hi = [bm.verts.new((x0 + depth, y, z)) for y, z in loop]
                n = len(loop)
                for i in range(n):
                    j = (i + 1) % n
                    bm.faces.new((lo[i], lo[j], hi[j], hi[i]))
                return lo, hi
            lo, hi = wall(pts)
            if hole is None:
                bm.faces.new(hi)
                bm.faces.new(list(reversed(lo)))
            else:
                ilo, ihi = wall(list(reversed(hole)))
                # the frame's two faces between the outlines: a quad strip
                n = len(pts)
                for i in range(n):
                    j = (i + 1) % n
                    ii, jj = (n - i) % n, (n - j) % n
                    bm.faces.new((hi[i], hi[j], ihi[jj], ihi[ii]))
                    bm.faces.new((lo[j], lo[i], ilo[ii], ilo[jj]))
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        R = rot or Matrix.Identity(4)
        self._put(make, finish, bevel, Matrix.Translation(at) @ R)

    # ---- AAA hardware
    def mlok(self, x0, x1, y, z, side=1, h=0.5, finish='bore'):
        """a row of M-LOK slots on a side face at |z| (outward: side)"""
        n = max(1, int((x1 - x0) / 1.5))
        for i in range(n):
            x = x0 + (i + 0.5) * (x1 - x0) / n
            self.box((x, y, side * z), (0.95, h, 0.12), finish, bevel=0.04)

    def screws(self, pts, axis, r=0.28, finish='steel'):
        """screw heads you can see (low mesh: AAA hardware), a slot each"""
        a = Vector(axis)
        for p in pts:
            p = Vector(p)
            self.cyl(p - a * 0.05, p + a * 0.14, r, finish=finish, sides=8, bevel=0.05)
            self.box(tuple(p + a * 0.15), (r * 1.5 if abs(a.x) < 0.5 else 0.08, 0.08 if abs(a.y) < 0.5 else r * 1.5, r * 1.5 if abs(a.z) < 0.5 else 0.08), 'bore', bevel=0.0, detail=True)

    def port(self, x, y, z, side=1, length=3.2, h=1.4):
        """an ejection port: a dark recess with the bolt's steel face in it"""
        self.box((x, y, side * z), (length, h, 0.2), 'bore', bevel=0.05)
        self.box((x + 0.2, y, side * (z + 0.05)), (length * 0.55, h * 0.6, 0.18), 'steel', bevel=0.08)
        self.box((x - length * 0.35, y, side * (z + 0.1)), (0.4, h * 0.5, 0.25), 'steel', bevel=0.08)

    def charging(self, x, y, z, side=-1):
        """a charging handle on a side"""
        self.box((x, y, side * z), (1.2, 0.6, 0.6), 'dark', bevel=0.15)
        self.box((x - 0.2, y, side * (z + 0.7)), (0.8, 0.9, 0.9), 'steel', bevel=0.2)

    def swivel(self, c, axis=(0, 0, 1)):
        """a sling swivel loop"""
        self.ring(c, axis, 0.6, 0.15, 'steel', sides=12, tube=5)

    def scope_glass(self, x0, x1, y, r):
        """lenses at both ends of a scope tube, a tinted coat on them"""
        for x in (x0, x1):
            self.xcyl(x - 0.08, x + 0.08, y, 0, r * 0.82, finish='x_8ab0ff', sides=16, bevel=0)

    def brake_ports(self, x0, x1, y, r, n=3):
        for k in range(n):
            x = x0 + (k + 0.5) * (x1 - x0) / n
            for s in (-1, 1):
                self.box((x, y, s * r), (0.5, r * 0.8, 0.2), 'bore', bevel=0.05)

    # ---- assemblies the guns share
    def pistol_grip(self, x=0, finish='rubber', guard='dark'):
        """the right hand's grip: down and back from (x, -1)"""
        tilt = Matrix.Rotation(-0.28, 4, 'Z')
        self.box((x - 0.9, -3.4, 0), (2.2, 5.2, 2.0), finish, bevel=0.6, rot=tilt)
        for k in range(4):  # finger grooves
            self.box((x - 0.05 + k * 0.3, -2.3 - k * 1.05, 0), (0.5, 0.55, 2.1), finish, bevel=0.2, rot=tilt, detail=True)
        self.box((x - 1.6, -6.0, 0), (2.8, 0.6, 2.3), guard, bevel=0.2, rot=tilt)  # base plate
        # trigger guard loop and trigger
        self.ring((x + 1.3, -1.6, 0), (0, 0, 1), 1.1, 0.22, guard, sides=16, tube=6, arc=0.62)
        self.box((x + 1.1, -1.5, 0), (0.35, 1.2, 0.4), 'steel', bevel=0.1, rot=Matrix.Rotation(0.3, 4, 'Z'))

    def foregrip(self, x, y=-1.6, finish='rubber'):
        """the left hand's: under the barrel"""
        tilt = Matrix.Rotation(-0.12, 4, 'Z')
        self.box((x, y - 1.6, 0), (2.0, 4.0, 2.0), finish, bevel=0.55, rot=tilt)
        for k in range(3):
            self.box((x + 0.95, y - 0.7 - k * 1.0, 0), (0.35, 0.5, 2.05), finish, bevel=0.15, rot=tilt, detail=True)
        self.box((x - 0.2, y - 3.75, 0), (2.5, 0.5, 2.3), 'dark', bevel=0.15)

    def stock(self, x, length, finish='gunmetal', pad='rubber', h=3.6):
        """a skeleton stock back from x"""
        self.box((x - length * 0.5, 0.9, 0), (length, 1.1, 1.6), finish, bevel=0.35)
        self.box((x - length * 0.55, -1.2, 0), (length * 0.85, 0.9, 1.5), finish, bevel=0.3, rot=Matrix.Rotation(0.12, 4, 'Z'))
        self.box((x - length - 0.4, -0.3, 0), (1.2, h, 2.2), pad, bevel=0.45)
        self.grille((x - length - 1.0, -0.3, 0), (0.1, h * 0.8, 2.25), 6, axis='y', finish=pad)

    def rail(self, x, y, length, finish='dark'):
        self.box((x, y, 0), (length, 0.5, 1.8), finish, bevel=0.12)
        n = int(length / 0.9)
        for i in range(n):
            self.box((x - length / 2 + (i + 0.5) * length / n, y + 0.4, 0), (length / n * 0.55, 0.35, 1.9), finish, bevel=0.06)

    def red_dot(self, x, y, glow='glow_red'):
        self.box((x, y + 0.5, 0), (2.6, 0.6, 1.8), 'dark', bevel=0.15)
        self.ring((x + 0.4, y + 1.9, 0), (1, 0, 0), 1.1, 0.3, 'dark', sides=16, tube=6)
        self.xcyl(x + 0.3, x + 0.5, y + 1.9, 0, 0.85, finish='glass', sides=16, bevel=0)
        self.sphere((x + 0.45, y + 1.9, 0), 0.18, glow, sub=1)
        self.box((x - 0.2, y + 0.95, 0), (1.4, 0.7, 0.9), 'dark', bevel=0.12)


# ------------------------------------------------------------------ the guns
def chainsaw():
    g = Gun('gt')
    # engine block: rounded, a recoil-start disc on the left, red covers
    g.box((-1.6, 0.3, 0), (9, 5.6, 5), 'gunmetal', bevel=0.9)
    for s in (-1, 1):
        g.box((-1.6, 0.4, s * 2.55), (7.4, 3.6, 0.5), 'red', bevel=0.35)
        g.grille((-2.2, 0.5, s * 2.82), (4.6, 2.2, 0.1), 7, finish='dark')
        g.rivets([(-5.0, 1.9, s * 2.82), (1.8, 1.9, s * 2.82), (-5.0, -1.1, s * 2.82), (1.8, -1.1, s * 2.82)], (0, 0, s))
    g.cyl((-2.6, 0.6, -2.8), (-2.6, 0.6, -3.5), 2.0, finish='dark', sides=24, bevel=0.2)  # starter housing
    g.cyl((-2.6, 0.6, -3.5), (-2.6, 0.6, -3.9), 0.9, finish='steel', sides=16)
    for k in range(7):  # cooling fins
        g.box((-5.6 + k * 1.15, 3.55, 0), (0.42, 1.5, 4.4), 'dark', bevel=0.12)
    # muffler with a perforated heat shield, exhaust stub
    g.xcyl(-7.6, -4.4, -1.4, 2.3, 1.1, finish='steel', sides=16, bevel=0.3)
    for k in range(5):
        g.cyl((-7.1 + k * 0.6, -1.4, 3.35), (-7.1 + k * 0.6, -1.4, 3.5), 0.18, finish='bore', sides=8, detail=True)
    g.cyl((-7.6, -1.4, 2.3), (-8.6, -2.0, 2.3), 0.45, finish='bore', sides=10)
    # rear loop handle with trigger and throttle lockout
    g.tube([(-5.8, -1.6, 0), (-9.0, -1.8, 0), (-11.0, -0.6, 0), (-11.2, 1.6, 0), (-10.2, 2.9, 0), (-6.2, 2.9, 0)], 0.8, 'rubber', sides=10)
    g.knurl(-10.3, -7.0, 2.9, 0, 0.8, n=8)
    g.box((-7.6, -2.4, 0), (1.2, 1.2, 0.7), 'red', bevel=0.25)
    # front wrap handle and the chain brake guard
    g.ring((2.2, 0.8, 0), (1, 0, 0), 4.2, 0.55, 'rubber', sides=24, tube=8, arc=0.62)
    g.box((3.1, 2.8, 0), (0.7, 4.4, 4.8), 'red', bevel=0.25)
    # sprocket cover with bolts
    g.box((2.4, -1.9, 0), (2.8, 2.0, 5.6), 'dark', bevel=0.5)
    g.rivets([(2.4, -1.9, 2.82), (2.4, -1.9, -2.82)], (0, 0, 1))
    # guide bar: rounded steel blade, rivets, the glowing track, a nose sprocket
    g.box((13.6, -0.4, 0), (21.2, 3.2, 0.5), 'steel', bevel=0.2)  # (from inside the sprocket cover)
    g.cyl((24, -0.4, -0.25), (24, -0.4, 0.25), 1.6, finish='steel', sides=24, bevel=0.1)
    g.box((13.6, -0.4, 0), (18, 0.45, 0.62), 'sawglow', bevel=0.05)
    for x in (6, 9, 12):
        g.rivets([(x, 0.7, 0.3), (x, -1.5, 0.3)], (0, 0, 1), r=0.28)
    # glowing eye slits
    for x in (-3.2, -0.6):
        for s in (-1, 1):
            g.box((x, 1.6, s * 2.82), (1.6, 0.45, 0.2), 'saweye', bevel=0.05)
    # the chain's two links (render/weapons.js runs 40 round the bar)
    g.use('tooth')
    g.box((0, 0, 0), (1.0, 0.7, 0.5), 'chrome', bevel=0.1)
    g.cone((0.1, 0.3, 0), (0.6, 1.3, 0), 0.35, 'chrome', sides=4)
    g.use('raker')
    g.box((0, 0, 0), (1.0, 0.8, 0.55), 'red', bevel=0.12)
    ANCHORS['gt'] = dict(muzzle=[24, -0.4, 0], parts={'tooth': [0, 0, 0], 'raker': [0, 0, 0]})
    return g


def tusker():
    g = Gun('mg')
    # receiver: a rounded lower block, a narrower top, ribbed side plates
    g.box((0.5, -0.1, 0), (12, 3.6, 5.4), 'gunmetal', bevel=0.7)
    g.box((0.2, 3.0, 0), (11.4, 2.6, 5.0), 'gunmetal', bevel=0.6)
    for s in (-1, 1):
        g.box((1.5, 2.2, s * 2.75), (8, 2.4, 0.3), 'orange', bevel=0.15)
        g.grille((-3.9, 1.0, s * 2.78), (3.2, 2.0, 0.1), 5, finish='dark')
        g.box((0, -0.9, s * 2.75), (7, 0.4, 0.25), 'glow_orange', bevel=0.05)
        g.rivets([(-4.6, 3.6, s * 2.55), (5.6, 3.6, s * 2.55), (5.6, -1.6, s * 2.78), (-4.6, -1.6, s * 2.78)], (0, 0, s))
    # carry handle on posts
    for x in (-3.5, 3.5):
        g.box((x, 5.1, 0), (0.9, 1.6, 1.2), 'dark', bevel=0.25)
    g.xcyl(-4.5, 4.5, 6.0, 0, 0.6, finish='rubber', sides=12)
    g.knurl(-3.0, 3.0, 6.0, 0, 0.6, n=9)
    # ammo box with a feed belt rising into the receiver
    g.box((0.5, -3.8, -3.6), (5.2, 4.2, 2.8), 'olive', bevel=0.4)
    g.box((0.5, -1.7, -3.6), (5.5, 0.5, 3.0), 'dark', bevel=0.12)
    g.rivets([(-1.6, -3.8, -5.02), (2.6, -3.8, -5.02)], (0, 0, -1))
    for k in range(7):
        t = k / 6
        p = (0.5 - 1.2 + k * 0.4, -1.0 + t * 2.6, -3.0 + t * 0.6)
        g.cyl((p[0], p[1], p[2] - 0.7), (p[0], p[1], p[2] + 0.7), 0.32, finish='brass', sides=8, bevel=0.05)
    # shroud with slots over the spinning barrels
    g.xcyl(5.6, 12.0, 1.2, 0, 3.1, finish='gunmetal', sides=20, bevel=0.3)
    for k in range(6):
        a = TAU * k / 6 + 0.5
        g.box((8.8, 1.2 + math.cos(a) * 3.15, math.sin(a) * 3.15), (4.2, 0.35, 0.35), 'bore', bevel=0.05, detail=True)
    # orange heat-sink tusks sweeping forward
    for s in (-1, 1):
        g.tube([(9.5, -0.4, s * 1.6), (12, -2.0, s * 2.8), (14, -2.6, s * 3.4), (18, -2.2, s * 3.6), (21, -0.2, s * 3.0), (22, 1.6, s * 2.4)], 0.55, 'orange', sides=8)
        g.cone((21.6, 1.0, s * 2.6), (22.6, 2.8, s * 2.2), 0.45, 'bone', sides=8)
    g.pistol_grip(-0.4)
    g.foregrip(6.5, y=-1.8)
    g.stock(-5.5, 5.5)
    g.port(2.2, 2.6, 2.6, 1, 3.4, 1.3)
    g.charging(-3.0, 3.6, 2.5)
    g.screws([(-4.4, 0.4, 2.7), (5.6, 0.4, 2.7), (-4.4, 0.4, -2.7), (5.6, 0.4, -2.7)], (0, 0, 1))
    g.mlok(-4.6, 3.6, -1.0, 2.75, 1)
    g.mlok(-4.6, 3.6, -1.0, 2.75, -1)
    g.swivel((-5.2, -1.6, 0))
    g.rail(0.2, 4.45, 9)
    g.tube([(-1.5, -1.4, -2.6), (-0.5, -0.6, -3.4), (1.5, 0.4, -3.2), (3.0, 0.9, -2.5)], 0.35, 'brass', sides=8)
    # the spinning cluster: six fluted barrels, clamp collars, spindle
    g.use('spin', (7, 1.2, 0))
    for k in range(6):
        a = TAU * k / 6
        y, z = 1.2 + math.cos(a) * 1.7, math.sin(a) * 1.7
        g.xcyl(1.0, 17.0, y, z, 0.55, finish='heat', sides=10, bevel=0.1)
        g.xcyl(16.9, 17.1, y, z, 0.32, finish='bore', sides=8, bevel=0)
        for x in (4, 11):
            g.xcyl(x, x + 1.2, y, z, 0.6, finish='dark', sides=10, bevel=0.05, detail=True)
    for x in (2.0, 9.0, 15.5):
        g.xcyl(x - 0.45, x + 0.45, 1.2, 0, 2.35, finish='steel', sides=20, bevel=0.2)
    g.xcyl(0.5, 17.2, 1.2, 0, 0.8, finish='dark', sides=10, bevel=0.1)
    ANCHORS['mg'] = dict(muzzle=[24, 1.2, 0], parts={'spin': [7, 1.2, 0]})
    return g


def double_tap():
    g = Gun('sg')
    # receiver, top cover, ejection port, bolt handle
    g.box((0.6, 1.4, 0), (8, 5.0, 4.8), 'gunmetal', bevel=0.6)
    g.box((0.6, 4.1, 0), (7.4, 0.8, 4.2), 'dark', bevel=0.25)
    g.box((1.6, 2.0, 2.45), (3.0, 1.4, 0.3), 'bore', bevel=0.1)
    g.cyl((2.6, 2.0, 2.4), (2.6, 2.0, 3.6), 0.35, finish='steel', sides=10)
    g.sphere((2.6, 2.0, 3.7), 0.5, 'steel', sub=1)
    # shell saddle: four glowing shells on the left
    g.box((-1.0, 0.8, -2.65), (5.0, 2.6, 0.6), 'dark', bevel=0.15)
    for k in range(4):
        g.cyl((-2.6 + k * 1.1, -0.2, -3.1), (-2.6 + k * 1.1, 1.9, -3.1), 0.45, finish='glow_red', sides=10, bevel=0.05)
        g.cyl((-2.6 + k * 1.1, -0.45, -3.1), (-2.6 + k * 1.1, -0.15, -3.1), 0.5, finish='brass', sides=10, bevel=0.05)
    # twin barrels in a vented shroud, a ported brake
    for y in (2.6, 0.3):
        g.xcyl(4, 22.4, y, 0, 1.0, finish='heat', sides=16, bevel=0.1)
        g.xcyl(22.3, 22.6, y, 0, 0.75, finish='bore', sides=12, bevel=0)
    g.box((8, 1.45, 0), (8, 5.4, 4.6), 'gunmetal', bevel=0.7)
    g.box((15.2, 1.45, 0), (6.4, 4.8, 4.2), 'gunmetal', bevel=0.6)
    for k in range(5):
        for s in (-1, 1):
            g.cyl((5.5 + k * 1.3, 2.6, s * 2.2), (5.5 + k * 1.3, 2.6, s * 2.45), 0.38, finish='bore', sides=10, detail=True)
            g.cyl((13.2 + k * 0.9, 1.45, s * 2.0), (13.2 + k * 0.9, 1.45, s * 2.2), 0.3, finish='bore', sides=10, detail=True)
    g.box((11.2, 1.45, 0), (0.9, 5.9, 5.0), 'panel', bevel=0.25)
    g.box((19.2, 1.45, 0), (0.9, 4.4, 3.4), 'panel', bevel=0.25)
    for x in (20.6, 22.0):
        g.box((x, 1.45, 0), (0.5, 4.8, 3.6), 'dark', bevel=0.15)
    g.box((21.3, 1.45, 0), (2.0, 0.5, 3.4), 'dark', bevel=0.1)
    # magazine tube under the barrels with an end cap
    g.xcyl(4.5, 17.5, -1.6, 0, 0.9, finish='steel', sides=14, bevel=0.1)
    g.xcyl(17.5, 18.3, -1.6, 0, 1.0, finish='dark', sides=14, bevel=0.2)
    g.rail(1, 4.6, 7.6)
    g.red_dot(1.2, 4.75)
    g.pistol_grip(0.4, guard='red')
    g.stock(-3.0, 7.5, pad='red')
    g.charging(2.4, 3.2, 2.4, 1)
    g.screws([(-2.8, 3.0, 2.45), (3.8, 3.0, 2.45), (-2.8, 0.0, 2.45), (3.8, 0.0, 2.45)], (0, 0, 1))
    g.screws([(-2.8, 3.0, -2.45), (3.8, 3.0, -2.45)], (0, 0, -1))
    g.mlok(12.6, 18.0, 1.45, 2.12, 1, h=0.45)
    g.mlok(12.6, 18.0, 1.45, 2.12, -1, h=0.45)
    g.swivel((-9.5, -1.0, 0))
    g.swivel((17.5, -2.8, 0))
    # the pump: ribbed, round the magazine tube (slides on x; pivot 0)
    g.use('pump')
    g.xcyl(5.0, 12.5, -1.6, 0, 1.7, finish='dark', sides=16, bevel=0.4)
    for k in range(6):
        g.xcyl(5.6 + k * 1.2, 6.0 + k * 1.2, -1.6, 0, 1.85, finish='rubber', sides=16, bevel=0.1)
    ANCHORS['sg'] = dict(muzzle=[22.6, 1.4, 0], parts={'pump': [0, 0, 0]})
    return g


def thumper():
    g = Gun('gl')
    # frame round the drum: top and bottom straps on posts
    for y in (6.5, -2.9):
        g.box((-1.5, y, 0), (9.6, 1.0, 3.2), 'olive', bevel=0.35)
        g.rivets([(-5.4, y, 1.62), (2.4, y, 1.62)], (0, 0, 1))
    for x in (-6.0, 3.0):
        g.box((x, 1.8, 0), (1.2, 10.4, 3.4), 'dark', bevel=0.35)
        g.cyl((x, 1.8, -1.8), (x, 1.8, 1.8), 0.9, finish='steel', sides=16, bevel=0.15)
    # hexagonal barrel with hazard bands, a lit throat, a ported mouth
    g.xcyl(3.2, 16.2, 1.8, 0, 3.0, finish='olive', sides=6, bevel=0.35)
    for x in (6.0, 9.5):
        for k in range(4):
            g.xcyl(x + k * 0.5, x + k * 0.5 + 0.25, 1.8, 0, 3.05, finish='yellow' if k % 2 else 'dark', sides=6, bevel=0.03)
    g.xcyl(15.6, 17.0, 1.8, 0, 3.6, 3.3, finish='gunmetal', sides=12, bevel=0.3)
    g.xcyl(16.8, 17.05, 1.8, 0, 2.5, finish='glow_lime', sides=16, bevel=0)
    for k in range(6):
        a = TAU * k / 6
        g.cyl((15.3, 1.8 + math.cos(a) * 3.35, math.sin(a) * 3.35), (15.3, 1.8 + math.cos(a) * 3.7, math.sin(a) * 3.7), 0.35, finish='bore', sides=8, detail=True)
    # ladder sight, a bracket rail
    g.box((7, 4.6, 0), (5, 1.0, 1.6), 'dark', bevel=0.2)
    for k in range(4):
        g.box((5.2, 5.4 + k * 0.5, 0), (0.25, 0.3, 1.4), 'steel', bevel=0.05)
    g.box((5.2, 5.9, 0), (0.25, 2.2, 0.25), 'steel', bevel=0.05)
    g.foregrip(6.5, y=-1.3)
    g.pistol_grip(-6.5, guard='olive')
    g.stock(-7.2, 6.0, finish='olive')
    g.screws([(-6.0, 6.0, 1.75), (3.0, 6.0, 1.75), (-6.0, -2.4, 1.75), (3.0, -2.4, 1.75)], (0, 0, 1))
    g.screws([(-6.0, 6.0, -1.75), (3.0, 6.0, -1.75)], (0, 0, -1))
    g.brake_ports(13.2, 15.0, 1.8, 2.6, 2)
    g.swivel((-12.6, -1.0, 0))
    g.box((3.0, -2.9, 0), (1.6, 1.0, 3.4), 'dark', bevel=0.3)  # (the strap's latch)
    # the drum: six chambers with glowing warheads, end plates
    g.use('drum', (-1.5, 1.8, 0))
    for x in (-5.4, 2.4):
        g.xcyl(x - 0.3, x + 0.3, 1.8, 0, 4.5, finish='gunmetal', sides=24, bevel=0.15)
    g.xcyl(-5.4, 2.4, 1.8, 0, 1.2, finish='steel', sides=12, bevel=0.1)
    for k in range(6):
        a = TAU * k / 6
        y, z = 1.8 + math.cos(a) * 2.9, math.sin(a) * 2.9
        g.xcyl(-5.0, 2.0, y, z, 1.3, finish='dark', sides=12, bevel=0.15)
        g.xcyl(2.0, 2.6, y, z, 1.0, finish='glow_lime', sides=12, bevel=0.1)
        g.cyl((2.6, y, z), (3.2, y, z), 0.8, 0.3, finish='glow_lime', sides=12, bevel=0.05)
    ANCHORS['gl'] = dict(muzzle=[17, 1.8, 0], parts={'drum': [-1.5, 1.8, 0]})
    return g


def jaws():
    g = Gun('rl')
    # armoured tube: slate, white plates, a spine; gills
    g.xcyl(-6.0, 17.0, 1.8, 0, 3.4, finish='slate', sides=20, bevel=0.4)
    for k in range(3):
        g.box((-2.5 + k * 6.0, 5.0, 0), (5.4, 0.9, 4.6), 'white', bevel=0.35, rot=Matrix.Rotation(0.0, 4, 'Z'))
        g.rivets([(-4.6 + k * 6.0, 5.45, 1.9), (-0.4 + k * 6.0, 5.45, 1.9), (-4.6 + k * 6.0, 5.45, -1.9), (-0.4 + k * 6.0, 5.45, -1.9)], (0, 1, 0))
    g.box((3.5, 5.7, 0), (17, 0.5, 0.9), 'dark', bevel=0.15)
    for s in (-1, 1):
        for k in range(3):
            g.box((11.5 + k * 1.1, 1.8, s * 3.35), (0.3, 2.6, 0.2), 'bore', bevel=0.05, detail=True)
        g.box((3.0, -0.2, s * 2.9), (10, 1.4, 0.5), 'white', bevel=0.2)
        g.box((3.0, 0.9, s * 3.25), (8.5, 0.35, 0.3), 'glow_red', bevel=0.05)
    # the head: a stepped snout, nostrils, a red eye under a brow, teeth
    g.box((19.5, 3.4, 0), (6.0, 3.0, 6.6), 'slate', bevel=0.9)
    g.box((22.4, 3.1, 0), (2.4, 2.2, 5.0), 'slate', bevel=0.7)
    for s in (-1, 1):
        g.cyl((23.4, 3.6, s * 1.0), (23.65, 3.6, s * 1.0), 0.3, finish='bore', sides=8, detail=True)
        g.box((18.0, 4.6, s * 3.2), (2.4, 0.5, 0.5), 'dark', bevel=0.12)
        g.sphere((18.2, 4.0, s * 3.3), 0.55, 'glow_red', sub=1)
        for k in range(4):
            g.cone((18.3 + k * 1.3, 1.9, s * 2.6), (18.6 + k * 1.3, 0.8, s * 2.6), 0.4, 'bone', sides=6)
    g.xcyl(20.9, 21.3, 1.8, 0, 3.0, finish='heat', sides=16, bevel=0)  # throat
    g.cone((20.0, 1.8, 0), (22.0, 1.8, 0), 1.0, 'red', sides=10)  # warhead
    # fin sight, exhaust venturi with flange
    g.tube([(3.5, 5.3, 0), (5.5, 8.6, 0), (7.6, 8.6, 0), (8.6, 5.3, 0)], 0.35, 'slate', sides=6)
    g.box((6.3, 7.0, 0), (3.6, 3.0, 0.4), 'slate', bevel=0.15)
    g.xcyl(-8.6, -6.0, 1.8, 0, 4.2, 3.4, finish='dark', sides=20, bevel=0.3)
    g.xcyl(-8.9, -8.5, 1.8, 0, 4.4, finish='rubber', sides=20, bevel=0.15)
    g.xcyl(-8.95, -8.85, 1.8, 0, 3.2, finish='heat', sides=16, bevel=0)
    g.pistol_grip(-0.4, guard='red')
    g.foregrip(6.5, y=-1.6)
    g.box((-4.0, -2.1, 0), (4.0, 1.4, 2.6), 'rubber', bevel=0.5)  # shoulder pad
    g.rail(-1.5, 5.6, 7.0)
    for s in (-1, 1):
        g.screws([(x, 1.8 + 2.6, s * 2.19) for x in (-4.5, 1.5, 7.5, 13.5)], (0, 0.77, s * 0.64))
        g.mlok(-3.0, 9.0, -0.2, 3.18, s, h=0.45)
    g.swivel((-5.5, -1.6, 0))
    g.swivel((14.0, -1.6, 0))
    # the jaw: hinged at its back, teeth up
    g.use('jaw', (16.5, -1, 0))
    g.box((19.2, -0.6, 0), (6.4, 1.6, 5.8), 'white', bevel=0.6)
    for s in (-1, 1):
        for k in range(4):
            g.cone((17.6 + k * 1.4, 0.0, s * 2.3), (17.9 + k * 1.4, 1.2, s * 2.3), 0.4, 'bone', sides=6)
    ANCHORS['rl'] = dict(muzzle=[22, 1.8, 0], parts={'jaw': [16.5, -1, 0]})
    return g


def stormcaller():
    g = Gun('lg')
    # receiver: black, yellow armour plates, windows on energy cells
    g.box((0.5, 1.2, 0), (11, 4.6, 5.0), 'dark', bevel=0.6)
    g.box((-3.5, 4.0, 0), (5, 1.6, 4.0), 'dark', bevel=0.5, rot=Matrix.Rotation(-0.15, 4, 'Z'))
    for s in (-1, 1):
        g.box((1.5, 2.2, s * 2.6), (6.5, 2.4, 0.35), 'yellow', bevel=0.15)
        g.box((-1.5, 0.1, s * 2.55), (7, 0.4, 0.3), 'glow_blue', bevel=0.05)
        g.rivets([(-1.4, 3.2, s * 2.8), (4.4, 3.2, s * 2.8), (4.4, 1.2, s * 2.8), (-1.4, 1.2, s * 2.8)], (0, 0, s))
    # barrel shroud with cells glowing through windows
    g.xcyl(6, 19, 1.4, 0, 2.4, finish='dark', sides=16, bevel=0.3)
    for k in range(4):
        x = 8.2 + k * 2.6
        for s in (-1, 1):
            g.box((x, 1.4, s * 2.25), (1.6, 1.8, 0.4), 'glow_blue', bevel=0.1)
        g.xcyl(x + 1.15, x + 1.45, 1.4, 0, 2.55, finish='yellow', sides=16, bevel=0.05)
    # coil emitter on a bracket, a cable to the canister
    g.xcyl(19, 21.6, 1.4, 0, 1.6, finish='steel', sides=16, bevel=0.2)
    for k in range(5):
        g.xcyl(19.3 + k * 0.45, 19.5 + k * 0.45, 1.4, 0, 1.8, finish='brass', sides=16, bevel=0.03)
    g.xcyl(21.3, 22.6, 1.4, 0, 0.6, finish='glow_white', sides=12, bevel=0.1)
    # power canister slung underneath, end cap glowing, a coiled cable
    g.xcyl(2.5, 9.5, -3.4, 0, 1.6, finish='yellow', sides=16, bevel=0.3)
    for x in (3.5, 8.5):
        g.xcyl(x - 0.3, x + 0.3, -3.4, 0, 1.75, finish='dark', sides=16, bevel=0.1)
    g.xcyl(9.5, 9.9, -3.4, 0, 1.1, finish='glow_blue', sides=16, bevel=0.05)
    g.tube([(9.8, -3.4, 0.6), (11.5, -2.8, 1.2), (12.5, -1.4, 1.6), (13, 0.2, 1.8)], 0.3, 'rubber', sides=8)
    # scope on mounts, turret knobs
    for x in (-2, 2):
        g.box((x, 4.7, 0), (0.8, 1.6, 1.2), 'dark', bevel=0.2)
    g.xcyl(-4.5, 4.5, 6.0, 0, 0.9, finish='dark', sides=16, bevel=0.15)
    g.xcyl(4.5, 5.2, 6.0, 0, 1.15, finish='dark', sides=16, bevel=0.2)
    g.xcyl(5.1, 5.25, 6.0, 0, 0.8, finish='glow_blue', sides=16, bevel=0)
    g.cyl((0, 6.0, 0), (0, 7.3, 0), 0.5, finish='yellow', sides=10)
    g.pistol_grip(-0.5, guard='yellow')
    g.foregrip(6.5, y=-1.3)
    g.stock(-5.0, 6.5, finish='dark', pad='yellow')
    g.scope_glass(-4.5, 5.2, 6.0, 1.0)
    g.port(3.6, 0.9, 2.55, 1, 2.6, 1.1)
    g.charging(-3.4, 2.8, 2.55)
    g.screws([(-4.6, -0.6, 2.55), (5.4, -0.6, 2.55), (-4.6, -0.6, -2.55), (5.4, -0.6, -2.55)], (0, 0, 1))
    g.swivel((-11.0, -1.0, 0))
    for k in range(3):  # the conduits from the receiver to the emitter
        a = TAU * k / 3 + 0.5
        g.tube([(5.5, 1.4 + math.cos(a) * 2.2, math.sin(a) * 2.2), (12.0, 1.4 + math.cos(a) * 2.6, math.sin(a) * 2.6), (19.2, 1.4 + math.cos(a) * 1.8, math.sin(a) * 1.8)], 0.22, 'brass', sides=6)
    # one claw prong (render/weapons.js sets three round the emitter)
    g.use('prong')
    g.box((1.8, 0.6, 0), (4.0, 0.9, 1.2), 'dark', bevel=0.3, rot=Matrix.Rotation(0.3, 4, 'Z'))
    g.box((5.0, 0.8, 0), (3.6, 0.8, 1.1), 'dark', bevel=0.3, rot=Matrix.Rotation(-0.4, 4, 'Z'))
    g.cone((6.6, 0.3, 0), (8.0, -0.8, 0), 0.5, 'yellow', sides=6)
    g.cyl((0, 0, -0.7), (0, 0, 0.7), 0.5, finish='steel', sides=12, bevel=0.1)
    g.use('arc')
    g.sphere((0, 0, 0), 1.4, 'glow_white', sub=2)
    ANCHORS['lg'] = dict(muzzle=[26, 1.4, 0], parts={'prong': [0, 0, 0], 'arc': [25.6, 1.4, 0]},
                         prongs=dict(root=[21.5, 1.4, 0], pivot=[0, 2.2, 0], n=3))
    return g


def longbow():
    g = Gun('rg')
    # receiver, top cover, a ribbed magazine
    g.box((0, 1.4, 0), (14, 5.0, 4.4), 'gunmetal', bevel=0.6)
    g.box((0, 4.3, 0), (12, 0.9, 3.6), 'panel', bevel=0.3)
    for s in (-1, 1):
        g.box((3, 2.3, s * 2.25), (6, 1.6, 0.3), 'dark', bevel=0.1)
        g.rivets([(-6.4, 3.6, s * 2.25), (6.4, 3.6, s * 2.25), (6.4, -0.8, s * 2.25), (-6.4, -0.8, s * 2.25)], (0, 0, s))
    g.box((2.0, -2.6, 0), (3.2, 4.0, 2.6), 'dark', bevel=0.35, rot=Matrix.Rotation(-0.1, 4, 'Z'))
    g.grille((2.0, -2.6, 1.35), (2.4, 3.0, 0.1), 5, axis='y', finish='gunmetal')
    # the breech: the receiver runs on into the coil rack
    g.box((8.4, 1.35, 0), (3.8, 6.4, 5.4), 'gunmetal', bevel=0.7)
    g.ring((10.2, 1.35, 0), (1, 0, 0), 1.6, 0.4, 'glow_green', sides=20, tube=6)
    g.rivets([(8.4, 4.2, 2.72), (8.4, -1.4, 2.72), (8.4, 4.2, -2.72), (8.4, -1.4, -2.72)], (0, 0, 1))
    # coil rack: pinched rib pairs either side of the core; the long rails
    for i in range(11):
        x = 10 + i * 1.65
        g.box((x, 3.1, 0), (1.05, 3.4, 5.6), 'heat', bevel=0.3, rot=Matrix.Rotation(0.12, 4, 'Z'))
        g.box((x, -0.4, 0), (1.05, 3.4, 5.6), 'heat', bevel=0.3, rot=Matrix.Rotation(-0.12, 4, 'Z'))
    g.xcyl(9.3, 27.3, 1.35, 0, 0.8, finish='glow_green', sides=12, bevel=0.1)
    g.box((17.6, 5.2, 0), (21, 1.1, 3.0), 'panel', bevel=0.35)
    g.box((17.6, -2.7, 0), (21, 1.5, 3.8), 'gunmetal', bevel=0.4)
    for s in (-1, 1):
        g.box((17.6, 1.35, s * 3.05), (21, 0.8, 0.5), 'steel', bevel=0.15)
    # stepped front cap and the muzzle
    g.box((28.0, 1.35, 0), (1.6, 6.0, 4.6), 'gunmetal', bevel=0.5)
    g.xcyl(28.8, 29.8, 1.35, 0, 1.6, finish='dark', sides=16, bevel=0.2)
    g.xcyl(29.6, 29.85, 1.35, 0, 1.0, finish='glow_green', sides=16, bevel=0)
    # long scope
    for x in (-1.5, 4.0):
        g.box((x, 5.6, 0), (0.8, 1.6, 1.2), 'dark', bevel=0.2)
    g.xcyl(-4.5, 7.5, 7.0, 0, 1.0, finish='dark', sides=16, bevel=0.15)
    g.xcyl(7.3, 8.2, 7.0, 0, 1.35, finish='dark', sides=16, bevel=0.2)
    g.xcyl(8.1, 8.25, 7.0, 0, 1.0, finish='glow_green', sides=16, bevel=0)
    g.pistol_grip(-3.0)
    g.foregrip(6.5, y=-3.2)
    g.stock(-7.0, 8.0, finish='gunmetal')
    g.scope_glass(-4.5, 8.2, 7.0, 1.25)
    g.port(3.0, 2.3, 2.2, 1, 3.4, 1.2)
    g.charging(-5.0, 3.2, 2.2)
    g.mlok(10.0, 26.0, -2.7, 1.92, 1, h=0.55)
    g.mlok(10.0, 26.0, -2.7, 1.92, -1, h=0.55)
    g.screws([(x, 5.75, 0) for x in (9, 14, 19, 24)], (0, 1, 0))
    g.swivel((-14.4, -1.0, 0))
    # one coil winding (render/weapons.js: one per gap, its own glow)
    g.use('coil')
    g.xcyl(-0.28, 0.28, 0, 0, 1.8, finish='coil', sides=20, bevel=0.1)
    g.ring((0, 0, 0), (1, 0, 0), 1.8, 0.2, 'brass', sides=20, tube=6, detail=True)
    ANCHORS['rg'] = dict(muzzle=[29.6, 1.35, 0], parts={'coil': [0, 0, 0]}, coils=[[10 + i * 1.65 + 0.83, 1.35, 0] for i in range(10)])
    return g


def plasma():
    g = Gun('pg')
    # sleek white body
    g.box((2.0, 1.6, 0), (12, 3.6, 4.2), 'white', bevel=1.1)
    g.box((-2.5, 0.6, 0), (6, 2.6, 3.8), 'white', bevel=0.9)
    for s in (-1, 1):
        g.box((2.5, 0.6, s * 2.1), (8, 0.35, 0.2), 'glow_cyan', bevel=0.05)
        g.box((4.0, 2.4, s * 2.12), (5, 1.4, 0.12), 'dark', bevel=0.05, detail=True)
    # the barrel housing: from the body into the shroud (one piece)
    g.box((9.6, 0.9, 0), (6.4, 3.0, 3.8), 'white', bevel=0.9)
    g.box((9.6, -0.5, 0), (5.0, 0.8, 3.0), 'dark', bevel=0.3)
    for s in (-1, 1):
        g.box((9.6, 1.0, s * 1.95), (4.6, 0.3, 0.15), 'glow_cyan', bevel=0.05)
    # split shroud with lips, emitter rings in its throat
    for s in (-1, 1):
        g.box((14.0, 0.6 + s * 1.3, 0), (7.5, 1.0, 3.6), 'white', bevel=0.4)
        g.box((17.6, 0.6 + s * 1.6, 0), (1.2, 0.6, 3.2), 'dark', bevel=0.2)
    for k in range(3):
        g.ring((13.5 + k * 1.6, 0.6, 0), (1, 0, 0), 1.3, 0.3, 'glow_cyan', sides=20, tube=6)
    g.xcyl(10.5, 18.5, 0.6, 0, 0.5, finish='steel', sides=12, bevel=0.1)
    # the plasma tank on top: glass round a glowing column and core
    g.xcyl(-1.0, 7.0, 5.0, 0, 2.8, finish='glass', sides=20, bevel=0)
    g.xcyl(-0.6, 6.6, 5.0, 0, 1.1, finish='glow_cyan', sides=12, bevel=0.1)
    g.sphere((3.0, 5.0, 0), 1.7, 'glow_cyan', sub=2)
    for x in (-1.0, 7.0):
        g.xcyl(x - 0.4, x + 0.4, 5.0, 0, 3.1, finish='gunmetal', sides=20, bevel=0.2)
    g.xcyl(-1.8, 7.8, 5.0, -2.9, 0.9, finish='gunmetal', sides=10, bevel=0.15)
    for x in (-0.6, 6.6):
        g.box((x, 2.9, 0), (1.4, 1.8, 2.4), 'white', bevel=0.4)
    g.pistol_grip(-1.5, guard='glow_cyan')
    g.foregrip(6.5, y=-0.8)
    g.stock(-4.5, 6.5, finish='white', pad='dark')
    g.screws([(-3.0, 3.0, 2.1), (6.0, 3.0, 2.1), (-3.0, 3.0, -2.1), (6.0, 3.0, -2.1)], (0, 0, 1))
    g.mlok(7.0, 12.0, 0.3, 1.92, 1, h=0.4)
    g.mlok(7.0, 12.0, 0.3, 1.92, -1, h=0.4)
    for s in (-1, 1):  # the tank's feed lines
        g.tube([(-0.4, 4.0, s * 2.4), (-1.8, 3.0, s * 2.3), (-2.4, 2.0, s * 2.0)], 0.25, 'glow_cyan', sides=6)
    ANCHORS['pg'] = dict(muzzle=[18.5, 0.6, 0], parts={})
    return g


def greenheart():
    g = Gun('bfg')
    # armoured housing with lit seams, heat-sink fins, a top handle
    g.box((1.0, 2.6, 0), (12, 8.8, 8.0), 'armor', bevel=1.2)
    for s in (-1, 1):
        g.box((1.0, 2.6, s * 4.0), (9.6, 6.6, 0.5), 'dark', bevel=0.4)
        for k in range(3):
            g.box((-2.6 + k * 3.6, 2.6, s * 4.25), (0.3, 6.0, 0.15), 'glow_green', bevel=0.05)
        g.rivets([(-3.4, 5.6, s * 4.3), (5.4, 5.6, s * 4.3), (5.4, -0.4, s * 4.3), (-3.4, -0.4, s * 4.3)], (0, 0, s))
    for k in range(5):
        g.box((-4 + k * 2, 7.6, 0), (0.6, 2.2, 7.0), 'panel', bevel=0.2)
    g.box((2, 9.4, 0), (8, 1.4, 1.4), 'steel', bevel=0.4)
    for x in (-1.6, 5.6):
        g.box((x, 8.6, 0), (0.8, 1.4, 1.2), 'dark', bevel=0.2)
    # the housing's nose, on into the bezel
    g.box((8.2, 2.0, 0), (4.4, 8.0, 7.6), 'armor', bevel=0.9)
    for s in (-1, 1):
        g.box((8.2, 2.0, s * 3.85), (3.4, 5.6, 0.2), 'glow_green', bevel=0.05)
    # square bezel, clamp claws
    g.box((10.4, 1.8, 0), (1.2, 10.4, 10.4), 'armor', bevel=0.5)
    g.ring((10.9, 1.8, 0), (1, 0, 0), 4.2, 0.5, 'glow_green', sides=24, tube=8)
    for sy in (-1, 1):
        g.box((11.2, 1.8 + sy * 5.2, 0), (2.6, 1.6, 2.6), 'dark', bevel=0.4)
        g.box((14.0, 1.8 + sy * 6.0, 0), (5.0, 1.0, 1.8), 'steel', bevel=0.3, rot=Matrix.Rotation(-sy * 0.25, 4, 'Z'))
        g.cone((16.4, 1.8 + sy * 5.2, 0), (18.0, 1.8 + sy * 4.0, 0), 0.6, 'steel', sides=6)
    # stepped rear block with end cap, vents
    g.box((-6.2, 2.0, 0), (2.6, 7.0, 7.0), 'dark', bevel=0.6)
    g.grille((-7.55, 2.0, 0), (0.1, 5.0, 5.6), 7, axis='y', finish='gunmetal')
    g.pistol_grip(-1.2, guard='armor')
    g.foregrip(6.5, y=-1.6)
    for s in (-1, 1):  # power cables over the housing into the bezel
        g.tube([(-6.0, 4.6, s * 3.2), (-2.0, 7.4, s * 4.6), (5.0, 7.0, s * 4.4), (9.8, 5.2, s * 3.6)], 0.45, 'rubber', sides=8)
        g.screws([(x, y, s * 4.25) for x in (-3.4, 5.4) for y in (5.6, -0.4)], (0, 0, s), r=0.35)
    g.swivel((-7.5, -1.0, 0))
    # the cage that turns round the orb
    g.use('cage', (15, 1.8, 0))
    for k in range(6):
        a = TAU * k / 6
        g.box((15, 1.8 + math.cos(a) * 5, math.sin(a) * 5), (10, 0.7, 0.7), 'steel', bevel=0.25)
    g.ring((10.5, 1.8, 0), (1, 0, 0), 5.2, 0.7, 'steel', sides=24, tube=8)
    g.ring((19.5, 1.8, 0), (1, 0, 0), 5.2, 0.7, 'glow_green', sides=24, tube=8)
    g.use('orb')
    g.sphere((0, 0, 0), 4.0, 'glow_green', sub=3)
    ANCHORS['bfg'] = dict(muzzle=[21, 1.8, 0], parts={'cage': [15, 1.8, 0], 'orb': [0, 0, 0]})
    return g


GUNS = [chainsaw, tusker, double_tap, thumper, jaws, stormcaller, longbow, plasma, greenheart]


def weld(bm_src, voxel, density=None, smooth=1):
    """one seamless surface per finish: the primitives of each finish
    voxel-remeshed together (as if cast or sculpted as one part), then, given
    a density (triangles per square unit), reduced to it; -> a new bmesh,
    each face's material index its finish's"""
    out = bmesh.new()
    for mi in sorted({f.material_index for f in bm_src.faces}):
        sub = bm_src.copy()
        bmesh.ops.delete(sub, geom=[f for f in sub.faces if f.material_index != mi], context='FACES')
        bmesh.ops.delete(sub, geom=[v for v in sub.verts if not v.link_faces], context='VERTS')
        if not sub.faces:
            sub.free()
            continue
        area = sum(f.calc_area() for f in sub.faces)
        me = bpy.data.meshes.new('weld')
        sub.to_mesh(me)
        sub.free()
        ob = bpy.data.objects.new('weld', me)
        bpy.context.scene.collection.objects.link(ob)
        rm = ob.modifiers.new('remesh', 'REMESH')
        rm.mode = 'VOXEL'
        rm.voxel_size = voxel
        rm.adaptivity = 0.0
        if smooth:
            sm = ob.modifiers.new('smooth', 'CORRECTIVE_SMOOTH')
            sm.iterations = 2 * smooth
            sm.smooth_type = 'SIMPLE'
            sm.use_only_smooth = True
        dg = bpy.context.evaluated_depsgraph_get()
        if density:
            dc = ob.modifiers.new('decimate', 'DECIMATE')
            dc.decimate_type = 'COLLAPSE'
            n0 = len(ob.evaluated_get(dg).data.polygons) * 2
            dc.ratio = max(0.02, min(1.0, area * density / max(1, n0)))
            dg = bpy.context.evaluated_depsgraph_get()
        ev = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
        if len(ev.polygons) == 0:  # (too thin for the voxels: keep it as built)
            bpy.data.meshes.remove(ev)
            ev = me.copy()
        bm = bmesh.new()
        bm.from_mesh(ev)
        for f in bm.faces:
            f.material_index = mi
        tmp = bpy.data.meshes.new('tmp')
        bm.to_mesh(tmp)
        bm.free()
        out.from_mesh(tmp)
        for m in (tmp, ev):
            bpy.data.meshes.remove(m)
        bpy.data.objects.remove(ob, do_unlink=True)
        bpy.data.meshes.remove(me)
    return out


def load_craft(col, hicol, folder):
    """the models crafted by hand in Blender (craft/*.blend): every object
    named item.<id>.<part> or gun.<id>.<part>, its modifiers applied, its
    materials region:<finish>. -> {name: low object}, {name: high object
    name}; the high one is the same object at its modifiers' full detail
    (a Subdivision Surface's render levels, no Decimate)"""
    import glob
    import json
    lows, highs = {}, {}
    mats = materials()
    for path in sorted(glob.glob(os.path.join(folder, '*.blend'))):
        with bpy.data.libraries.load(path) as (src, dst):
            names = [n for n in src.objects if n.startswith(('item.', 'gun.'))]
            dst.objects = list(names)
        for name, ob in zip(names, dst.objects):
            if ob is None or ob.type != 'MESH':
                continue
            bpy.context.scene.collection.objects.link(ob)
            for level in ('low', 'high'):
                for m in ob.modifiers:
                    if m.type == 'DECIMATE':
                        m.show_viewport = level == 'low'
                    if m.type == 'SUBSURF':
                        m.levels = m.levels if level == 'low' else max(m.levels, m.render_levels)
                dg = bpy.context.evaluated_depsgraph_get()
                me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
                me.transform(ob.matrix_world)
                bm = bmesh.new()
                bm.from_mesh(me)
                bpy.data.meshes.remove(me)
                # its finishes, from the object's material names
                import re
                fin = [(re.sub(r'\.\d{3}$', '', ms.name.split(':', 1)[1]) if ms and ms.name.startswith('region:') else 'gunmetal')
                       for ms in ob.data.materials] or ['gunmetal']
                for f in bm.faces:
                    f.material_index = finish_index(fin[min(f.material_index, len(fin) - 1)])
                bmesh.ops.transform(bm, matrix=C.inverted(), verts=bm.verts)  # (to_object turns it back)
                flat = bool(ob.get('flat', False))
                o = to_object(bm, name + ('_craft' if level == 'low' else '_high'), col if level == 'low' else hicol, materials(), flat)
                if level == 'low':
                    o['piece'] = name
                    lows[name] = o
                else:
                    o.hide_render = o.hide_viewport = True
                    highs[name] = o.name
            me = ob.data
            bpy.data.objects.remove(ob, do_unlink=True)
    return lows, highs


def materials():
    out = []
    for f in FINISHES:
        m = bpy.data.materials.get('region:' + f) or bpy.data.materials.new('region:' + f)
        m.use_nodes = True
        out.append(m)
    return out


def to_object(bm, name, col, mats, flat=False):
    me = bpy.data.meshes.new(name)
    bmesh.ops.transform(bm, matrix=C, verts=bm.verts)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
    bm.to_mesh(me)
    bm.free()
    used = sorted({p.material_index for p in me.polygons})
    remap = {old: i for i, old in enumerate(used)}
    for p in me.polygons:
        p.material_index = remap[p.material_index]
    for i in used:
        me.materials.append(mats[i])
    # region attribute (bake.py reads it), smooth by angle
    attr = me.attributes.new('region', 'INT', 'FACE')
    for p in me.polygons:
        attr.data[p.index].value = p.material_index
    for p in me.polygons:
        p.use_smooth = not flat
    ob = bpy.data.objects.new(name, me)
    col.objects.link(ob)
    if not flat:
        with bpy.context.temp_override(object=ob, active_object=ob, selected_objects=[ob], selected_editable_objects=[ob]):
            try:
                bpy.ops.object.shade_smooth_by_angle(angle=math.radians(40))
            except Exception:
                pass
    me.uv_layers.new(name='UVMap')
    me.uv_layers.new(name='UV1')
    me.uv_layers.new(name='UV2')
    ob['regions'] = __import__('json').dumps([f.name.split(':', 1)[1] for f in me.materials])
    return ob


def build_all(col, hicol, makers=None):
    """-> {piece name: low object}, {piece name: high object name}"""
    lows, highs = {}, {}
    for fn in makers or GUNS:
        g = fn()
        for part, c, size in check_connected(g):
            print(f'FLOATING {g.id}.{part}: a piece at {c}, size {size}')
        mats = materials()
        for part, d in g.parts.items():
            name = f'{getattr(g, "prefix", "gun")}.{g.id}.{part}'
            flat = getattr(g, 'flat', False)  # (a faceted low-poly look)
            lows[name] = to_object(d['low'], name, col, mats, flat)
            hi = to_object(d['high'], name + '_high', hicol, mats, flat)
            hi.hide_render = hi.hide_viewport = True
            highs[name] = hi.name
    return lows, highs


def check_connected(g):
    """the primitives of each part whose surface touches nothing joined to
    the part's biggest cluster: floating bits (a part inside another counts
    as joined only if their surfaces cross)"""
    out = []
    trees, boxes = getattr(g, 'trees', []), getattr(g, 'boxes', [])
    for part in {t[0] for t in trees}:
        idx = [i for i, t in enumerate(trees) if t[0] == part]
        n = len(idx)
        comp = list(range(n))

        def find(i):
            while comp[i] != i:
                comp[i] = comp[comp[i]]
                i = comp[i]
            return i
        for a in range(n):
            for b in range(a + 1, n):
                A, B = boxes[idx[a]], boxes[idx[b]]
                if not all(A[1][k] <= B[2][k] + 0.1 and B[1][k] <= A[2][k] + 0.1 for k in range(3)):
                    continue
                if trees[idx[a]][1].overlap(trees[idx[b]][1]):
                    comp[find(a)] = find(b)
        groups = {}
        for i in range(n):
            groups.setdefault(find(i), []).append(i)
        main = max(groups.values(), key=len)
        for gi in groups.values():
            if gi is main:
                continue
            for i in gi:
                lo, hi = boxes[idx[i]][1], boxes[idx[i]][2]
                out.append((part, tuple(round(v, 1) for v in (lo + hi) / 2), tuple(round(v, 1) for v in hi - lo)))
    return out
