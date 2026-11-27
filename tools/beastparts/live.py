# In a running Blender (the MCP bridge): rebuild the parts and render
# beasts assembled from them.
#   exec(open('X:/KODE/beastwars/tools/beastparts/live.py').read()); run([...], shots=[...])
import importlib
import sys

import bpy

sys.path.insert(0, 'X:/KODE/beastwars/tools/beastparts')
import lib  # noqa: E402
import parts_body  # noqa: E402
import parts_head  # noqa: E402
import preview  # noqa: E402
import sculpt  # noqa: E402
import parts_anat  # noqa: E402
import parts_ears  # noqa: E402

PRESETS = {
    'wolf': dict(head='wolf', body='normal', legs='long', tail='bushy', fur=0x8a8f99, belly=0xdfe3e8, accent=0x33363d),
    'fox': dict(head='fox', body='slim', legs='normal', tail='bushy', fur=0xe8742a, belly=0xfff1e0, accent=0x2b1d14),
    'bear': dict(head='bear', body='bulky', legs='stubby', tail='stub', fur=0x7a4a2a, belly=0xc49a6c, accent=0x2a1a10),
    'tiger': dict(head='cat', body='normal', legs='normal', tail='long', fur=0xf28c28, belly=0xfff4e6, accent=0x1a1410),
    'frog': dict(head='frog', body='round', legs='stubby', tail='none', fur=0x5fae3c, belly=0xd8ecb0, accent=0x1e3a14),
    'owl': dict(head='owl', body='round', legs='long', tail='feathers', fur=0x9a7650, belly=0xefe0c4, accent=0x4a3420),
    'hawk': dict(head='hawk', body='slim', legs='talons', tail='feathers', fur=0x7a5030, belly=0xf2e4cc, accent=0x3a2414),
    'falcon': dict(head='hawk', body='normal', legs='talons', tail='feathers', fur=0x56657a, belly=0xf0ece0, accent=0x1e2228),
    'croc': dict(head='croc', body='bulky', legs='stubby', tail='lizard', fur=0x4d7a3a, belly=0xd8d0a0, accent=0x2c4a22),
    'boar': dict(head='boar', body='round', legs='hooves', tail='thin', fur=0x5b4636, belly=0x8d735c, accent=0xe8e0c8),
    'rabbit': dict(head='rabbit', body='slim', legs='long', tail='pom', fur=0xf3eee6, belly=0xffffff, accent=0xf2a0b0),
    'panda': dict(head='panda', body='bulky', legs='stubby', tail='stub', fur=0xf5f5f0, belly=0xffffff, accent=0x1c1c1c),
    'stag': dict(head='wolf', body='slim', legs='hooves', tail='stub', fur=0xa0683a, belly=0xf0e2c8, accent=0x3a2414),
    'koi': dict(head='fish', body='round', legs='stubby', tail='fishtail', fur=0xf6f0e6, belly=0xffffff, accent=0xe4501c),
}


def rebuild():
    for m in (lib, sculpt, parts_body, parts_anat, parts_ears, parts_head, preview):
        importlib.reload(m)
    col = lib.fresh_collection('beastparts')
    made = {}
    for src in (parts_anat.build_all(), parts_ears.build_all(), parts_head.build_all()):
        for name, part in src.items():
            made[name] = lib.to_objects(part, name, col)
    for src in (parts_body.PARTS, parts_head.PARTS):
        for name, fn in src.items():
            made[name] = lib.to_objects(fn(), name, col)
    col.hide_render = True
    col.hide_viewport = True
    return made


def run(names, shots=(('a', -35, 6),), prefix='bp', dist=None):
    made = rebuild()
    preview.clear()
    n = len(names)
    for i, nm in enumerate(names):
        preview.assemble(made, PRESETS[nm], x=(i - (n - 1) / 2) * 34)
    d = dist or (110 + 34 * n)
    out = []
    for tag, yaw, pitch in shots:
        path = f'X:/screens/{prefix}_{tag}.png'
        preview.shoot(path, target=(0, 0, 30), dist=d, yaw=yaw, pitch=pitch, res=(min(1800, 600 + 380 * n), 1000))
        out.append(path)
    return out
