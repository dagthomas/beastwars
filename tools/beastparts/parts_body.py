# Trunks, arms, hands, legs, feet and tails.
#
# Regions (render/beastmesh.js maps them to the beast's materials):
#   fur    the slot's own coat (trunk / tail: the patterned fur; limbs: the
#          limb colour)
#   front  the pale front: belly colour when the pattern has one
#   paw    palm and fingers (belly colour; scaly for raptors)
#   sole   foot pads (accent)
#   scaly  a raptor's bare legs / toes
#   claw   foot claws (bone), nail: hand claws (dark), hoof (dark)

import math
from lib import Part, column, tube, keys, lerp, smooth, box

# shared/appearance.js BODY / LEGS, render/models.js ARM_UPPER / ARM_FORE / ANKLE
BODY = {
    'slim': dict(r=6, rb=7, h=20, shoulder=8, hip=4),
    'normal': dict(r=7, rb=8, h=20, shoulder=8.5, hip=4.5),
    'bulky': dict(r=9.5, rb=9, h=21, shoulder=11, hip=5.5),
    'round': dict(r=8, rb=8, h=19, shoulder=9.5, hip=5, round=True),
}
LEGS = {
    'normal': dict(thigh=11, shin=10, w=5.5),
    'stubby': dict(thigh=7, shin=7, w=6),
    'long': dict(thigh=13.5, shin=12.5, w=4.8),
    'hooves': dict(thigh=11, shin=10, w=5, hoof=True),
    'talons': dict(thigh=11, shin=10.5, w=4.8, talon=True),
}
ARM_UPPER, ARM_FORE = 10.0, 9.6


# ------------------------------------------------------------------ trunk
def trunk_profile(kind):
    B = BODY[kind]
    H, r, rb = B['h'], B['r'], B['rb']
    waist = min(r, rb) * 0.86
    rnd = B.get('round', False)
    bulky = kind == 'bulky'
    # half width (side, z), half depth (front-back, x) and the centre's
    # forward offset up the trunk (hips space): a rounded pelvis closing
    # under the crotch, a waist, the rib cage, the shoulders' top sloping
    # in along the traps to the neck
    if rnd:
        W = [(-3.4, 2.4), (-2.2, rb * 0.82), (0, rb * 1.06), (0.22 * H, rb * 1.2), (0.42 * H, rb * 1.18), (0.62 * H, r * 1.06),
             (0.8 * H, r * 1.0), (0.92 * H, r * 0.82), (H, r * 0.6), (H + 1.2, r * 0.42)]
        D = [(-3.4, 2.0), (-2.2, rb * 0.62), (0, rb * 0.86), (0.22 * H, rb * 1.06), (0.42 * H, rb * 1.08), (0.62 * H, r * 0.94),
             (0.8 * H, r * 0.84), (0.92 * H, r * 0.7), (H, r * 0.52), (H + 1.2, r * 0.4)]
        F = [(-3.4, -0.2), (0.22 * H, 0.6), (0.42 * H, 0.7), (0.8 * H, 0.2), (H + 1.2, 0.5)]
    else:
        sh = 1.18 if bulky else 1.12
        W = [(-3.6, 2.5), (-2.4, rb * 0.8), (0, rb * 1.0), (0.15 * H, rb * 0.98), (0.4 * H, waist * 1.05), (0.6 * H, r * 1.08),
             (0.78 * H, r * sh), (0.9 * H, r * 0.96), (H, r * 0.66), (H + 1.2, r * 0.45)]
        D = [(-3.6, 2.0), (-2.4, rb * 0.58), (0, rb * 0.78), (0.15 * H, rb * 0.78), (0.4 * H, waist * (0.95 if bulky else 0.85)),
             (0.6 * H, r * 0.88), (0.78 * H, r * 0.86), (0.9 * H, r * 0.72), (H, r * 0.55), (H + 1.2, r * 0.43)]
        F = [(-3.6, -0.3), (0.1 * H, -0.5), (0.4 * H, 0.3), (0.7 * H, 0.8), (H, 0.5), (H + 1.2, 0.6)]
    w, d, fw = keys(W), keys(D), keys(F)

    def bulge(th, y):
        c = math.cos(th)
        f = max(0.0, c)  # front half
        b = max(0.0, -c)  # back half
        s = abs(math.sin(th))
        m = 1.0
        # pecs: two mounds with a groove down the middle
        pec = smooth(1 - abs(y - 0.74 * H) / (0.13 * H))
        m += pec * f * (0.1 if not rnd else 0.05) * (1 - 0.7 * (1 - s) ** 8)
        # belly / gut
        gut = smooth(1 - abs(y - 0.3 * H) / (0.24 * H))
        m += gut * f * (0.14 if rnd else 0.06 if bulky else 0.02)
        # glutes
        glute = smooth(1 - abs(y - 0.05 * H) / (0.16 * H))
        m += glute * b * s ** 0.5 * 0.1
        # shoulder blades and the spine's groove down the back
        blade = smooth(1 - abs(y - 0.8 * H) / (0.12 * H))
        m += blade * b * s * 0.1 - 0.06 * b ** 10 * smooth((y + 2) / 6)
        # lats: the back widens under the arms
        lat = smooth(1 - abs(y - 0.62 * H) / (0.16 * H))
        m += lat * s * b ** 0.3 * 0.06
        return m
    return B, w, d, bulge, fw


