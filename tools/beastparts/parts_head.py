# Heads, sculpted in metaballs (sculpt.py) in the head joint's frame
# (render/models.js buildHead: the neck's top at the origin, x forward, the
# skull around y 6). Each kind's skull blob is cut into the skull and the
# snout (what lies past the snout pivot: the sculpt's snout sliders stretch
# it); the jaw is its own blob (it opens with the mouth); noses, beaks and
# lips are crisp lofts. The eyes are real (render/models.js puts eyeballs,
# pupils and lids at the anchors), sat in sockets the skull leaves for them.
#
# Pieces: head.<kind>.skull / .snout / .nose / .jaw (+ .lips, .disc)
# Regions: fur (the head's coat), muzzle (belly colour), patch (accent:
# a panda's eye patches), accent, nose, pink, beak, beak_lo, dark
# Anchors (beastparts.json): eye [x, y, z, r], eyeYaw, ear [x, z, topY],
# jaw [x, y, how], pivot, mouthY

import math

import sculpt
from lib import Part, ring, tube, keys, lerp
from mathutils import Vector

# per kind: the anchors render/models.js reads (beastparts.json)
ANCHORS = {}


def xloft(st, sides=10, n=2.2, region='fur', regions=None):
    rings = [ring((x, cy, 0.0), (0, 1, 0), (0, 0, 1), hh, hw, sides, n) for x, cy, hh, hw in st]
    return Part().loft(rings, region=region, regions=regions)


def blob(name, elems, res=0.32):
    b = sculpt.Blob(name, resolution=res)
    for e in elems:
        kind = e[0]
        if kind == 'ell':
            b.ellipsoid(e[1], e[2], rot=e[3] if len(e) > 3 else None)
        elif kind == 'cap':
            b.capsule(e[1], e[2], e[3])
        elif kind == 'ball':
            b.ball(e[1], e[2])
        elif kind == 'neg':
            b.ball(e[1], e[2], neg=True)
        elif kind == 'negell':
            b.ellipsoid(e[1], e[2], neg=True)
    return b


def sym(elems):
    """('...', c, ...) with c[2] != 0 gets its mirror image"""
    out = []
    for e in elems:
        out.append(e)
        c = e[1]
        if isinstance(c, tuple) and c[2] != 0 and e[0] != 'cap':
            m = list(e)
            m[1] = (c[0], c[1], -c[2])
            if len(e) > 3 and e[0] == 'ell' and e[3]:
                ax, ang = e[3]
                m[3] = ((-ax[0], -ax[1], ax[2]), ang)
            out.append(tuple(m))
        elif e[0] == 'cap' and (e[1][2] != 0 or e[2][2] != 0):
            out.append(('cap', (e[1][0], e[1][1], -e[1][2]), (e[2][0], e[2][1], -e[2][2]), e[3]))
    return out


def realize_cut(name, elems, bones, faces, region_fn, res=0.32):
    """blob -> mesh -> pieces {piece: Part} (head frame: identity)"""
    from mathutils import Matrix
    b = blob(name, sym(elems), res)
    ob = b.realize(faces=faces, voxel=0.28, smooth=1)
    I = Matrix.Identity(4)
    bs = []
    for piece, (a, z) in bones.items():
        # (the coat's pattern wraps round the head's upright axis, as on a
        # round skull: stripes run over it, no whorl at the back)
        bs.append(sculpt.Bone(piece, a, z, I, region=(lambda c, piece=piece: region_fn(c, piece)), uv=((0, -2, 0), (0, 14, 0))))
    out = sculpt.cut(ob, bs)
    sculpt.remove(ob)
    return out


