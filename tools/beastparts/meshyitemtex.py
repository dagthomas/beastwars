# The game's texture maps for a Meshy item (after meshyitem.py):
#   python tools/beastparts/meshyitemtex.py <dir with item_<id>_src.png> <id> [name:hexcolour ...]
# Writes client/models/item_<id>_n.webp (the normal map, if it has one),
# _orm.webp or _s.webp (from a metal / roughness map), _e.webp (glow) and the colour
# map: as it is (item_<id>.webp), or one per tint (item_<id>_<name>.webp):
# the colour map's brightness, curved so the plates take the colour bright
# and the dark trim stays dark, times the tint (the armour tiers).
import sys, os
import numpy as np
from PIL import Image

src_dir, item_id = sys.argv[1], sys.argv[2]
tints = [a.split(':') for a in sys.argv[3:]]
out = os.path.join(os.path.dirname(__file__), '..', '..', 'client', 'models')
SIZE = 1024

def load(tag):
    return Image.open(os.path.join(src_dir, f'item_{item_id}_{tag}.png')).convert('RGB').resize((SIZE, SIZE), Image.LANCZOS)

# the normal map, if there is one (the cleaned guns and missiles have none)
if os.path.exists(os.path.join(src_dir, f'item_{item_id}_n_src.png')):
    load('n_src').save(os.path.join(out, f'item_{item_id}_n.webp'), quality=90)
# the glow map (emission), if it lights anything: lit panels, screens
em = os.path.join(src_dir, f'item_{item_id}_e_src.png')
if os.path.exists(em):
    e = load('e_src')
    peak = np.asarray(e).max() / 255
    if peak > 0.05:
        e.save(os.path.join(out, f'item_{item_id}_e.webp'), quality=85)
    print('glow map: peak', round(float(peak), 3), '' if peak > 0.05 else '(dark: left out)')
# the metal / roughness map (glTF: occlusion in red, roughness in green,
# metalness in blue), if there is one: as it is for the guns and missiles
# (item_<id>_orm.webp: their PBR material reads all three), else as a shine
# map (item_<id>_s.webp: bright where the surface is smooth bare metal, dark
# on rough paint; Phong's specularMap, half size is plenty)
mr = os.path.join(src_dir, f'item_{item_id}_mr_src.png')
if os.path.exists(mr) and item_id.startswith(('gun_', 'missile_')):
    load('mr_src').save(os.path.join(out, f'item_{item_id}_orm.webp'), quality=88)
elif os.path.exists(mr):
    m = np.asarray(Image.open(mr).convert('RGB').resize((SIZE // 2, SIZE // 2), Image.LANCZOS)).astype(np.float32) / 255
    shine = (1 - m[..., 1]) ** 1.5 * (0.25 + 0.75 * m[..., 2])
    Image.fromarray((np.clip(shine, 0, 1) * 255).astype(np.uint8), 'L').save(os.path.join(out, f'item_{item_id}_s.webp'), quality=85)
    print('shine map: mean', round(float(shine.mean()), 3))
col = load('src')
if not tints:
    # NORM="mean,std": the colour map's brightness and contrast brought to
    # these (over its painted texels, not the empty black between islands):
    # a set of models made one by one ends up looking like one set
    norm = os.environ.get('NORM')
    if norm:
        tm, ts = (float(x) for x in norm.split(','))
        a = np.asarray(col).astype(np.float32) / 255
        lum = a[..., 0] * 0.2126 + a[..., 1] * 0.7152 + a[..., 2] * 0.0722
        used = lum > 0.02
        m, sd = lum[used].mean(), lum[used].std()
        b = np.clip((a - m) * (ts / max(sd, 1e-3)) + tm, 0, 1)
        b[~used] = a[~used]
        col = Image.fromarray((b * 255).astype(np.uint8))
        print(f'norm: mean {m:.3f} -> {tm}, std {sd:.3f} -> {ts}')
    col.save(os.path.join(out, f'item_{item_id}.webp'), quality=88)
else:
    a = np.asarray(col).astype(np.float32) / 255
    lum = (a[..., 0] * 0.2126 + a[..., 1] * 0.7152 + a[..., 2] * 0.0722)
    # the ramp: 0.04 -> 0.1, 0.42 -> 1.15 (linear between, clamped): the
    # plates bright and coloured, the deepest trim still dark
    k = np.clip((lum - 0.04) / (0.42 - 0.04), 0, 1) * 1.05 + 0.1
    for name, hexcol in tints:
        t = np.array([int(hexcol[i:i + 2], 16) / 255 for i in (0, 2, 4)], np.float32)
        img = np.clip(k[..., None] * t[None, None, :] * 255, 0, 255).astype(np.uint8)
        Image.fromarray(img).save(os.path.join(out, f'item_{item_id}_{name}.webp'), quality=88)
for f in sorted(os.listdir(out)):
    if f.startswith(f'item_{item_id}'):
        print(f, os.path.getsize(os.path.join(out, f)))