def trunk_piece(kind, y0, y1, steps, yoff):
    B, w, d, bulge, fw = trunk_profile(kind)
    H = B['h']

    def prof(t):
        y = lerp(y0, y1, t)
        return d(y), w(y)

    def fwd(t):
        return fw(lerp(y0, y1, t))

    def bulge_t(th, t):
        return bulge(th, lerp(y0, y1, t))

    def regions(c, i, k):
        y = c[1] + yoff
        if c[0] <= 0.15:
            return None
        # the pale front: an oval from the groin up to the collarbones
        cy, ry = 0.42 * H, 0.46 * H
        e = (y - cy) / ry
        if abs(e) >= 1:
            return None
        half = w(y) * 0.62 * math.sqrt(1 - e * e)
        return 'front' if abs(c[2]) < half else None

    p = column(y0, y1, prof, sides=16, n=2.05, steps=steps, bulge=bulge_t, regions=regions, fwd=fwd)
    return p.transform(lambda q: (q[0], q[1] - yoff, q[2]))


def trunk_parts(kind):
    B = BODY[kind]
    H, chestY = B['h'], B['h'] * 0.45
    return {
        f'body.{kind}.spine': lambda: trunk_piece(kind, -3.6, chestY + 1.6, 9, 0.0),
        f'body.{kind}.chest': lambda: trunk_piece(kind, chestY - 1.4, H + 1.2, 11, chestY),
    }


# ------------------------------------------------------------------ arms
def upper_arm():
    L = ARM_UPPER
    rx = keys([(0, 1.0), (0.06, 2.7), (0.18, 3.15), (0.36, 2.55), (0.6, 2.3), (0.86, 1.8), (1, 1.45)])
    rz = keys([(0, 1.0), (0.06, 2.8), (0.18, 3.1), (0.36, 2.2), (0.6, 2.0), (0.86, 1.65), (1, 1.4)])
    # (biceps forward, triceps back; the deltoid's cap over the shoulder)
    fwd = keys([(0, 0.0), (0.2, 0.15), (0.5, 0.35), (0.8, 0.1), (1, 0.0)])
    return column(2.6, -L - 0.4, lambda t: (rx(t), rz(t)), sides=9, n=2.2, steps=8, fwd=fwd)


def forearm():
    L = ARM_FORE
    rx = keys([(0, 1.3), (0.1, 1.95), (0.3, 2.05), (0.65, 1.6), (0.9, 1.2), (1, 1.15)])
    rz = keys([(0, 1.3), (0.1, 1.8), (0.3, 1.9), (0.65, 1.45), (0.9, 1.15), (1, 1.1)])
    fwd = keys([(0, -0.2), (0.3, 0.15), (1, 0.0)])
    return column(1.5, -L + 0.2, lambda t: (rx(t), rz(t)), sides=9, n=2.3, steps=7, fwd=fwd)