def realize_head(name, skull, jaw_elems, bones, faces, region_fn, mouth_y, hinge_x, throat=(3.0, 2.6), res=0.32):
    """one head: skull, snout, jaw and a throat sculpted as one surface (no
    seams to show), then split along the lip line (a clean cut at mouth_y)
    so the jaw (what lies below it, in front of the hinge) can still open.
    The throat runs from under the skull down into the neck, so the head
    sits on it, not on a stick. -> {piece: Part} incl. 'jaw'"""
    from mathutils import Matrix
    r, depth = throat
    elems = list(skull) + list(jaw_elems) + [('cap', (-1.2, 4.8, 0), (-0.6, -depth, 0), r)]
    b = blob(name, sym(elems), res)
    ob = b.realize(faces=faces, voxel=0.28, smooth=1)
    sculpt.bisect(ob, mouth_y)
    I = Matrix.Identity(4)
    in_jaw = lambda c: c[1] < mouth_y and c[0] > hinge_x - 0.3  # noqa: E731
    bs = []
    for piece, (a, z) in bones.items():
        bs.append(sculpt.Bone(piece, a, z, I, region=(lambda c, piece=piece: region_fn(c, piece)), uv=((0, -2, 0), (0, 14, 0)),
                              clip=lambda c: not in_jaw(c)))
    bs.append(sculpt.Bone('jaw', (hinge_x, mouth_y - 0.6, 0), (hinge_x + 8, mouth_y - 0.6, 0), I,
                          region=lambda c: region_fn(c, 'jaw') or 'muzzle', uv=((0, -2, 0), (0, 14, 0)), clip=in_jaw))
    out = sculpt.cut(ob, bs)
    sculpt.remove(ob)
    return out


def eye_sockets(eye):
    x, y, z, r = eye
    return [('neg', (x - r * 0.35, y, z), r * 1.05)]


# ------------------------------------------------------------------ kinds
def canine(kind):
    fox = kind == 'fox'
    k = 0.9 if fox else 1.0
    eye = (4.5, 7.7, 2.5, 1.15) if fox else (4.7, 7.6, 2.65, 1.2)
    skull = [
        ('ell', (-0.6, 7.2, 0), (5.0 * k, 4.4 * k, 4.4 * k)),        # cranium
        ('ell', (2.5, 8.3, 0), (2.6, 2.1, 3.3 * k)),                  # forehead
        ('ell', (4.0, 9.0, 2.0), (1.6, 0.85, 1.5), ((1, 0, 0), -0.2)),  # brow ridge
        ('ell', (2.3, 5.6, 3.2 * k), (2.6, 2.0, 1.6)),                # cheekbone
        ('ell', (-0.7, 4.3, 3.7 * k), (3.0, 3.0, 2.0 * (1.15 if fox else 1))),  # cheek ruff
        ('ell', (-1.4, 2.4, 0), (3.6, 2.6, 3.4 * k)),                 # throat
        ('cap', (3.6, 6.1, 0), (11.2 * k + (0.6 if fox else 0), 4.75, 0), 1.75 * (0.82 if fox else 1)),  # bridge
        ('ell', (7.9 * k + 0.4, 3.35, 0.95 * k), (4.4 * k, 1.5 * k, 1.4 * k)),  # upper lip
        ('ball', (11.5 * k + (0.6 if fox else 0), 4.05, 0), 1.45 * k),          # snout tip
    ] + eye_sockets(eye)
    tipx = 11.5 * k + (0.6 if fox else 0)

    def reg(c, piece):
        x, y, z = c
        if piece == 'snout':
            return 'muzzle' if y < 4.1 + 0.2 * max(0, 6 - x) or (abs(z) > 1.3 and y < 4.8) else None
        if y < 3.6 or (abs(z) > 3.0 * k and y < 5.0 and x > -3):
            return 'muzzle'
        return None
    pieces = realize_head(f'head_{kind}', skull, [
        ('cap', (2.6, 1.3, 0), (10.4 * k, 1.4, 0), 0.85 * k),
        ('ell', (4.2, 1.2, 0), (2.8, 1.15, 2.3 * k)),
    ], {'skull': ((-4, 7, 0), (2.5, 6.8, 0)), 'snout': ((5.2, 4.6, 0), (tipx, 4.2, 0))}, 1120, reg, 1.95, 1.5)
    nose = xloft([(tipx + 0.5, 4.75, 0.7, 0.95), (tipx + 1.1, 4.8, 0.8, 1.0), (tipx + 1.6, 4.6, 0.5, 0.65)], region='nose')
    jaw = pieces
    ANCHORS[kind] = dict(whisk=[8.6 * k, 3.4, 1.7 * k], mouth=[5.0, 10.4, 1.95, 1.2] if not fox else [4.6, 10.0, 2.05, 1.0], eye=eye, eyeYaw=1.15, ear=[-1.0, 3.8 * k, 11.4 if not fox else 10.9], jaw=[1.5, 1.2, 'drop'], pivot=3.8)
    return {'skull': pieces['skull'], 'snout': pieces['snout'], 'nose': nose, 'jaw': jaw['jaw']}


