# Pickups and powerups, modelled like the guns (guns.py: a low mesh the game
# draws, a high one baked into its maps). All authored y up, x forward (the
# guns' frame): ammo is drawn that way (render/weapons.js makeAmmo); health,
# armour and the powerups' cores are stood up into the map's z-up frame by
# render/world.js. Sizes as the procedural models they replace.
#
# Pieces: item.<id>.body, and the powerups' moving parts (ANCHORS: pivots).
# Finishes: the guns' ones, plus g_<hex> (glowing), p_<hex> (painted),
# x_<hex> (tinted glass), l_<hex> (a lit liquid).

import math

from mathutils import Matrix

from guns import Gun, ANCHORS

TAU = math.tau


def cage(c, size, cuts=2, deform=None, rot=None):
    """a subdivision cage: a box cut into a grid (cuts per edge), each point
    (u, v, w in -1..1 across it) moved by deform -> (u, v, w), then sized,
    turned and placed (game coordinates)"""
    import bmesh as _bm
    from mathutils import Vector as _V

    def make(bm):
        _bm.ops.create_cube(bm, size=2.0)
        if cuts:
            _bm.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=cuts, use_grid_fill=True)
        R = rot or Matrix.Identity(4)
        for v in bm.verts:
            u = tuple(v.co)
            if deform:
                u = deform(*u)
            p = _V((u[0] * size[0] / 2, u[1] * size[1] / 2, u[2] * size[2] / 2))
            v.co = (R @ p.to_4d()).to_3d() + _V(c)
    return make


def item(iid):
    g = Gun(iid)
    g.prefix = 'item'
    return g


def hexs(c):
    return f'{c:06x}'


# ------------------------------------------------------------------ ammo
def ammo_mg():
    g = item('ammo_mg')
    g.box((0, -3.4, 0), (14, 4.2, 8), 'olive', bevel=0.5)
    g.box((0, -1.1, 0), (14.4, 1.0, 8.4), 'olive', bevel=0.35)
    for x in (-7, 7):
        for z in (-4, 4):
            g.box((x, -3, z), (1.2, 5.2, 1.2), 'brass', bevel=0.3)
    for z in (-4.3, 4.3):
        g.box((0, -1.9, z), (1.6, 1.9, 0.5), 'brass', bevel=0.15)
    for x in (-7.15, 7.15):
        g.box((x, -3.4, 0), (0.5, 0.8, 3.4), 'dark', bevel=0.15)
    g.box((-3.4, -4.2, 4.05), (5, 0.7, 0.15), 'p_d8c070', bevel=0.05, detail=True)
    g.rivets([(-6, -1.0, 4.2), (6, -1.0, 4.2), (-6, -1.0, -4.2), (6, -1.0, -4.2)], (0, 0, 1))
    g.box((0, 0.0, 0), (13, 1.4, 2.6), 'dark', bevel=0.3)  # the belt, on the lid
    for i in range(6):
        x = -5 + i * 2
        g.cyl((x, -0.1, 0), (x, 4.2, 0), 0.9, finish='brass', sides=12, bevel=0.15)
        g.cyl((x, 4.2, 0), (x, 6.4, 0), 0.9, 0.25, finish='p_b87333', sides=12, bevel=0.1)
        g.cyl((x, -0.15, 0), (x, 0.3, 0), 1.0, finish='brass', sides=12, bevel=0.1)
    return g


def ammo_sg():
    g = item('ammo_sg')
    for i in range(6):
        a, r = TAU * i / 6, (3.2 if i else 0)
        x, z = math.cos(a) * r, math.sin(a) * r
        g.cyl((x, -2.9, z), (x, 4.0, z), 1.3, finish='p_c02a20', sides=14, bevel=0.2)
        g.cyl((x, -4.2, z), (x, -2.6, z), 1.42, finish='brass', sides=14, bevel=0.15)
        for k in range(4):
            g.cyl((x, 1.5 + k * 0.6, z), (x, 1.75 + k * 0.6, z), 1.34, finish='p_a01810', sides=14, bevel=0.03, detail=True)
        g.cyl((x, 3.95, z), (x, 4.1, z), 0.9, finish='p_801010', sides=10, bevel=0.03, detail=True)
    g.box((0, -4.7, 0), (10.5, 1.2, 10.5), 'p_c02a20', bevel=0.4)
    for x in (-5, 5):
        for z in (-5, 5):
            g.box((x, -4.7, z), (1.4, 1.7, 1.4), 'brass', bevel=0.3)
    return g


