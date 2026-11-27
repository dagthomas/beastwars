# Ears, horns and antlers: crisp lofts in the ear's own frame (the base at
# the origin, growing up +y, the inner ear facing +x, the right side's;
# the left is the mirror). render/models.js hangs them on the same sprung
# pivots as the procedural ones.
#
# Pieces: ears.<kind>.<L|R>; regions: fur, inner (accent), horn, antler

import math
from lib import Part, column, tube, keys, smooth


def cupped(y0, y1, rx, rz, inner_k=0.62, dish=0.6, sides=12, steps=7, inner_y=(0.12, 0.9)):
    """an ear: a loft up y, flattened front to back (rx) and wide (rz), its
    front dished in; the inner ear a region inside the rim"""
    def bulge(th, t):
        f = max(0.0, math.cos(th))
        return 1.0 - dish * f ** 2 * (1 - 0.6 * t)

    def regions(c, i, k):
        t = (c[1] - y0) / (y1 - y0)
        if c[0] > 0.0 and inner_y[0] < t < inner_y[1] and abs(c[2]) < rz(t) * inner_k:
            return 'inner'
        return None
    return column(y0, y1, lambda t: (rx(t), rz(t)), sides=sides, n=2.1, steps=steps, bulge=bulge, regions=regions)


def pointy():
    return cupped(-0.8, 6.4,
                  keys([(0, 0.95), (0.25, 0.85), (0.6, 0.6), (0.85, 0.38), (1, 0.08)]),
                  keys([(0, 1.9), (0.2, 2.0), (0.55, 1.45), (0.85, 0.7), (1, 0.08)]))


def round_():
    return cupped(-1.6, 2.6,
                  keys([(0, 0.9), (0.4, 1.0), (0.8, 0.8), (1, 0.15)]),
                  keys([(0, 1.3), (0.3, 2.3), (0.65, 2.35), (0.9, 1.5), (1, 0.2)]),
                  inner_k=0.68, dish=0.75, inner_y=(0.25, 0.92))


def long_():
    return cupped(-0.8, 14.4,
                  keys([(0, 1.1), (0.3, 0.85), (0.75, 0.7), (0.95, 0.4), (1, 0.12)]),
                  keys([(0, 1.5), (0.25, 1.9), (0.6, 2.0), (0.88, 1.4), (1, 0.2)]),
                  inner_k=0.58, dish=0.7, steps=10, inner_y=(0.08, 0.92))


def small():
    return cupped(-1.4, 2.6,
                  keys([(0, 0.8), (0.5, 0.6), (1, 0.1)]),
                  keys([(0, 1.6), (0.4, 1.5), (1, 0.15)]),
                  inner_k=0.55, dish=0.5, steps=5)


def horn():
    """a ridged horn sweeping out, back and up"""
    pts = [(0.3, -0.6, -0.2), (0.6, 2.2, 0.6), (0.0, 4.8, 1.5), (-1.3, 6.9, 1.9), (-2.8, 8.0, 1.7), (-3.8, 8.2, 1.2)]
    radii = [1.6, 1.45, 1.15, 0.85, 0.5, 0.08]
    # resample with ridges: a thicker ring every so often
    out_p, out_r = [], []
    n = 22
    for i in range(n + 1):
        t = i / n * (len(pts) - 1)
        j = min(int(t), len(pts) - 2)
        f = t - j
        p = tuple(pts[j][k] + (pts[j + 1][k] - pts[j][k]) * f for k in range(3))
        r = radii[j] + (radii[j + 1] - radii[j]) * f
        out_p.append(p)
        out_r.append(r * (1.08 if i % 3 == 0 and i < n - 2 else 1.0))
    return tube(out_p, out_r, sides=8, n=2.2, region='horn')


def antlers():
    """a beam sweeping up and back, tines forking forward and up"""
    p = Part()
    beam = [(0.0, -0.5, 0.0), (0.2, 3.0, 0.4), (-0.3, 6.5, 1.0), (-1.2, 9.6, 1.4), (-2.4, 12.2, 1.5)]
    p.merge(tube(beam, [0.8, 0.7, 0.6, 0.45, 0.12], sides=7, region='antler'))
    for (bx, by, bz), (dx, dy, dz), ln in (((0.15, 2.4, 0.35), (1.0, 0.55, 0.15), 4.0),
                                           ((-0.25, 6.2, 0.95), (0.85, 0.75, 0.2), 4.4),
                                           ((-1.0, 9.2, 1.35), (0.6, 0.9, 0.1), 3.4),
                                           ((-0.6, 7.6, 1.15), (-0.5, 0.8, 0.5), 2.6)):
        L = math.sqrt(dx * dx + dy * dy + dz * dz)
        dx, dy, dz = dx / L, dy / L, dz / L
        pts = [(bx, by, bz), (bx + dx * ln * 0.5, by + dy * ln * 0.5 - 0.2, bz + dz * ln * 0.5),
               (bx + dx * ln, by + dy * ln + 0.5, bz + dz * ln)]
        p.merge(tube(pts, [0.45, 0.33, 0.08], sides=6, region='antler'))
    # a burr at the base
    p.merge(tube([(0, -0.6, 0), (0, 0.2, 0)], [1.05, 1.0], sides=8, region='antler'))
    # and a deer's ear below it, sticking out to the side
    ear = cupped(-0.6, 4.6, keys([(0, 0.7), (0.5, 0.6), (1, 0.08)]), keys([(0, 1.0), (0.45, 1.6), (0.85, 1.0), (1, 0.1)]),
                 inner_k=0.6, dish=0.65, steps=6)
    ca, sa = math.cos(1.25), math.sin(1.25)
    p.merge(ear.transform(lambda q: (q[0] - 0.8, -0.9 + q[1] * ca - q[2] * sa, 0.6 + q[1] * sa + q[2] * ca)))
    return p


EARS = {'pointy': pointy, 'round': round_, 'long': long_, 'small': small, 'horns': horn, 'antlers': antlers}


def build_all():
    out = {}
    for kind, fn in EARS.items():
        r = fn()
        out[f'ears.{kind}.R'] = r
        out[f'ears.{kind}.L'] = r.mirrored()
    return out