def ursine(kind):
    panda = kind == 'panda'
    eye = (4.5, 7.4, 2.8, 0.95)
    skull = [
        ('ell', (-0.4, 7.0, 0), (5.2, 4.8, 5.2)),
        ('ell', (2.4, 8.2, 0), (2.8, 2.4, 3.8)),
        ('ell', (1.6, 4.9, 3.9), (3.2, 3.0, 2.3)),     # cheeks
        ('ell', (-1.2, 2.4, 0), (3.8, 2.8, 4.0)),      # throat
        ('ell', (6.0, 4.1, 0), (3.4, 2.4, 2.8)),       # muzzle
        ('ell', (8.1, 4.3, 0), (1.9, 1.8, 2.1)),
    ] + eye_sockets(eye)

    def reg(c, piece):
        x, y, z = c
        if panda and math.dist((x, y, abs(z)), (eye[0] - 0.4, eye[1] - 0.3, eye[2])) < 2.5:
            return 'patch'
        if piece == 'snout' or (x > 4.2 and y < 6.2):
            return 'muzzle'
        if y < 3.4:
            return 'muzzle'
        return None
    pieces = realize_head(f'head_{kind}', skull, [('ell', (4.4, 1.6, 0), (3.4, 1.15, 2.4)), ('ell', (2.2, 1.6, 0), (2.4, 1.4, 3.0))], {'skull': ((-4, 7, 0), (2.4, 7, 0)), 'snout': ((5.6, 4.3, 0), (8.6, 4.4, 0))}, 1060, reg, 1.85, 1.5)
    nose = xloft([(9.2, 4.95, 0.75, 1.25), (9.9, 5.0, 0.85, 1.35), (10.4, 4.8, 0.55, 0.9)], region='nose')
    jaw = pieces
    ANCHORS[kind] = dict(whisk=[7.6, 3.9, 2.4], mouth=[4.2, 7.6, 1.85, 1.7], eye=eye, eyeYaw=1.2, ear=[-1.0, 4.4, 11.5], jaw=[1.5, 1.2, 'drop'], pivot=3.6)
    return {'skull': pieces['skull'], 'snout': pieces['snout'], 'nose': nose, 'jaw': jaw['jaw']}