def ammo_gl():
    g = item('ammo_gl')
    for i in range(3):
        cx, cz = (i - 1) * 4.6, (0.6 if i == 1 else -1)
        g.blob([('ellipsoid', (cx, 0, cz), (2.4, 3.0, 2.4))], 'p_4a6a2a', faces=260)
        for k in range(3):  # the pineapple grooves
            g.ring((cx, -1.6 + k * 1.6, cz), (0, 1, 0), 2.35, 0.32, 'p_2e4418', sides=16, tube=6)
        for k in range(6):
            a = TAU * k / 6
            g.box((cx + math.cos(a) * 2.45, 0, cz + math.sin(a) * 2.45), (0.3, 5.4, 0.3), 'p_2e4418', bevel=0.05, detail=True)
        g.cyl((cx, 2.8, cz), (cx, 4.2, cz), 0.85, 1.0, finish='steel', sides=10, bevel=0.15)
        g.ring((cx + 0.95, 3.7, cz), (0, 0, 1), 0.8, 0.2, 'chrome', sides=12, tube=5)
        g.box((cx + 1.3, 2.3, cz), (0.6, 2.8, 0.9), 'steel', bevel=0.15, rot=Matrix.Rotation(0.15, 4, 'Z'))
    return g


def ammo_rl():
    g = item('ammo_rl')
    for i in range(3):
        x = (i - 1) * 4
        g.cyl((x, -4.5, 0), (x, 4.5, 0), 1.2, finish='slate', sides=14, bevel=0.2)
        g.cyl((x, 4.5, 0), (x, 7.6, 0), 1.2, 0.15, finish='p_d02a1a', sides=14, bevel=0.1)
        g.sphere((x + 0.6, 4.9, 0.95), 0.3, 'g_ff3020', sub=1)
        for k in range(3):
            a = k * TAU / 3
            g.box((x + math.cos(a) * 1.5, -3.6, math.sin(a) * 1.5), (2.2, 2.6, 0.3), 'p_d02a1a', bevel=0.1,
                  rot=Matrix.Rotation(-a, 4, 'Y'))
        g.cyl((x, -4.9, 0), (x, -4.4, 0), 0.8, finish='dark', sides=12, bevel=0.1)
    g.box((0, -5.6, 0), (13, 1.0, 4.6), 'slate', bevel=0.35)
    g.box((0, 1.2, 0), (12.6, 0.8, 3.0), 'slate', bevel=0.25)
    for x in (-6.2, 6.2):
        g.box((x, -2, 0), (0.6, 7.4, 0.8), 'slate', bevel=0.2)
    return g


def ammo_lg():
    g = item('ammo_lg')
    g.cyl((0, -4.5, 0), (0, 4.5, 0), 3.4, finish='dark', sides=20, bevel=0.4)
    for y in (-1.5, 1.5):
        g.ring((0, y, 0), (0, 1, 0), 3.45, 0.5, 'p_b8683a', sides=20, tube=8)
    for z in (-1, 1):
        g.box((0, 0, z * 3.5), (1.6, 7, 0.8), 'gunmetal', bevel=0.25)
    g.grille((0, -3, 3.45), (2.4, 2, 0.1), 5, finish='gunmetal')
    g.cyl((0, 4.5, 0), (0, 6.5, 0), 2.6, 2.2, finish='g_6fd8ff', sides=16, bevel=0.2)
    for k in range(6):
        a = TAU * k / 6
        g.cone((math.cos(a) * 2.0, 6.2, math.sin(a) * 2.0), (math.cos(a) * 2.3, 7.6, math.sin(a) * 2.3), 0.35, 'g_6fd8ff', sides=6)
    return g


