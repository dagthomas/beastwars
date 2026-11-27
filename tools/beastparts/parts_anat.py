# Sculpted bodies (sculpt.py metaballs), as rigid pieces that hold up when
# the joints turn:
# - the trunk is one sculpt (pelvis to neck), split along straight seams at
#   the chest joint and the neck's base, each cut capped so a bending spine
#   never shows inside it;
# - every limb segment is its own closed sculpt in its joint's frame (upper
#   arm with the deltoid, forearm, thigh with the hip ball, shin), each
#   overlapping the next like a ball joint under the fur, so turning one
#   never opens a hole or leaves skin behind.
#
# Pieces: body.<kind>.spine / .chest / .neck, arm.<kind>.upper.<L|R> /
# .fore.<L|R>, leg.<legs>.thigh.<L|R> / .shin.<L|R>
# (a limb is sculpted once and mirrored)

import math
from mathutils import Matrix

import sculpt
from parts_body import BODY, LEGS, ARM_UPPER, ARM_FORE

I4 = Matrix.Identity(4)


def T(x, y, z):
    return Matrix.Translation((x, y, z))


def front_region(B, off):
    """the pale front: an oval from the groin up to the collarbones
    (c in the piece's frame; off: the frame's height over the hips)"""
    H = B['h']

    def f(c):
        y = c[1] + off
        if c[0] <= 0.6:
            return None
        e = (y - 0.42 * H) / (0.47 * H)
        if abs(e) >= 1:
            return None
        return 'front' if abs(c[2]) < 4.2 * B['rb'] / 8 * math.sqrt(1 - e * e) else None
    return f


# ------------------------------------------------------------------ trunk
def trunk(body, faces=1300):
    """in the hips' frame (the hip joints at y 0)"""
    B = BODY[body]
    H, chestY = B['h'], B['h'] * 0.45
    kw, kb, kh = B['r'] / 7, B['rb'] / 8, H / 20
    rnd, bulky = B.get('round', False), body == 'bulky'
    b = sculpt.Blob(f'trunk_{body}', resolution=0.45)
    E = b.ellipsoid
    E((-0.3, 0.4, 0), (4.3 * kb, 3.8, 6.2 * kb))                           # pelvis
    for s in (-1, 1):
        E((-2.3 * kb, -0.2, s * 2.9 * kb), (2.9 * kb, 3.4, 3.0 * kb))      # glutes
    if rnd:
        E((1.3, 6.2 * kh, 0), (6.6 * kb, 6.4 * kh, 7.6 * kb))              # a round belly
        E((0.0, 12.4 * kh, 0), (5.2 * kw, 5.2 * kh, 6.4 * kw))             # ribs
    else:
        E((0.5, 5.6 * kh, 0), (4.2 * kb * (1.15 if bulky else 1), 4.6 * kh, 5.2 * kb))  # abdomen
        E((0.2, 11.4 * kh, 0), (5.3 * kw, 5.8 * kh, 6.5 * kw))             # rib cage
    for s in (-1, 1):
        E((3.3 * kw, 14.2 * kh, s * 3.2 * kw), (2.2 * kw, 2.6 * kh, 3.3 * kw), rot=((0, 1, 0), s * 0.25))  # pecs
        E((-1.9 * kw, 11.4 * kh, s * 4.4 * kw), (2.6 * kw, 5.0 * kh, 2.0 * kw))  # lats
        E((-2.2 * kw, 16.2 * kh, s * 3.0 * kw), (1.8 * kw, 2.6 * kh, 2.4 * kw))  # shoulder blades
        # the shoulder's socket: round under the arm's deltoid
        b.ball((1.0, H - 3.0, s * (B['shoulder'] - 1.6)), 2.5 * kw ** 0.6)
    E((-0.6, 17.8 * kh, 0), (3.3 * kw, 2.5 * kh, 5.8 * kw))                # traps / upper back
    # the neck, sloping forward a little, and the throat into the collarbones
    b.capsule((0.2, H - 1.5, 0), (0.6, H + 3.4, 0), 2.8 * kw ** 0.7)
    E((0.9, H + 0.2, 0), (2.0, 2.2, 2.8 * kw ** 0.7))
    ob = b.realize(faces=faces)
    yc, yn = chestY, H + 0.4
    sculpt.bisect(ob, yc)
    sculpt.bisect(ob, yn)
    # (one pattern axis for the whole trunk: the coat runs on over the cuts)
    ax = ((0, -3.6, 0), (0, H + 4, 0))
    bones = [
        sculpt.Bone('spine', (0, -3, 0), (0, chestY, 0), I4, region=front_region(B, 0), clip=lambda c: c[1] < yc, uv=ax),
        sculpt.Bone('chest', (0, chestY, 0), (0, H - 1.5, 0), T(0, chestY, 0), region=front_region(B, chestY), clip=lambda c: yc <= c[1] < yn, uv=ax),
        sculpt.Bone('neck', (0, H + 0.6, 0), (0, H + 4, 0), T(0, H, 0), clip=lambda c: c[1] >= yn, uv=ax),
    ]
    pieces = sculpt.cut(ob, bones)
    sculpt.remove(ob)
    return {f'body.{body}.{k}': sculpt.close_holes(p) for k, p in pieces.items()}


