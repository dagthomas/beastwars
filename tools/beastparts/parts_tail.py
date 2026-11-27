# Tails, sculpted as one piece (sculpt.py metaballs): a chain of balls along
# the tail's rest curve, its root sunk into the rump, cut into the segments
# render/models.js swings on its springs (each in its segment's frame). One
# surface cut at the joints: the skin blends across them (models.js blendR),
# so a swinging tail bends instead of coming apart.
#
# Pieces: tail.<kind>.<i>

import math

from mathutils import Matrix, Vector

import sculpt
from parts_body import TAIL

# render/models.js buildTail: the first segment's angle off the rump, the
# curl at each joint after it
BASE = {'bushy': -1.9, 'long': -2.2, 'thin': -2.4, 'lizard': -1.35, 'fishtail': -1.75}
CURL = {'bushy': -0.1, 'long': -0.08, 'thin': -0.15, 'lizard': 0.04, 'fishtail': 0.1}


def frames(kind):
    """each segment's frame in the first one's (the tail root's, turned by
    BASE: render/models.js applies that turn to segment 0 itself)"""
    sp = TAIL[kind]
    F = [Matrix.Identity(4)]
    for _ in range(1, len(sp['col'])):
        F.append(F[-1] @ Matrix.Translation((0, -sp['len'], 0)) @ Matrix.Rotation(CURL[kind], 4, 'Z'))
    return F


def tail(kind):
    sp = TAIL[kind]
    F = frames(kind)
    n = len(sp['col'])
    L = sp['len']
    r = sp['r']
    b = sculpt.Blob(f'tail_{kind}', resolution=0.28)
    # the root: back along the tail's line into the rump
    b.ball((0, 1.6, 0), r[0] * 1.15)
    b.ball((0, 0.6, 0), r[0])
    for i in range(n):
        a = F[i].translation
        z = (F[i] @ Matrix.Translation((0, -L, 0))).translation
        r0, r1 = r[i], r[i + 1] if i + 1 < len(r) else r[i] * 0.4
        if kind == 'bushy':
            r0, r1 = r0 * 1.05, r1 * 1.05
        steps = max(3, int(L / max(0.35, min(r0, r1) * 0.5)))
        for k in range(steps + 1):
            t = k / steps
            p = a.lerp(z, t)
            rr = r0 + (r1 - r0) * t
            if kind == 'bushy':
                rr *= 1 + 0.12 * math.sin(t * math.pi)  # (fuller mid-segment)
            if rr < 0.2:
                continue
            if kind == 'fishtail':
                b.ellipsoid(tuple(p), (rr * 1.25, rr * 0.9, rr * 0.7))
            else:
                b.ball(tuple(p), rr)
    ob = b.realize(faces=180 * n, voxel=0.22)
    bones = []
    for i in range(n):
        a = F[i].translation
        z = (F[i] @ Matrix.Translation((0, -L, 0))).translation
        reg = sp['col'][i]
        # (a coloured tip: only past a clean line across the segment, not the
        # ragged edge the cut leaves)
        if reg != 'fur':
            cut_y = -L * 0.35
            region = (lambda c, reg=reg, cut_y=cut_y: reg if c[1] < cut_y else 'fur')
        else:
            region = (lambda c: 'fur')
        bones.append(sculpt.Bone(str(i), tuple(a), tuple(z), F[i], region=region,
                                 uv=((0, 2, 0), (0, -L * n, 0))))
    # (the root belongs to the first segment)
    bones[0].a = (0, 2.2, 0)
    pieces = sculpt.cut(ob, bones)
    sculpt.remove(ob)
    out = {}
    for i in range(n):
        p = pieces.get(str(i))
        if not p:
            continue
        if kind == 'lizard':
            # a row of spikes along the top (the tail's back is -x)
            from lib import tube
            rr = r[i]
            p.merge(tube([(-rr * 0.8, -L * 0.4, 0), (-rr * 0.8 - 1.8, -L * 0.55, 0)], [0.8, 0.05], sides=3, region='accent'))
        out[f'tail.{kind}.{i}'] = p
    return out


def build_all():
    out = {}
    for kind in TAIL:
        out.update(tail(kind))
    return out