def ammo_rg():
    g = item('ammo_rg')
    for i in range(4):
        a = TAU * i / 4
        x, z = math.cos(a) * 1.8, math.sin(a) * 1.8
        g.cyl((x, -5.5, z), (x, 5.5, z), 0.9, finish='g_40ff70', sides=12, bevel=0.2)
    for y in (-3, 3):
        g.ring((0, y, 0), (0, 1, 0), 2.8, 0.55, 'steel', sides=20, tube=8)
        g.box((0, y, 3.2), (1.2, 1.2, 0.6), 'dark', bevel=0.2)
    return g


def ammo_pg():
    g = item('ammo_pg')
    g.cyl((0, -3.9, 0), (0, 3.9, 0), 3, finish='x_88ccff', sides=20, bevel=0)
    g.sphere((0, 0, 0), 1.9, 'g_6ad8ff', sub=2)
    g.cyl((0, -3.6, 0), (0, 3.6, 0), 0.7, finish='g_6ad8ff', sides=10, bevel=0.1)
    for y in (-4.3, 4.3):
        g.cyl((0, y - 0.5, 0), (0, y + 0.5, 0), 3.3, finish='white', sides=20, bevel=0.3)
    for k in range(4):
        a = TAU * k / 4 + TAU / 8
        g.box((math.cos(a) * 3.1, 0, math.sin(a) * 3.1), (0.8, 8.6, 0.8), 'gunmetal', bevel=0.25)
    return g


def ammo_bfg():
    g = item('ammo_bfg')
    g.sphere((0, 0, 0), 3, 'g_b0ffb0', sub=3)
    for i in range(4):
        a = TAU * i / 4
        g.box((math.cos(a) * 3.8, 0, math.sin(a) * 3.8), (0.6, 8, 0.6), 'steel', bevel=0.2)
    for y in (-4, 4):
        g.ring((0, y, 0), (0, 1, 0), 3.8, 0.5, 'armor', sides=20, tube=8)
    g.ring((0, 4.2, 0), (0, 1, 0), 2.6, 0.3, 'g_60ff60', sides=20, tube=6)
    return g


# ------------------------------------------------------------------ health
def health_small():
    g = item('health5')
    c = 0x6aff6a
    g.cyl((0, -4.5, 0), (0, 4.5, 0), 3.0, finish=f'l_{hexs(c)}', sides=16, bevel=0)
    g.cyl((0, -4.8, 0), (0, 4.8, 0), 3.35, finish='x_cfe8ff', sides=16, bevel=0)
    for y in (-5.2, 5.2):
        g.cyl((0, y - 0.8, 0), (0, y + 0.8, 0), 3.6, finish='steel', sides=16, bevel=0.3)
    g.ring((0, 0, 0), (0, 1, 0), 5.5, 0.8, 'steel', sides=24, tube=8)
    for a in (0, math.pi):  # spokes from the ring to the vial
        g.box((math.cos(a) * 4.4, 0, math.sin(a) * 4.4), (2.4, 0.7, 0.7), 'steel', bevel=0.2)
    g.sphere((0, 0, 0), 1.6, 'g_ffffff', sub=2)
    return g