def hand(side):
    """palm and fingers curled forward (+x) round a grip; the thumb on the
    inside (-side)"""
    p = Part()
    palm = column(0.6, -2.7, lambda t: (keys([(0, 0.9), (0.3, 1.05), (1, 0.95)])(t), keys([(0, 1.3), (0.4, 1.75), (1, 1.75)])(t)),
                  sides=8, n=3.0, steps=3, region='paw', fwd=keys([(0, 0.0), (1, 0.35)]))
    p.merge(palm)
    for f in range(4):
        z = (f - 1.5) * 0.86
        ln = 1.0 - 0.12 * abs(f - 1.4)
        pts = [(0.7, -2.3, z), (1.9, -2.8 * ln - 0.2, z * 1.05), (2.55, -3.6 * ln, z * 1.05), (2.2, -4.5 * ln, z), (1.45, -4.75 * ln, z)]
        p.merge(tube(pts, [0.58, 0.55, 0.5, 0.45, 0.32], sides=5, n=2.6, region='paw', up=(0, 0, 1)))
        # a dark claw hooking back in at each fingertip
        tip = pts[-1]
        p.merge(tube([tip, (tip[0] - 0.7, tip[1] + 0.05, tip[2]), (tip[0] - 1.1, tip[1] + 0.45, tip[2])], [0.3, 0.2, 0.02], sides=4, n=2, region='nail'))
    s = -side
    tp = [(0.4, -0.7, s * 1.3), (1.4, -1.3, s * 1.75), (2.2, -2.0, s * 1.5), (2.4, -2.7, s * 0.9)]
    p.merge(tube(tp, [0.62, 0.58, 0.5, 0.36], sides=5, n=2.6, region='paw'))
    return p


# ------------------------------------------------------------------ legs
def thigh(kind):
    Lg = LEGS[kind]
    w = Lg['w'] / 2
    T = Lg['thigh']
    feathered = Lg.get('talon')
    k = 1.15 if feathered else 1.0
    rx = keys([(0, w * 0.8), (0.08, w * 1.2 * k), (0.32, w * 1.32 * k), (0.62, w * 1.1 * k), (0.88, w * 0.8), (1, w * 0.68)])
    rz = keys([(0, w * 0.8), (0.08, w * 1.15 * k), (0.32, w * 1.18 * k), (0.62, w * 0.98 * k), (0.88, w * 0.74), (1, w * 0.64)])
    fwd = keys([(0, -0.2), (0.35, w * 0.25), (0.75, w * 0.15), (1, 0.0)])
    return column(2.4, -T - 0.6, lambda t: (rx(t), rz(t)), sides=10, n=2.2, steps=8, fwd=fwd)


def shin(kind):
    Lg = LEGS[kind]
    w = Lg['w'] / 2
    S = Lg['shin']
    if Lg.get('talon'):
        rx = keys([(0, w * 0.6), (0.15, w * 0.52), (0.7, w * 0.38), (1, w * 0.36)])
        return column(0.6, -S, lambda t: (rx(t), rx(t) * 0.9), sides=7, n=2.4, steps=5, region='scaly')
    rx = keys([(0, w * 0.72), (0.08, w * 0.85), (0.3, w * 1.0), (0.7, w * 0.6), (1, w * 0.5)])
    rz = keys([(0, w * 0.72), (0.08, w * 0.8), (0.3, w * 0.86), (0.7, w * 0.55), (1, w * 0.48)])
    # the calf bulges at the back, the kneecap shows at the front
    fwd = keys([(0, w * 0.25), (0.08, w * 0.15), (0.3, -w * 0.3), (0.75, -w * 0.05), (1, 0.0)])
    return column(1.4, -S - 0.3, lambda t: (rx(t), rz(t)), sides=9, n=2.2, steps=7, fwd=fwd)