def feline():
    eye = (4.6, 7.7, 2.5, 1.1)
    skull = [
        ('ell', (-0.5, 7.2, 0), (4.9, 4.5, 4.8)),
        ('ell', (2.4, 8.3, 0), (2.4, 2.1, 3.4)),
        ('ell', (0.4, 4.6, 4.2), (2.8, 2.9, 2.3)),      # cheek ruff (sideburns)
        ('ell', (2.6, 5.6, 3.0), (2.4, 1.8, 1.8)),      # cheekbone
        ('ell', (-1.2, 2.5, 0), (3.4, 2.5, 3.6)),
        ('cap', (3.5, 6.7, 0), (6.4, 5.4, 0), 1.45),    # bridge
        ('ell', (6.3, 4.0, 1.15), (1.7, 1.35, 1.35)),   # whisker pads
    ] + eye_sockets(eye)

    def reg(c, piece):
        x, y, z = c
        if piece == 'snout' and y < 5.0:
            return 'muzzle'
        if abs(z) > 3.4 and y < 5.6:
            return 'muzzle'
        if y < 3.2:
            return 'muzzle'
        return None
    pieces = realize_head('head_cat', skull, [('ell', (4.4, 1.7, 0), (2.4, 1.1, 1.8)), ('ell', (2.4, 1.8, 0), (2.2, 1.3, 2.6))], {'skull': ((-4, 7, 0), (2.6, 7, 0)), 'snout': ((5.2, 4.8, 0), (7.6, 4.4, 0))}, 1060, reg, 2.35, 1.5)
    nose = xloft([(7.1, 5.0, 0.55, 0.95), (7.7, 5.0, 0.6, 0.9), (8.1, 4.75, 0.35, 0.45)], region='pink')
    jaw = pieces
    ANCHORS['cat'] = dict(whisk=[6.8, 4.0, 1.9], mouth=[4.6, 7.2, 2.35, 1.1], eye=eye, eyeYaw=1.25, ear=[-1.0, 3.8, 11.5], jaw=[1.5, 1.2, 'drop'], pivot=4.2)
    return {'skull': pieces['skull'], 'snout': pieces['snout'], 'nose': nose, 'jaw': jaw['jaw']}


def boar():
    eye = (4.0, 7.7, 3.0, 0.9)
    skull = [
        ('ell', (-0.8, 7.2, 0), (5.0, 4.6, 4.6)),
        ('ell', (1.8, 8.0, 0), (3.0, 2.4, 3.6)),
        ('ell', (2.0, 3.8, 3.3), (3.0, 2.6, 2.0)),       # jowls
        ('ell', (-1.4, 2.4, 0), (3.8, 2.8, 3.8)),
        ('cap', (3.0, 5.6, 0), (8.4, 4.1, 0), 2.6),      # the long snout
    ] + eye_sockets(eye)

    def reg(c, piece):
        x, y, z = c
        return 'muzzle' if y < 2.8 else None
    pieces = realize_head('head_boar', skull, [('ell', (4.2, 1.5, 0), (3.6, 1.3, 2.6)), ('ell', (2.0, 1.6, 0), (2.4, 1.5, 3.2))], {'skull': ((-4, 7, 0), (2.4, 7, 0)), 'snout': ((5.6, 4.6, 0), (8.6, 4.2, 0))}, 1000, reg, 1.75, 1.5)
    # the flat snout disc (nostrils: render/models.js)
    disc = xloft([(8.6, 4.0, 2.9, 3.0), (9.4, 3.95, 3.15, 3.25), (9.9, 3.9, 3.0, 3.1)], sides=12, n=2.1, region='pink')
    jaw = pieces
    ANCHORS['boar'] = dict(whisk=[8.0, 3.2, 2.6], mouth=[4.4, 8.2, 1.75, 1.6], eye=eye, eyeYaw=1.0, ear=[-1.4, 4.0, 11.5], jaw=[1.5, 1.2, 'drop'], pivot=5.0)
    return {'skull': pieces['skull'], 'snout': pieces['snout'], 'nose': disc, 'jaw': jaw['jaw']}