def health_canister(amount, c):
    g = item(f'health{amount}')
    s = 1.25 if amount == 50 else 1.0
    g.cyl((0, -9 * s, 0), (0, 9 * s, 0), 8 * s, finish='x_cfe8ff', sides=24, bevel=0)
    g.cyl((0, -8 * s, 0), (0, 8 * s, 0), 5.5 * s, finish=f'l_{hexs(c)}', sides=20, bevel=0)
    for d in (-1, 1):
        y = d * 10.5 * s
        g.cyl((0, y - 1.75 * s, 0), (0, y + 1.75 * s, 0), 9 * s, finish='steel', sides=24, bevel=0.5)
        g.box((0, d * 12.8 * s, 0), (7 * s, 1.4 * s, 7 * s), 'steel', bevel=0.4)
        g.cyl((0, d * 8.3 * s - 0.55, 0), (0, d * 8.3 * s + 0.55, 0), 9.3 * s, finish=f'g_{hexs(c)}', sides=24, bevel=0.1)
        g.rivets([(math.cos(a) * 8.2 * s, y + d * 1.8 * s, math.sin(a) * 8.2 * s) for a in [TAU * k / 8 for k in range(8)]], (0, d, 0))
    for i in range(4):
        a = (i + 0.5) * TAU / 4
        g.box((math.cos(a) * 8.3 * s, 0, math.sin(a) * 8.3 * s), (1.5 * s, 18 * s, 1.5 * s), 'steel', bevel=0.4,
              rot=Matrix.Rotation(-a, 4, 'Y'))
    # the cross floating in the core
    g.box((0, 0, 0), (2.6 * s, 11 * s, 2.6 * s), 'g_ffffff', bevel=0.5)
    g.box((0, 0, 0), (11 * s, 2.6 * s, 2.6 * s), 'g_ffffff', bevel=0.5)
    return g


def health_mega():
    """a blue anatomical heart, low-poly and faceted: two ventricles, the
    atria on top, the aorta's arch and its branches, the pulmonary trunk
    (render/world.js makes it beat)"""
    g = item('mega')
    g.flat = True
    blue, light, vessel = 'p_2a64e0', 'p_8ab8ff', 'p_1a3a9a'
    g.blob([('ellipsoid', (0, -1.0, -1.2), (8.6, 11.0, 8.8)),     # left ventricle (the big one)
            ('ellipsoid', (1.6, 0.6, 4.2), (7.0, 9.0, 6.2)),      # right ventricle
            ('ellipsoid', (0, -9.0, -2.4), (4.2, 4.4, 4.4)),      # the apex
            ('ellipsoid', (-1.4, 8.4, -5.0), (5.6, 4.4, 4.8)),    # left atrium
            ('ellipsoid', (-0.6, 8.0, 5.4), (5.2, 4.8, 4.6))],    # right atrium
           blue, faces=520, res=0.5)
    g.blob([('ellipsoid', (3.0, 6.6, 6.6), (4.0, 3.6, 3.4))], light, faces=120, res=0.5)  # an auricle
    # the aorta: up, arching over, branching
    g.tube([(-0.6, 9.0, -0.6), (-0.6, 13.6, -0.8), (-1.2, 16.4, -3.0), (-1.6, 16.0, -6.8), (-1.4, 12.6, -8.6)], 2.4, vessel, sides=8)
    for z, h in ((-2.0, 3.6), (-4.4, 4.2), (-6.4, 3.4)):
        g.tube([(-1.2, 15.6, z), (-1.0, 15.6 + h, z - 0.4)], 0.9, vessel, sides=6)
    # the pulmonary trunk, forward and to the left
    g.tube([(2.6, 7.6, 2.2), (4.2, 12.6, 1.0), (3.6, 14.2, -2.6)], 2.0, 'p_3a7ae8', sides=8)
    # the venae cavae behind
    g.tube([(-4.0, 6.0, 6.4), (-5.6, 11.6, 6.8), (-5.4, 14.4, 6.6)], 1.6, vessel, sides=7)
    return g


# ------------------------------------------------------------------ armour
def chest_cage(s, k=1.0):
    """a breastplate, front +x: pecs, a waist, shoulders sloping to a collar"""
    def d(u, v, w):
        x = u * (0.55 + 0.45 * (1 - abs(w)) ** 0.5)  # deepest down the middle
        if u > 0 and v > -0.2:
            x += 0.28 * (1 - v * v) * max(0.0, 1 - abs(abs(w) - 0.45) * 2.4)  # pecs
        ww = w * (1 - 0.22 * max(0.0, v) ** 2) * (1 - 0.14 * max(0.0, -v))  # shoulders in, waist in
        return (x, v, ww)
    return cage((0, 0.6 * s, 0), (6.2 * s * k, 16 * s, 17 * s), cuts=2, deform=d)


