# Armour (the gear's armor slot, shared/accessories.js), after the cards:
# the tiger's mech plates, the falcon's servo frame, the owl's harness.
# Limb pieces are centred on their joint (the game places them along the
# limb and stretches them with it); the harness's straps are shrink-wrapped
# onto each body kind's own trunk.
#
# Pieces: gear.<id>.<where>[.<body>] with where: knee, shin, bracer, elbow,
# upper, ankle, belt, chest. Regions: plate (the beast's fur colour), frame
# (gunmetal), piston (steel), joint (dark), strap (leather), buckle (brass),
# light (a glowing dot)

import math

import bmesh
import bpy
from mathutils import Matrix

import lib
from lib import Part, column, tube, keys, box, ring
from parts_body import BODY

TAU = math.tau


def plate(w, h, t, curve=0.35, region='plate', bevel=0.25, sides=10):
    """a curved armour plate facing +x: w wide (z), h tall (y), t thick,
    bent round the limb (curve: radians each side)"""
    p = Part()
    rows = 5
    R = w / 2 / max(0.2, math.sin(curve)) if curve else 1e6
    idx = []
    for iy in range(rows + 1):
        y = -h / 2 + h * iy / rows
        # taper top and bottom: an octagonal outline
        k = 1 - 0.35 * max(0.0, abs(y) / (h / 2) - 0.6) / 0.4
        row = []
        for iz in range(sides + 1):
            a = (-1 + 2 * iz / sides) * curve * k
            x0 = (R * math.cos(a) - R) if curve else 0.0
            z0 = R * math.sin(a) if curve else (-1 + 2 * iz / sides) * w / 2 * k
            row.append((x0, y, z0))
        idx.append(row)
    # two shells (outer, inner) joined at the rim
    out_i = [[p.add_v((x + t / 2, y, z)) for x, y, z in row] for row in idx]
    in_i = [[p.add_v((x - t / 2, y, z)) for x, y, z in row] for row in idx]
    n = sides + 1
    for iy in range(rows):
        for iz in range(sides):
            q = [out_i[iy][iz], out_i[iy][iz + 1], out_i[iy + 1][iz + 1], out_i[iy + 1][iz]]
            p.f.append((q, [(0, 0)] * 4, region))
            q = [in_i[iy][iz + 1], in_i[iy][iz], in_i[iy + 1][iz], in_i[iy + 1][iz + 1]]
            p.f.append((q, [(0, 0)] * 4, region))
    for iy in range(rows):  # the side rims
        for iz in (0, sides):
            a, b = (out_i, in_i) if iz == sides else (in_i, out_i)
            p.f.append(([a[iy][iz], b[iy][iz], b[iy + 1][iz], a[iy + 1][iz]], [(0, 0)] * 4, 'frame'))
    for iy, flip in ((0, True), (rows, False)):  # top and bottom rims
        for iz in range(sides):
            q = [out_i[iy][iz], in_i[iy][iz], in_i[iy][iz + 1], out_i[iy][iz + 1]]
            p.f.append((q if flip else q[::-1], [(0, 0)] * 4, 'frame'))
    return p


def sleeve(y0, y1, r0, r1, region='plate', sides=10, lip=0.25):
    """a bracer round a limb along -y: a short tube with rims"""
    p = column(y0, y1, lambda t: (r0 + (r1 - r0) * t,) * 2, sides=sides, n=2.4, steps=3, region=region, cap0=False, cap1=False)
    inner = column(y0, y1, lambda t: (r0 - 0.25 + (r1 - r0) * t,) * 2, sides=sides, n=2.4, steps=1, region=region, cap0=False, cap1=False)
    p.merge(inner.mirrored().transform(lambda q: (q[0], q[1], -q[2])))  # (faces turned in)
    for y, r in ((y0, r0), (y1, r1)):
        p.merge(column(y + lip / 2, y - lip / 2, lambda t, r=r: (r + 0.2,) * 2, sides=sides, n=2.4, steps=1, region='frame'))
    return p


def disc(r, t, region='joint', axis='z', sides=10):
    """a joint cap: a short cylinder along the axis"""
    pts = [(0, 0, -t / 2), (0, 0, t / 2)] if axis == 'z' else [(-t / 2, 0, 0), (t / 2, 0, 0)]
    p = tube(pts, [r, r], sides=sides, n=2.2, region=region)
    return p


def bolt(c, r=0.35, region='light'):
    return tube([(c[0] - 0.15, c[1], c[2]), (c[0] + 0.2, c[1], c[2])], [r, r * 0.8], sides=6, region=region)


