# Tileable detail normal maps for the beasts' skins (Blender's numpy):
# fur (clumped locks), scales (a fish's overlapping rows), plates (a
# croc's horny plates), feathers (layered vanes with a rachis), skin (a
# frog's warts). Height fields built so they wrap at the edges, turned into
# tangent-space normals (OpenGL: green up) and saved as PNG next to the
# parts. The game maps them through each piece's metric UVs (uv1).

import math
import os

import numpy as np

N = 256


def wrap_stamp(h, cx, cy, kern, mode='max'):
    """add / max a small kernel into h at (cx, cy), wrapping at the edges"""
    kh, kw = kern.shape
    ys = (np.arange(kh) + int(cy) - kh // 2) % N
    xs = (np.arange(kw) + int(cx) - kw // 2) % N
    sub = h[np.ix_(ys, xs)]
    h[np.ix_(ys, xs)] = np.maximum(sub, kern) if mode == 'max' else sub + kern


def stroke(length, width, angle):
    """a lock of fur: thick at the root, tapering to its tip"""
    r = int(length / 2 + width * 2) + 2
    y, x = np.mgrid[-r:r + 1, -r:r + 1].astype(np.float32)
    ca, sa = math.cos(angle), math.sin(angle)
    along = x * sa + y * ca
    across = x * ca - y * sa
    t = np.clip(along / (length / 2), -1, 1)
    taper = np.clip(1 - (t + 1) / 2, 0, 1) ** 0.6  # (0 at the tip)
    w = width * (0.25 + 0.75 * taper)
    k = np.exp(-(across / np.maximum(w, 0.3)) ** 2) * (1 - t * t) ** 0.5
    k *= (np.abs(along) <= length / 2)
    return k * (0.55 + 0.45 * taper)


def fur(rng):
    h = np.zeros((N, N), np.float32)
    for _ in range(330):
        cx, cy = rng.uniform(0, N, 2)
        ang = rng.normal(0, 0.28)
        for _ in range(9):
            l = rng.uniform(14, 30)
            w = rng.uniform(1.2, 2.4)
            k = stroke(l, w, ang + rng.normal(0, 0.12)) * rng.uniform(0.6, 1.0)
            wrap_stamp(h, cx + rng.normal(0, 5), cy + rng.normal(0, 7), k, 'max')
    return h


def scales(rng, s=32, elong=1.0, rachis=0.0):
    """overlapping rows of round (or long: feathers) scales, each row over
    the one below it"""
    y, x = np.mgrid[0:N, 0:N].astype(np.float32)
    h = np.full((N, N), -1.0, np.float32)
    row_h = s * 0.5 * elong
    rows = int(round(N / row_h))
    row_h = N / rows
    cols = int(round(N / s))
    sx = N / cols
    R = sx * 0.62
    for r in range(rows):
        off = (r % 2) * sx / 2
        cy = r * row_h
        for c in range(cols):
            cx = c * sx + off
            dx = (x - cx + N / 2) % N - N / 2
            dy = (y - cy + N / 2) % N - N / 2
            # the scale hangs below its root (dy > 0 in the image is down)
            d = np.sqrt(dx ** 2 + ((dy - R * 0.35 * elong) / elong) ** 2) / R
            inside = d < 1
            dome = (1 - d ** 2) * 0.7 + 0.3 * np.clip(dy / (R * elong), 0, 1)
            if rachis:
                dome += rachis * np.exp(-(dx / 1.3) ** 2) * (dy > 0)
                dome += 0.08 * np.sin((dy + np.abs(dx) * 1.2) * 1.4) * (dy > 0)
            # later rows lie over earlier ones
            h = np.where(inside, np.maximum(h, dome + r * 0.0), h)
    return np.maximum(h, 0)


def plates(rng, cells=9):
    """horny plates: jittered Voronoi cells, raised with grooves between"""
    pts = []
    g = N / cells
    for i in range(cells):
        for j in range(cells):
            pts.append(((i + 0.5 + rng.uniform(-0.3, 0.3)) * g, (j + 0.5 + rng.uniform(-0.3, 0.3)) * g))
    pts = np.array(pts, np.float32)
    y, x = np.mgrid[0:N, 0:N].astype(np.float32)
    d1 = np.full((N, N), 1e9, np.float32)
    d2 = np.full((N, N), 1e9, np.float32)
    for px, py in pts:
        dx = (x - px + N / 2) % N - N / 2
        dy = (y - py + N / 2) % N - N / 2
        d = np.sqrt(dx * dx + dy * dy)
        d2 = np.where(d < d1, d1, np.minimum(d2, d))
        d1 = np.minimum(d1, d)
    edge = d2 - d1
    return np.clip(edge / 7.0, 0, 1) ** 0.5 + 0.15 * np.clip(1 - d1 / (g * 0.7), 0, 1)


def skin(rng):
    h = np.zeros((N, N), np.float32)
    for _ in range(700):
        r = rng.uniform(2, 7)
        R = int(r * 2.5) + 1
        y, x = np.mgrid[-R:R + 1, -R:R + 1].astype(np.float32)
        k = np.exp(-(x * x + y * y) / (r * r)) * rng.uniform(0.2, 1.0)
        wrap_stamp(h, *rng.uniform(0, N, 2), k, 'add')
    return h


def blur(h, n=1):
    for _ in range(n):
        h = (h + np.roll(h, 1, 0) + np.roll(h, -1, 0) + np.roll(h, 1, 1) + np.roll(h, -1, 1)) / 5
    return h


def to_normal(h, strength):
    h = (h - h.min()) / max(1e-6, h.max() - h.min())
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 0.5
    dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * 0.5
    # image rows run down; green up (OpenGL)
    nx, ny, nz = -dx * strength, dy * strength, np.ones_like(h)
    L = np.sqrt(nx * nx + ny * ny + nz * nz)
    return np.stack([nx / L, ny / L, nz / L], -1) * 0.5 + 0.5


def save_png(rgb, path):
    import bpy
    name = os.path.basename(path)
    img = bpy.data.images.get(name)
    if img:
        bpy.data.images.remove(img)
    img = bpy.data.images.new(name, N, N, alpha=False, float_buffer=False)
    img.colorspace_settings.name = 'Non-Color'
    rgba = np.ones((N, N, 4), np.float32)
    rgba[..., :3] = rgb[::-1]  # (Blender's rows run up)
    img.pixels.foreach_set(rgba.ravel())
    img.filepath_raw = path
    img.file_format = 'PNG'
    img.save()
    bpy.data.images.remove(img)


MAPS = {
    'fur': (lambda r: blur(fur(r), 1), 9.0),
    'scales': (lambda r: blur(scales(r, 32), 1), 5.0),
    'feathers': (lambda r: blur(scales(r, 42, elong=1.7, rachis=0.25), 1), 5.0),
    'plates': (lambda r: blur(plates(r), 2), 6.0),
    'skin': (lambda r: blur(skin(r), 1), 7.0),
}


def scratches(rng):
    """fine scratches and scuffs (a grey tile: the guns' roughness varies with it)"""
    h = np.full((N, N), 0.5, np.float32)
    y, x = np.mgrid[0:N, 0:N].astype(np.float32)
    for _ in range(260):
        cx, cy = rng.uniform(0, N, 2)
        a = rng.normal(0.3, 0.6)
        L = rng.uniform(8, 60)
        dx = (x - cx + N / 2) % N - N / 2
        dy = (y - cy + N / 2) % N - N / 2
        along = dx * math.cos(a) + dy * math.sin(a)
        across = -dx * math.sin(a) + dy * math.cos(a)
        m = (np.abs(across) < 0.6) & (np.abs(along) < L / 2)
        h[m] -= rng.uniform(0.15, 0.35)
    # soft scuffs
    for _ in range(40):
        r = rng.uniform(6, 22)
        R = int(r * 2.2)
        yy, xx = np.mgrid[-R:R + 1, -R:R + 1].astype(np.float32)
        k = np.exp(-(xx * xx + yy * yy) / (r * r)) * rng.uniform(-0.12, 0.12)
        wrap_stamp(h, *rng.uniform(0, N, 2), k, 'add')
    return np.clip(blur(h, 1), 0, 1)


def build(outdir):
    os.makedirs(outdir, exist_ok=True)
    for name, (fn, strength) in MAPS.items():
        rng = np.random.default_rng(sum(name.encode()) * 7919)
        save_png(to_normal(fn(rng), strength), os.path.join(outdir, f'detail_{name}.png'))
    sc = scratches(np.random.default_rng(4242))
    save_png(np.stack([sc, sc, sc], -1), os.path.join(outdir, 'detail_scratches.png'))