def pauldron_cage(s, side):
    def d(u, v, w):
        return (u, v + (0.55 * (1 - u * u) * (1 - w * w) if v > 0 else 0.0), w)  # a domed top
    return cage((0, 7.6 * s, side * 10.2 * s), (9 * s, 3.6 * s, 7.2 * s), cuts=2, deform=d)


def armor_shard():
    """a Quake 2 HD style shard: a tapered tile, a raised chamfered frame on
    both faces round a recessed panel"""
    g = item('shard')
    c = 0x60c060
    paint, deep = f'p_{hexs(c)}', 'p_3a7a3a'
    outer = [(6.0, -3.6), (6.0, 3.6), (-6.0, 2.4), (-6.0, -2.4)]  # wider at the top
    inner = [(4.4, -2.3), (4.4, 2.3), (-4.6, 1.3), (-4.6, -1.3)]
    g.prism(outer, -0.7, 1.4, deep, bevel=0.35)  # the core slab
    for x0 in (0.6, -1.3):  # raised frames, front and back
        g.prism(outer, x0, 0.7, paint, bevel=0.3, hole=inner)
    g.prism(inner, -0.9, 1.8, f'g_{hexs(c)}', bevel=0.2)  # the lit panel
    return g


def plate_outline(cx, cy, w, h, cut=0.3):
    """an angular plate outline (y, z) with chamfered corners"""
    a, b = w / 2, h / 2
    k = min(a, b) * cut
    return [(cy - b + k, cx - a), (cy - b, cx - a + k), (cy - b, cx + a - k), (cy - b + k, cx + a),
            (cy + b - k, cx + a), (cy + b, cx + a - k), (cy + b, cx - a + k), (cy + b - k, cx - a)]