# ------------------------------------------------------------------ mech (tiger)
def mech():
    out = {}
    # knee: a shield over the kneecap with a bolt either side
    # (over the kneecap and clear of the fur: the leg's front is ~2.3 out)
    k = plate(3.8, 3.8, 0.55, curve=0.55).transform(lambda q: (q[0] + 3.0, q[1], q[2]))
    for s in (-1, 1):
        k.merge(disc(0.9, 0.5, 'joint').transform(lambda q, s=s: (q[0] + 1.9, q[1], q[2] + s * 1.9)))
    k.merge(bolt((3.3, 1.0, 0.0)))
    out['knee'] = k
    # shin: a long guard down the front (ref shin 10: stretched with the shin)
    sh = plate(3.2, 6.2, 0.5, curve=0.6).transform(lambda q: (q[0] + 2.4, q[1] - 4.6, q[2]))
    sh.merge(plate(3.6, 1.0, 0.55, curve=0.6, region='frame').transform(lambda q: (q[0] + 2.5, q[1] - 7.9, q[2])))
    out['shin'] = sh
    # forearm bracer with a glowing stud
    br = sleeve(-2.6, -7.4, 2.75, 2.25)
    br.merge(bolt((2.9, -4.2, 0.0)))
    out['bracer'] = br
    # a hip belt with a plate either side
    belt = Part()
    rings = [ring((-0.2, y, 0), (1, 0, 0), (0, 0, 1), 6.9, 8.9, 18, 2.4) for y in (0.9, 2.1)]
    belt.loft([list(reversed(r)) for r in rings], region='frame', cap0=False, cap1=False)
    for s in (-1, 1):
        # a plate facing out of each hip: turned from facing +x to +-z
        belt.merge(plate(3.2, 3.6, 0.45, curve=0.4).transform(lambda q, s=s: (-s * q[2], q[1] + 0.2, s * (q[0] + 8.7))))
    out['belt'] = belt
    return out


# ------------------------------------------------------------------ servo (falcon)
def servo():
    out = {}
    # elbow: a joint disc on the outside, two pistons down the forearm
    el = disc(1.3, 0.6, 'joint').transform(lambda q: (q[0], q[1], q[2] + 1.8))
    el.merge(disc(0.6, 0.8, 'light').transform(lambda q: (q[0], q[1], q[2] + 2.1)))
    for dx in (-0.9, 0.9):
        el.merge(tube([(dx, -0.6, 1.7), (dx * 0.8, -5.5, 1.45)], [0.32, 0.26], sides=6, region='piston'))
        el.merge(tube([(dx, -5.0, 1.45), (dx * 0.7, -8.0, 1.2)], [0.42, 0.36], sides=6, region='frame'))
    out['elbow'] = el
    # upper arm: a brace down the outside
    up = tube([(0, -1.0, 2.6), (0.2, -8.6, 2.1)], [0.45, 0.4], sides=6, region='frame')
    up.merge(tube([(0, -2.5, 2.7), (0.1, -4.0, 2.6)], [0.75, 0.75], sides=8, region='joint'))
    out['upper'] = up
    # knee: the same, down the outside of the shin
    kn = disc(1.4, 0.6, 'joint').transform(lambda q: (q[0], q[1], q[2] + 1.9))
    kn.merge(disc(0.6, 0.8, 'light').transform(lambda q: (q[0], q[1], q[2] + 2.2)))
    for dx in (-0.8, 0.8):
        kn.merge(tube([(dx, -0.6, 1.75), (dx * 0.8, -7.5, 1.3)], [0.34, 0.28], sides=6, region='piston'))
    out['knee'] = kn
    # ankle rings
    out['ankle'] = sleeve(0.9, -0.1, 1.9, 1.85, region='frame', sides=10, lip=0.2)
    return out