def rabbit():
    eye = (3.6, 7.5, 3.25, 1.45)
    skull = [
        ('ell', (-0.2, 6.9, 0), (4.8, 4.7, 4.4)),
        ('ell', (2.9, 4.4, 2.4), (2.6, 2.4, 2.0)),   # puffy cheeks
        ('ell', (5.2, 4.3, 0), (1.9, 1.9, 2.1)),     # muzzle
        ('ell', (-1.2, 2.6, 0), (3.2, 2.4, 3.4)),
    ] + eye_sockets(eye)

    def reg(c, piece):
        x, y, z = c
        if piece == 'snout' or (x > 1.8 and y < 5.4):
            return 'muzzle'
        return 'muzzle' if y < 3.0 else None
    pieces = realize_head('head_rabbit', skull, [('ell', (3.4, 1.8, 0), (2.4, 1.0, 1.8))], {'skull': ((-4, 7, 0), (2.0, 7, 0)), 'snout': ((4.6, 4.3, 0), (6.6, 4.4, 0))}, 940, reg, 2.25, 1.5)
    nose = xloft([(6.6, 4.95, 0.5, 0.7), (7.2, 4.95, 0.55, 0.75), (7.6, 4.8, 0.3, 0.4)], region='pink')
    jaw = pieces
    ANCHORS['rabbit'] = dict(whisk=[6.0, 4.0, 1.9], mouth=[4.0, 6.4, 2.25, 0.9], eye=eye, eyeYaw=0.75, ear=[-1.2, 2.4, 11.4], jaw=[1.5, 1.2, 'drop'], pivot=4.0)
    return {'skull': pieces['skull'], 'snout': pieces['snout'], 'nose': nose, 'jaw': jaw['jaw']}


def owl():
    eye = (4.4, 7.5, 2.35, 1.55)
    skull = [
        ('ell', (-0.4, 7.0, 0), (5.0, 5.1, 5.3)),
        ('ell', (2.8, 7.0, 0), (2.0, 4.6, 4.9)),        # the face disc
        ('ell', (-1.0, 2.6, 0), (3.6, 2.6, 4.0)),
        ('negell', (5.6, 7.4, 2.4), (1.2, 2.4, 2.4)),   # the disc dishes round each eye
    ] + eye_sockets(eye)

    def reg(c, piece):
        x, y, z = c
        if x > 2.6 and abs(z) < 4.6 and 3.0 < y < 11.0:
            # the pale disc, ringed and browed in the accent colour
            if y > 8.7 and abs(z) < 4.0 and y < 9.6 + 0.35 * abs(z):
                return 'accent'
            return 'muzzle'
        return None
    pieces = realize_cut('head_owl', skull, {'skull': ((-4, 7, 0), (3, 7, 0))}, 840, reg)
    beak = tube([(5.0, 6.6, 0), (6.4, 6.0, 0), (6.9, 4.7, 0), (6.5, 3.8, 0)], [0.9, 0.75, 0.45, 0.05], sides=6, n=2.2, region='beak')
    lower = tube([(5.2, 4.7, 0), (6.0, 4.3, 0), (6.3, 3.9, 0)], [0.6, 0.4, 0.05], sides=5, region='beak_lo')
    ANCHORS['owl'] = dict(mouth=[5.4, 6.4, 4.5, 0.45], eye=eye, eyeYaw=1.4, ear=[-0.6, 3.6, 11.8], jaw=[5.2, 4.7, 'hinge'], pivot=5.4)
    return {'skull': pieces['skull'], 'nose': beak, 'jaw': lower}


def hawk():
    eye = (4.2, 7.6, 2.6, 1.15)
    skull = [
        ('ell', (-1.0, 7.2, 0), (4.8, 4.2, 4.0)),
        ('ell', (3.3, 8.8, 2.0), (2.0, 1.0, 1.6), ((1, 0, 0), 0.25)),  # the hard brow
        ('ell', (2.0, 5.6, 2.6), (2.6, 2.2, 1.6)),
        ('ell', (-1.6, 2.6, 0), (3.4, 2.6, 3.4)),
        ('ell', (2.6, 6.6, 0), (2.4, 2.4, 2.6)),
    ] + eye_sockets(eye)

    def reg(c, piece):
        x, y, z = c
        return 'muzzle' if y < 4.6 and x > -2 else None
    pieces = realize_cut('head_hawk', skull, {'skull': ((-4, 7, 0), (3, 7, 0))}, 780, reg)
    pts = [(4.4, 5.0, 0), (6.6, 5.2, 0), (8.4, 4.8, 0), (9.6, 3.8, 0), (10.0, 2.6, 0), (9.6, 1.6, 0)]
    beak = tube(pts, [(1.6, 2.0), (1.35, 1.75), (1.05, 1.35), (0.75, 0.95), (0.42, 0.55), (0.06, 0.08)], sides=8, n=2.2, region='beak')
    cere = xloft([(4.0, 5.0, 1.7, 1.7), (4.7, 5.0, 1.9, 1.85), (5.3, 5.0, 1.6, 1.6)], region='beak_lo')
    lower = tube([(4.8, 3.3, 0), (6.8, 3.0, 0), (8.4, 3.1, 0)], [(1.2, 1.0), (0.8, 0.7), (0.1, 0.1)], sides=6, region='beak_lo')
    ANCHORS['hawk'] = dict(mouth=[5.0, 7.6, 3.4, 0.6], eye=eye, eyeYaw=0.95, ear=[-1.0, 3.6, 11.2], jaw=[4.8, 3.3, 'hinge'], pivot=4.4)
    return {'skull': pieces['skull'], 'nose': beak.merge(cere), 'jaw': lower}