def armor_chest(amount, c):
    """a sci-fi cuirass: a smooth shell, angular pectoral plates with screws,
    a sternum T, a raised frame round the abdominal panels, a rolled rim,
    side buckles and shoulder straps (front +x)"""
    g = item(f'armor{amount}')
    heavy = amount == 100
    s = 1.15 if heavy else 1.0
    paint = f'p_{hexs(c)}'
    dark = 'p_' + hexs(int(c * 0) or 0x2a2d33)
    trim = 'p_' + ''.join(f'{max(0, int(int(hexs(c)[i:i + 2], 16) * 0.62)):02x}' for i in (0, 2, 4))
    g.subd(chest_cage(s), paint, crease=0.1)  # the shell
    sc = lambda pts: [(y * s, z * s) for y, z in pts]  # noqa: E731
    F = 3.35 * s  # (the shell's front)
    # pectoral plates: angular, tilted out to each side
    for side in (-1, 1):
        pts = [(9.4, 1.4), (9.4, 6.8), (7.2, 8.2), (2.4, 8.0), (1.0, 6.2), (2.0, 1.8)]
        pts = [(y, side * z) for y, z in pts]
        if side < 0:
            pts = list(reversed(pts))
        g.prism(sc(pts), F - 0.3 * s, 1.2 * s, paint, bevel=0.3, rot=Matrix.Rotation(side * -0.28, 4, 'Y'), at=(0, 0, 0))
        g.screws([(F + 0.95 * s, y * s, side * z * s) for y, z in ((8.4, 2.4), (8.4, 6.0), (3.0, 3.0))], (1, 0, 0), r=0.32)
    # the sternum: a T between the plates
    g.prism(sc([(10.0, -1.8), (10.0, 1.8), (8.6, 1.8), (8.6, 0.8), (4.2, 0.5), (4.2, -0.5), (8.6, -0.8), (8.6, -1.8)]), F, 0.9 * s, trim, bevel=0.25)
    g.screws([(F + 0.95 * s, 9.3 * s, z * s) for z in (-1.1, 1.1)], (1, 0, 0), r=0.28)
    # a raised piping frame round the abdomen: a loop of tube on the shell
    loop = [(2.8, 0.0), (1.6, -5.6), (-3.0, -6.6), (-7.0, -4.8), (-7.6, 0.0), (-7.0, 4.8), (-3.0, 6.6), (1.6, 5.6), (2.8, 0.0)]
    g.tube([(F - 0.1 * s, y * s, z * s) for y, z in loop], 0.55 * s, trim, sides=8)
    # the abdominal panels inside it: two upper, one lower
    for side in (-1, 1):
        g.prism(sc(plate_outline(side * 3.0, -0.6, 4.4, 3.4)), F - 0.3 * s, 0.9 * s, paint, bevel=0.25)
        g.screws([(F + 0.65 * s, -0.6 * s, side * 4.4 * s)], (1, 0, 0), r=0.26)
    g.prism(sc(plate_outline(0, -4.8, 5.2, 3.2)), F - 0.3 * s, 0.9 * s, paint, bevel=0.25)
    # the rolled rim round the bottom of the shell
    rim = [(-8.3, 0)]
    g.ring((0, -8.6 * s, 0), (0, 1, 0), 8.0 * s, 0.75 * s, trim, sides=40, tube=8)
    # side buckles and shoulder straps
    for side in (-1, 1):
        for y in (2.0, -4.0):
            g.box((0.6 * s, y * s, side * 8.3 * s), (2.6 * s, 1.2 * s, 1.0 * s), dark, bevel=0.25)
            g.box((0.6 * s, y * s, side * 8.9 * s), (1.6 * s, 1.6 * s, 0.5 * s), 'steel', bevel=0.2)
        g.box((0, 9.6 * s, side * 4.6 * s), (7.4 * s, 0.9 * s, 2.0 * s), dark, bevel=0.25)
        g.box((2.6 * s, 10.0 * s, side * 4.6 * s), (1.0 * s, 1.0 * s, 2.4 * s), 'steel', bevel=0.2)
    # the core light in the sternum
    g.cyl((F + 0.6 * s, 6.6 * s, 0), (F + 1.2 * s, 6.6 * s, 0), 0.9 * s, finish=f'g_{hexs(c)}', sides=6, bevel=0.15)
    if heavy:  # pauldrons and spikes on the heavy armour
        for side in (-1, 1):
            g.subd(pauldron_cage(s, side), paint, crease=0.2)
            g.cone((0, 9.4 * s, side * 10.8 * s), (0, 15.5 * s, side * 14.5 * s), 1.6, 'steel', sides=8)
    return g


# ------------------------------------------------------------------ powerups
# Quake 3's way: a chunky emblem that spins upright inside a glassy shell
# (render/world.js adds the shell, the glow and the light), facing +x.

def wing(g, side, scale, cols, rows=3, up=0.0):
    """broad layered feathers fanning out to the side (z) and up"""
    for row in range(rows):
        n = 6 - row
        L = (12 - row * 3.5) * scale
        w = (2.6 - row * 0.3) * scale
        for f in range(n):
            a = 0.1 + f * 0.2 + row * 0.06 + up
            r0 = (2.5 + row * 0.5) * scale
            tip = (-math.cos(a) * L * 0.35 - row * 0.6, (1.0 + row * 0.9) * scale + math.sin(a) * L * 0.75, side * (r0 + math.cos(a) * L * 0.85))
            mid = (tip[0] / 2, ((1.0 + row * 0.9) * scale + tip[1]) / 2, (side * r0 + tip[2]) / 2)
            ang = math.atan2(tip[1] - (1.0 + row * 0.9) * scale, abs(tip[2]) - r0)
            g.box(mid, (0.7 * scale, w, L), cols[row], bevel=0.3 * scale,
                  rot=Matrix.Rotation(side * ang, 4, 'X'))