# ------------------------------------------------------------------ limbs
def limb(name, elems, length, faces, region=None, uv=None):
    """one closed sculpt hanging down its joint's -y; uv: the pattern's
    axis (the whole limb's, so the coat runs on from piece to piece)"""
    b = sculpt.Blob(name, resolution=0.3)
    for e in elems:
        getattr(b, e[0])(*e[1:])
    ob = b.realize(faces=faces, voxel=0.3)
    p = sculpt.cut(ob, [sculpt.Bone('x', (0, 0.5, 0), (0, -length, 0), I4, region=region, uv=uv)])['x']
    sculpt.remove(ob)
    return p


def arms(body):
    B = BODY[body]
    ka = (B['r'] / 7) ** 0.6
    U, Fo = ARM_UPPER, ARM_FORE
    upper = limb(f'upper_{body}', [
        ('ellipsoid', (0.3, -0.4, 0.5), (3.0 * ka, 3.3 * ka, 2.9 * ka)),  # deltoid
        ('capsule', (0, -1.5, 0), (0, -U + 1.0, 0), 1.9 * ka),
        ('ellipsoid', (0.9, -4.6, 0), (1.8 * ka, 3.2, 1.75 * ka)),       # biceps
        ('ellipsoid', (-0.9, -3.8, 0), (1.75 * ka, 3.5, 1.75 * ka)),     # triceps
        ('ball', (-0.3, -U, 0), 1.55 * ka),                              # the elbow
    ], U, 520, uv=((0, 0, 0), (0, -U - Fo, 0)))
    fore = limb(f'fore_{body}', [
        ('ball', (-0.2, 0, 0), 1.4 * ka),
        ('ellipsoid', (0.3, -2.7, 0), (1.95 * ka, 3.4, 1.8 * ka)),      # forearm muscle
        ('capsule', (0, -1.0, 0), (0, -Fo + 0.6, 0), 1.25 * ka),
    ], Fo, 420, uv=((0, U, 0), (0, -Fo, 0)))
    # sculpted as the right arm (+z out): the left is its mirror
    return {
        f'arm.{body}.upper.R': upper, f'arm.{body}.upper.L': upper.mirrored(),
        f'arm.{body}.fore.R': fore, f'arm.{body}.fore.L': fore.mirrored(),
    }


def legs(kind):
    Lg = LEGS[kind]
    w = Lg['w'] / 2
    T_, S_ = Lg['thigh'], Lg['shin']
    talon = Lg.get('talon')
    fe = 1.18 if talon else 1.0  # feathered trousers
    thigh = limb(f'thigh_{kind}', [
        ('ball', (-0.3, 0.3, 0), w * 1.05 * fe),                                       # the hip
        ('capsule', (0, 0, 0), (0, -T_ + 1.0, 0), w * 0.92 * fe),
        ('ellipsoid', (w * 0.45, -T_ * 0.42, 0), (w * 0.85 * fe, T_ * 0.38, w * 0.92 * fe)),  # quads
        ('ellipsoid', (-w * 0.4, -T_ * 0.45, 0), (w * 0.8 * fe, T_ * 0.34, w * 0.85 * fe)),   # hamstrings
        ('ball', (w * 0.22, -T_ + 0.1, 0), w * 0.6),                                    # the knee
    ], T_, 560, uv=((0, 0, 0), (0, -T_ - S_, 0)))
    if talon:
        shin = limb(f'shin_{kind}', [('ball', (0, -0.3, 0), w * 0.5), ('capsule', (0, -0.4, 0), (0, -S_ + 0.3, 0), w * 0.36)],
                    S_, 300, region=lambda c: 'scaly', uv=((0, T_, 0), (0, -S_, 0)))
    else:
        shin = limb(f'shin_{kind}', [
            ('ball', (w * 0.15, 0, 0), w * 0.55),
            ('capsule', (0, -0.4, 0), (0, -S_ + 0.4, 0), w * 0.46),
            ('ellipsoid', (-w * 0.35, -S_ * 0.3, 0), (w * 0.62, S_ * 0.27, w * 0.6)),  # calf
            ('ball', (0, -S_ + 0.2, 0), w * 0.44),                                       # the ankle
        ], S_, 420, uv=((0, T_, 0), (0, -S_, 0)))
    return {
        f'leg.{kind}.thigh.R': thigh, f'leg.{kind}.thigh.L': thigh.mirrored(),
        f'leg.{kind}.shin.R': shin, f'leg.{kind}.shin.L': shin.mirrored(),
    }


def build_all():
    out = {}
    for body in BODY:
        out.update(trunk(body))
        out.update(arms(body))
    for kind in LEGS:
        out.update(legs(kind))
    return out