def frog():
    """a wide, flat head that runs straight into the shoulders, eyes bulging
    at its front corners, a wide mouth"""
    eye = (4.2, 7.0, 4.4, 1.8)
    skull = [
        ('ell', (1.4, 3.6, 0), (6.0, 3.4, 7.4)),       # the flat dome
        ('ell', (-1.8, 2.2, 0), (4.2, 3.6, 6.2)),      # the back, down into the neck
        ('ball', (3.6, 6.3, 4.4), 2.3),               # eye bulges
        ('ell', (2.0, 1.4, 0), (5.0, 1.4, 6.6)),       # the upper lip line
        ('ell', (0.0, -0.4, 0), (4.0, 2.2, 5.6)),      # throat
    ]

    def reg(c, piece):
        x, y, z = c
        return 'muzzle' if y < 1.5 else None
    pieces = realize_head('head_frog', skull, [('ell', (3.4, 0.1, 0), (5.0, 1.2, 6.4)), ('ell', (0.6, -0.3, 0), (3.8, 1.5, 5.8))], {'skull': ((-3, 3, 0), (6, 3, 0))}, 1120, reg, 0.95, 3.0)
    jaw = pieces
    ANCHORS['frog'] = dict(whisk=[6.6, 2.0, 4.0], mouth=[-1.0, 7.4, 0.95, 5.4], eye=eye, eyeYaw=0.6, ear=[-1.0, 4.6, 7.4], jaw=[3.0, 0.6, 'drop'], pivot=5.0)
    return {'skull': pieces['skull'], 'jaw': jaw['jaw']}


def croc():
    eye = (2.9, 9.4, 3.0, 1.25)
    skull = [
        ('ell', (0.0, 5.2, 0), (5.0, 3.8, 5.0)),
        ('ball', (2.6, 8.8, 3.0), 1.9),                # eye bumps
        ('ell', (9.2, 3.7, 0), (6.4, 1.6, 3.4)),       # the long flat snout
        ('ell', (14.4, 3.7, 0), (1.7, 1.4, 2.8)),      # its wide tip
        ('ball', (15.2, 4.9, 1.2), 0.75),              # nostril bumps
        ('ell', (-1.0, 2.0, 0), (3.6, 2.0, 4.2)),
    ]

    def reg(c, piece):
        x, y, z = c
        return 'muzzle' if y < 2.7 else None
    pieces = realize_head('head_croc', skull, [('ell', (8.6, 1.3, 0), (7.2, 1.0, 3.0)), ('ell', (14.0, 1.4, 0), (1.8, 0.9, 2.6)), ('ell', (2.0, 1.4, 0), (3.6, 1.4, 3.8))], {'skull': ((-3, 6, 0), (3, 6, 0)), 'snout': ((6, 3.7, 0), (15, 3.7, 0))}, 1120, reg, 2.15, 7.5)
    jaw = pieces
    ANCHORS['croc'] = dict(whisk=[12.5, 3.2, 2.9], mouth=[4.0, 15.4, 2.15, 2.5], eye=eye, eyeYaw=0.6, ear=[-1.0, 3.6, 9.4], jaw=[7.5, 1.0, 'drop'], pivot=4.5)
    return {'skull': pieces['skull'], 'snout': pieces['snout'], 'jaw': jaw['jaw']}