def foot(kind):
    """in the ankle's frame: the sole 1.5 under the ankle (ANKLE), toes forward"""
    Lg = LEGS[kind]
    p = Part()
    if Lg.get('talon'):
        p.merge(column(0.8, -0.9, lambda t: (1.2, 1.1), sides=6, steps=2, region='scaly'))
        for ang, ln in ((-0.45, 5.0), (0.0, 5.8), (0.45, 5.0), (math.pi, 3.0)):
            ca, sa = math.cos(ang), math.sin(ang)
            pts = [(0.2, -0.8, 0.0), (ln * 0.5, -1.0, 0.0), (ln, -1.2, 0.0)]
            pts = [(x * ca, y, x * sa) for x, y, _ in pts]
            p.merge(tube(pts, [0.75, 0.62, 0.45], sides=5, region='scaly'))
            tip = pts[-1]
            hook = [tip, (tip[0] + 0.6 * ca, tip[1] - 0.2, tip[2] + 0.6 * sa), (tip[0] + 0.85 * ca, tip[1] - 1.1, tip[2] + 0.85 * sa)]
            p.merge(tube(hook, [0.42, 0.3, 0.04], sides=4, region='claw_dark'))
        return p
    if Lg.get('hoof'):
        # a fetlock, then a cloven hoof in two toes
        p.merge(column(1.6, -0.2, lambda t: (keys([(0, 1.4), (0.6, 1.7), (1, 1.5)])(t),) * 2, sides=8, steps=3))
        for z in (-0.95, 0.95):
            p.merge(column(-0.1, -1.6, lambda t: (lerp(1.1, 1.55, t), lerp(0.9, 0.9, t)), cx=0.7, cz=z, sides=6, n=2.6, steps=2, region='hoof',
                           fwd=keys([(0, 0.0), (1, 0.35)])))
        return p
    # paw: a long digitigrade pad, three toes, pale claws
    sole_y = -1.5
    top = keys([(0, 1.4), (0.3, 1.2), (0.7, 0.8), (1, 0.7)])
    half = keys([(0, 1.5), (0.4, 2.0), (1, 2.3)])
    rings = []
    from lib import ring
    for i in range(7):
        t = i / 6
        x = lerp(-1.8, 4.2, t)
        ht = top(t) + 0.5
        cy = sole_y + ht / 2
        rings.append(ring((x, cy, 0.0), (0, 0, 1), (0, 1, 0), half(t), ht / 2, 10, n=3.0))

    def regions(c, i, k):
        return 'sole' if c[1] < sole_y + 0.3 else None
    p.merge(Part().loft(rings, region='fur', regions=regions))
    for f in range(3):
        z = (f - 1) * 1.45
        pts = [(3.6, sole_y + 0.65, z), (5.0, sole_y + 0.6, z * 1.05), (6.0, sole_y + 0.45, z * 1.08)]
        p.merge(tube(pts, [0.85, 0.75, 0.55], sides=6, n=2.6, regions=lambda c, i, k: 'sole' if c[1] < sole_y + 0.25 else None))
        tip = pts[-1]
        p.merge(tube([(tip[0] - 0.2, tip[1] + 0.1, tip[2]), (tip[0] + 0.8, tip[1] - 0.2, tip[2]), (tip[0] + 1.2, sole_y - 0.05, tip[2])],
                     [0.4, 0.28, 0.04], sides=4, region='claw'))
    return p


# ------------------------------------------------------------------ tails
# render/models.js buildTail SPEC: segment length, joint radii, colours
TAIL = {
    'bushy': dict(len=5, r=[1.6, 3.2, 4, 3.4, 0.3], col=['fur', 'fur', 'fur', 'tip'], sides=9),
    'long': dict(len=5, r=[1.8, 1.6, 1.45, 1.3, 1.2], col=['fur', 'fur', 'fur', 'accent'], sides=7),
    'thin': dict(len=3.2, r=[0.9, 0.8, 0.65, 0.5], col=['fur', 'fur', 'fur'], sides=5),
    'lizard': dict(len=6, r=[4, 3, 2, 1.1, 0.15], col=['fur'] * 4, sides=8),
    'fishtail': dict(len=4.2, r=[3.4, 2.6, 1.6, 0.9], col=['fur'] * 3, sides=8),
}


def tail_seg(kind, i):
    sp = TAIL[kind]
    ln, r0, r1 = sp['len'], sp['r'][i], sp['r'][i + 1]
    last = i == len(sp['col']) - 1
    # bushy: fuller in the middle of each segment
    mid = (r0 + r1) / 2 * (1.12 if kind == 'bushy' else 1.0)
    rr = keys([(0, r0), (0.5, mid), (1, r1)])
    sx = 1.25 if kind == 'fishtail' else 1.0
    sz = 0.7 if kind == 'fishtail' else 1.0
    if kind == 'lizard':
        sz, sx = 1.0, 0.85
    steps = 3
    p = column(0.5, -ln - (0.2 if last else 0.6), lambda t: (rr(t) * sx, rr(t) * sz), sides=sp['sides'], n=2.2, steps=steps,
               region=sp['col'][i], cap0=True, cap1=True)
    if kind == 'lizard':
        # a row of spikes along the top (the tail's back is -x)
        p.merge(tube([(-r0 * 0.8, -ln * 0.4, 0), (-r0 * 0.8 - 1.8, -ln * 0.55, 0)], [0.8, 0.05], sides=3, region='accent'))
    return p


def tail_parts():
    out = {}
    for kind, sp in TAIL.items():
        for i in range(len(sp['col'])):
            out[f'tail.{kind}.{i}'] = (lambda kind=kind, i=i: tail_seg(kind, i))
    return out


PARTS = {}
# (trunks, arms and legs are sculpted: parts_anat.py)
PARTS['hand.std.L'] = lambda: hand(-1)
PARTS['hand.std.R'] = lambda: hand(1)
for _k in LEGS:
    PARTS[f'foot.{_k}'] = (lambda k=_k: foot(k))
# (tails: parts_tail.py, sculpted as one chain)