# ------------------------------------------------------------------ harness (owl)
def strap_on(trunk_ob, path, width, offset=0.75, region='strap', steps=24):
    """a strap following a path (game coords) shrink-wrapped onto the trunk"""
    import mathutils
    pts = []
    for i in range(steps + 1):
        t = i / steps * (len(path) - 1)
        j = min(int(t), len(path) - 2)
        f = t - j
        pts.append(tuple(path[j][k] + (path[j + 1][k] - path[j][k]) * f for k in range(3)))
    p = Part()
    rows = []
    for i, c in enumerate(pts):
        a, b = pts[max(0, i - 1)], pts[min(len(pts) - 1, i + 1)]
        tng = mathutils.Vector(b) - mathutils.Vector(a)
        out = mathutils.Vector((c[0], 0, c[2]))  # (roughly away from the trunk's axis)
        side = tng.cross(out).normalized() * width / 2
        rows.append([p.add_v(tuple(mathutils.Vector(c) - side)), p.add_v(tuple(mathutils.Vector(c) + side))])
    for i in range(len(rows) - 1):
        p.f.append(([rows[i][0], rows[i][1], rows[i + 1][1], rows[i + 1][0]], [(0, 0)] * 4, region))
    # onto the trunk's surface, then thickened
    col = bpy.context.scene.collection
    ob = lib.to_objects(p, 'strap_tmp', col)[0]
    sw = ob.modifiers.new('wrap', 'SHRINKWRAP')
    sw.target = trunk_ob
    sw.wrap_method = 'NEAREST_SURFACEPOINT'
    sw.offset = offset
    so = ob.modifiers.new('thick', 'SOLIDIFY')
    so.thickness = 0.35
    so.offset = 1.0
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    M = ob.matrix_world
    q = Part()
    q.v = [lib.gm(M @ v.co) for v in me.vertices]
    q.f = [(list(f.vertices), [(0, 0)] * len(f.vertices), region) for f in me.polygons]
    old = ob.data
    bpy.data.objects.remove(ob, do_unlink=True)
    bpy.data.meshes.remove(old)
    bpy.data.meshes.remove(me)
    return q


def harness(trunks):
    """trunks: {body: (spine Part, chest Part)} from parts_anat"""
    out = {}
    for body, (spine, chest) in trunks.items():
        B = BODY[body]
        H, cy = B['h'], B['h'] * 0.45
        # the whole trunk in the hips' frame, to wrap onto
        whole = Part().merge(spine).merge(Part().merge(chest).transform(lambda q: (q[0], q[1] + cy, q[2])))
        tob = lib.to_objects(whole, 'trunk_tmp', bpy.context.scene.collection)
        if len(tob) > 1:
            bpy.context.view_layer.objects.active = tob[0]
            for o in tob:
                o.select_set(True)
            bpy.ops.object.join()
        tob = bpy.context.view_layer.objects.active if len(tob) > 1 else tob[0]
        r, rb = B['r'], B['rb']
        # two straps crossing over the chest and the back, a belt
        st = Part()
        for s in (-1, 1):
            st.merge(strap_on(tob, [(0.5, H + 0.4, s * 3.4), (r * 0.9, H * 0.72, s * r * 0.15), (r * 0.6, H * 0.42, -s * r * 0.75)], 1.2))
            st.merge(strap_on(tob, [(-0.5, H + 0.4, s * 3.4), (-r * 0.9, H * 0.72, s * r * 0.15), (-r * 0.6, H * 0.42, -s * r * 0.75)], 1.2))
        # a buckle where they cross in front
        st.merge(box((r * 1.02, H * 0.71, 0), (0.6, 1.6, 1.6), region='buckle'))
        out[f'gear.harness.chest.{body}'] = st.transform(lambda q: (q[0], q[1] - cy, q[2]))
        belt = Part()
        ring_pts = [(math.cos(a) * rb * 1.0, 1.4, math.sin(a) * rb * 1.15) for a in [i / 16 * TAU for i in range(17)]]
        belt.merge(strap_on(tob, ring_pts, 1.6, steps=32))
        belt.merge(box((rb * 0.98, 1.4, 0), (0.6, 2.0, 2.2), region='buckle'))
        out[f'gear.harness.belt.{body}'] = belt
        me = tob.data
        bpy.data.objects.remove(tob, do_unlink=True)
        bpy.data.meshes.remove(me)
    # knee guards (any body)
    out['gear.harness.knee'] = plate(3.2, 3.0, 0.45, curve=0.5, region='strap').transform(lambda q: (q[0] + 2.9, q[1], q[2])).merge(
        tube([(3.3, 0.9, -1.9), (3.3, 0.9, 1.9)], [0.3, 0.3], sides=6, region='buckle'))
    return out


def build_all(trunks):
    out = {}
    for gid, fn in (('mech', mech), ('servo', servo)):
        for where, part in fn().items():
            out[f'gear.{gid}.{where}'] = part
    out.update(harness(trunks))
    # limb gear sits on the right; the left's is the mirror
    for name in list(out):
        if name.split('.')[2] in ('knee', 'shin', 'bracer', 'elbow', 'upper', 'ankle'):
            out[name + '.R'] = out[name]
            out[name + '.L'] = out.pop(name).mirrored()
    return out