def fish():
    # the koi's big round head; its lips, eyes and gills stay procedural
    skull = [
        ('ell', (1.6, 6.0, 0), (8.6, 6.6, 5.4)),
        ('ell', (5.0, 2.8, 0), (5.4, 2.6, 4.0)),      # throat
        ('ell', (-2.4, 8.6, 0), (4.2, 3.6, 4.0)),     # the hump behind
    ]

    def reg(c, piece):
        x, y, z = c
        return 'muzzle' if y < 3.4 else None
    pieces = realize_cut('head_fish', skull, {'skull': ((-5, 6, 0), (8, 5, 0))}, 840, reg)
    ANCHORS['fish'] = dict(eye=None, ear=[-3.8, 4.0, 12.2], jaw=None, pivot=7.0)
    return {'skull': pieces['skull']}


def deer():
    """a long, tapering muzzle with a big dark nose, eyes set on the sides"""
    eye = (3.6, 7.5, 2.95, 1.15)
    skull = [
        ('ell', (-0.6, 7.4, 0), (4.4, 4.0, 4.0)),
        ('ell', (2.2, 8.0, 0), (2.4, 2.2, 3.0)),
        ('ell', (1.6, 5.0, 2.9), (2.6, 2.2, 1.6)),        # cheeks
        ('ell', (-1.2, 2.6, 0), (3.2, 2.6, 3.0)),         # throat
        ('cap', (3.0, 6.4, 0), (10.2, 4.1, 0), 1.85),     # the long bridge
        ('ell', (8.4, 3.3, 0.8), (2.8, 1.25, 1.2)),       # upper lip
        ('ball', (10.4, 3.7, 0), 1.45),
    ] + eye_sockets(eye)

    def reg(c, piece):
        x, y, z = c
        if piece == 'snout':
            return 'muzzle' if y < 3.9 or x > 9.6 else None
        if y < 3.4:
            return 'muzzle'
        # a pale ring round each eye
        if abs(math.dist((x, y, abs(z)), eye[:3]) - eye[3] * 1.5) < 0.45:
            return 'muzzle'
        return None
    pieces = realize_head('head_deer', skull, [('cap', (2.5, 1.9, 0), (9.6, 2.3, 0), 0.8), ('ell', (3.4, 1.8, 0), (2.4, 1.1, 2.0))], {'skull': ((-4, 7, 0), (2.4, 7, 0)), 'snout': ((5.0, 5.2, 0), (10.4, 3.9, 0))}, 1120, reg, 2.6, 1.5)
    nose = xloft([(10.6, 4.25, 0.9, 1.15), (11.3, 4.2, 1.0, 1.2), (11.9, 3.95, 0.7, 0.85)], region='nose')
    jaw = pieces
    ANCHORS['deer'] = dict(whisk=[9.4, 3.3, 1.6], mouth=[4.6, 10.2, 2.6, 0.9], eye=eye, eyeYaw=0.7, ear=[-1.2, 3.4, 11.2], jaw=[1.5, 1.2, 'drop'], pivot=3.6)
    return {'skull': pieces['skull'], 'snout': pieces['snout'], 'nose': nose, 'jaw': jaw['jaw']}


HEADS = {
    'wolf': lambda: canine('wolf'), 'fox': lambda: canine('fox'),
    'bear': lambda: ursine('bear'), 'panda': lambda: ursine('panda'),
    'cat': feline, 'boar': boar, 'rabbit': rabbit, 'owl': owl, 'hawk': hawk,
    'frog': frog, 'croc': croc, 'fish': fish, 'deer': deer,
}


def build_all():
    out = {}
    for kind, fn in HEADS.items():
        for piece, part in fn().items():
            out[f'head.{kind}.{piece}'] = part
    return out


PARTS = {}  # (heads are built together: build_all)