def quad():
    g = item('quad')
    blue, glow = 'p_2a5ce8', 'g_7aa8ff'
    # a clean heavy Q: a smooth ring, a tapered tail sweeping out of it
    g.ring((0, 0, 0), (1, 0, 0), 6.6, 2.3, blue, sides=48, tube=16)
    g.cyl((-0.6, 0, 0), (0.6, 0, 0), 4.5, finish=glow, sides=32, bevel=0.3)

    def tail(u, v, w):  # narrowing to its end
        return (u, v, w * (1 - 0.45 * (v + 1) / 2))
    g.subd(cage((0, -6.6, 5.0), (4.2, 9.0, 3.4), cuts=2, deform=tail, rot=Matrix.Rotation(-0.75, 4, 'X')), blue, crease=0.4)
    for k in range(8):
        a = TAU * k / 8 + TAU / 16
        y, z = math.cos(a), math.sin(a)
        g.cone((0, y * 8.3, z * 8.3), (0, y * 12.0, z * 12.0), 1.2, 'p_9ab8ff', sides=12)
    ANCHORS['quad'] = dict(parts={})
    return g


def battlesuit():
    g = item('battlesuit')
    gold, trim = 'p_ffc830', 'p_8a5a10'
    g.subd(chest_cage(1.0, 1.1), gold, crease=0.15)
    for side in (-1, 1):
        g.subd(pauldron_cage(1.0, side), gold, crease=0.2)
        g.ring((0, 7.0, side * 10.2), (0, 1, 0), 4.6, 0.45, trim, sides=28, tube=8)
    g.cyl((0, 7.6, 0), (0, 10.8, 0), 3.0, finish=trim, sides=24, bevel=0.3)  # the neck seal

    def helm(u, v, w):  # rounded, narrowing to the jaw
        return (u * (1 - 0.15 * max(0.0, -v)), v, w * (0.9 + 0.1 * (1 - v * v)))
    g.subd(cage((0, 14.0, 0), (9.6, 9.0, 8.6), cuts=2, deform=helm), gold, crease=0.1)
    g.box((4.2, 14.4, 0), (1.4, 1.3, 6.4), 'g_ffe080', bevel=0.4)
    g.subd(cage((-0.4, 18.6, 0), (7.0, 1.6, 1.0), cuts=1), trim, crease=0.4)
    g.cyl((2.6, 3.2, 0), (4.0, 3.2, 0), 2.4, finish='g_ffe080', sides=6, bevel=0.25)
    ANCHORS['battlesuit'] = dict(parts={})
    return g


def feather(g, root, ang, length, width, col, side=1, lift=0.0):
    """one clean tapered feather from root, fanned by ang (radians from the
    side axis towards up), a little curl"""
    def d(u, v, w):
        t = (w + 1) / 2  # 0 root .. 1 tip
        return (u * (1 - 0.6 * t), v * (1 - 0.75 * t ** 1.5) + 0.25 * t * t, w)
    R = Matrix.Rotation(-side * ang, 4, 'X') @ Matrix.Rotation(lift, 4, 'Y')
    c = (root[0], root[1] + math.sin(ang) * length / 2, root[2] + side * math.cos(ang) * length / 2)
    g.subd(cage(c, (0.8, width, length), cuts=2, deform=d, rot=R), col, crease=0.3)


def wing(g, side, scale, cols):
    """three rows of feathers fanning out to the side (z) and up"""
    for row in range(3):
        n = 6 - row
        for f in range(n):
            ang = 0.15 + f * 0.24 + row * 0.08
            L = (12 - row * 3.6) * scale * (1 - f * 0.06)
            feather(g, (-0.4 - row * 0.5, (0.8 + row * 0.6) * scale, side * (2.0 + row * 0.4) * scale), ang, L,
                    (2.6 - row * 0.3) * scale, cols[row], side, lift=0.1 * row)


def haste():
    g = item('haste')
    gold, dark = 'p_ffb030', 'p_6a3a10'

    def shaft(u, v, w):
        return (u * (1 - 0.15 * (1 - abs(w))), v, w)

    def foot(u, v, w):  # the toe rounds down
        return (u, v * (1 - 0.35 * max(0.0, u)), w * (1 - 0.25 * max(0.0, u) ** 2))
    g.subd(cage((-2.2, 3.2, 0), (7.4, 10.0, 7.0), cuts=2, deform=shaft), gold, crease=0.1)
    g.subd(cage((2.4, -3.2, 0), (13.0, 5.2, 7.0), cuts=2, deform=foot), gold, crease=0.1)
    g.subd(cage((2.2, -6.2, 0), (14.0, 1.6, 7.6), cuts=1), dark, crease=0.6)  # the sole
    g.ring((-2.2, 8.3, 0), (0, 1, 0), 3.9, 0.55, dark, sides=32, tube=8)  # the cuff
    for y in (1.0, 4.5):
        g.ring((-2.2, y, 0), (0, 1, 0), 3.85, 0.3, 'g_ffe080', sides=32, tube=6)
    for s in (-1, 1):  # wings at the ankle
        wing(g, s, 0.7, ['p_fff0c0', 'p_ffd870', 'g_ffe080'])
    ANCHORS['haste'] = dict(parts={})
    return g


def invis():
    g = item('invis')
    g.sphere((0, 0, 0), 10, 'x_dde8ff', sub=4)
    g.ring((0, 0, 0), (0, 1, 0), 10.1, 0.5, 'chrome', sides=40, tube=6)
    g.use('eye')
    g.sphere((0, 0, 0), 5, 'white', sub=3)
    g.sphere((3.6, 0, 0), 2.6, 'g_c8d8ff', sub=2, scale=(0.5, 1, 1))
    g.sphere((4.6, 0, 0), 1.2, 'bore', sub=2, scale=(0.4, 1, 1))
    ANCHORS['invis'] = dict(parts={'eye': [0, 0, 0]})
    return g


def regen():
    g = item('regen')
    red, deep = 'p_e02030', 'p_901018'
    # a clean bevelled cross, a beating heart set in its middle
    g.subd(cage((0, 0, 0), (4.4, 20, 7.2), cuts=1), red, crease=0.55)
    g.subd(cage((0, 0, 0), (4.4, 7.2, 20), cuts=1), red, crease=0.55)
    g.subd(cage((-0.8, 0, 0), (4.0, 21, 8.0), cuts=1), deep, crease=0.6)
    g.subd(cage((-0.8, 0, 0), (4.0, 8.0, 21), cuts=1), deep, crease=0.6)
    g.use('heart')

    def heart(u, v, w):
        # two lobes on top with a cleft between them, a point below
        v2 = v - 0.35 * (1 - min(1.0, abs(w) * 1.6)) * v if v > 0 else v
        w2 = w * (1 + v * 0.55) if v < 0 else w
        return (u * (0.75 + 0.25 * (1 - abs(w))), v2, w2)
    g.subd(cage((2.8, 0.4, 0), (3.2, 6.6, 7.0), cuts=2, deform=heart), 'g_ff6070')
    ANCHORS['regen'] = dict(parts={'heart': [0, 0, 0]})
    return g


def flight():
    g = item('flight')
    g.sphere((0, 0, 0), 3.4, 'g_d8b0ff', sub=3)

    def body(u, v, w):
        return (u * (1 - 0.3 * abs(v)), v, w * (1 - 0.3 * abs(v)))
    g.subd(cage((0, 0, 0), (3.2, 10, 3.2), cuts=1, deform=body), 'p_8040d0', crease=0.2)
    for side, part in ((1, 'wingR'), (-1, 'wingL')):
        g.use(part)
        wing(g, side, 1.0, ['p_9050e8', 'p_b888ff', 'g_e0c8ff'])
    ANCHORS['flight'] = dict(parts={'wingR': [0, 0, 0], 'wingL': [0, 0, 0]})
    return g


ITEMS = [ammo_mg, ammo_sg, ammo_gl, ammo_rl, ammo_lg, ammo_rg, ammo_pg, ammo_bfg,
         health_small, lambda: health_canister(25, 0xffe040), lambda: health_canister(50, 0xff9a30), health_mega,
         armor_shard, lambda: armor_chest(25, 0x60c060), lambda: armor_chest(50, 0xf0c020), lambda: armor_chest(100, 0xe0302a),
         quad, battlesuit, haste, invis, regen, flight]
