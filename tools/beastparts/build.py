# Beast parts: builds every authored part and exports client/models/beastparts.glb
# (packed by pack.mjs on export: the beasts' own pieces go to beastbody.glb)
#
#   "C:/Program Files/Blender Foundation/Blender 5.2/blender.exe" -b --python tools/beastparts/build.py
#
# (or exec'd inside a running Blender to look at the parts). Node names are
# slot.variant.piece.region; render/beastmesh.js reads them back. Every
# piece is authored in its joint's frame for the reference proportions in
# shared/appearance.js (BODY / LEGS, ARM_UPPER / ARM_FORE in models.js); the
# game stretches it to the beast's actual ones.

import importlib

import bpy
from mathutils import Matrix
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__)) if '__file__' in globals() else 'X:/KODE/beastwars/tools/beastparts'
sys.path.insert(0, HERE)
import lib  # noqa: E402
import parts_body  # noqa: E402
import parts_head  # noqa: E402
import sculpt  # noqa: E402
import parts_anat  # noqa: E402
import parts_ears  # noqa: E402
import parts_tail  # noqa: E402
import parts_gear  # noqa: E402
for m in (lib, sculpt, parts_body, parts_anat, parts_ears, parts_gear, parts_head, parts_tail):
    importlib.reload(m)

ROOT = os.path.normpath(os.path.join(HERE, '..', '..'))
OUT = os.path.join(ROOT, 'client', 'models', 'beastparts.glb')


def build(only=None):
    col = lib.fresh_collection('beastparts')
    made = {}
    for src in (parts_anat.build_all(), parts_ears.build_all(), parts_head.build_all()):
        for name, part in src.items():
            if not only or any(name.startswith(o) for o in only):
                made[name] = lib.to_objects(part, name, col)
    for src in (parts_body.PARTS, parts_head.PARTS):
        for name, fn in src.items():
            if only and not any(name.startswith(o) for o in only):
                continue
            part = fn()
            made[name] = lib.to_objects(part, name, col)
    return col, made


ART = os.path.join(HERE, 'art')


def collect():
    parts = parts_anat.build_all()
    trunks = {k: (parts[f'body.{k}.spine'], parts[f'body.{k}.chest']) for k in parts_body.BODY}
    for src in (parts_gear.build_all(trunks), parts_ears.build_all(), parts_head.build_all(), parts_tail.build_all()):
        parts.update(src)
    for name, fn in parts_body.PARTS.items():
        parts[name] = fn()
    return parts


def export():
    import json
    import bake
    import textures
    importlib.reload(bake)
    models = os.path.dirname(OUT)
    os.makedirs(models, exist_ok=True)
    parts = collect()
    work = lib.fresh_collection('beastparts_pieces')
    objs = {n: bake.piece_object(p, n, work) for n, p in sorted(parts.items())}
    for ob in objs.values():
        bake.unwrap(ob)
    maps = bake.textures(objs, parts, ART)
    normal, tint, A = bake.pack(objs, maps)
    bake.save_atlas(normal, os.path.join(models, 'beast_normal.webp'))
    bake.save_atlas(tint, os.path.join(models, 'beast_tint.webp'))
    for ob in objs.values():
        # (the pattern's uvs first: TEXCOORD_0, the atlas', the detail's)
        ob.data.uv_layers.active = ob.data.uv_layers['UVMap']
    col = work
    lib.export_glb(col, OUT)
    textures.build(models)
    # the guns: their own pieces, maps and atlas (guns.py)
    import guns
    importlib.reload(guns)
    gcol = lib.fresh_collection('guns')
    ghi = lib.fresh_collection('guns_high')
    glows, ghighs = guns.build_all(gcol, ghi)
    # the pickups and powerups (items.py), in the guns' atlas
    import items
    importlib.reload(items)
    ilows, ihighs = guns.build_all(gcol, ghi, items.ITEMS)
    glows.update(ilows)
    ghighs.update(ihighs)
    # the hand-crafted models (craft/*.blend) win over the scripted ones
    clows, chighs = guns.load_craft(gcol, ghi, os.path.join(HERE, 'craft'))
    for n, o in clows.items():
        if n in glows:
            bpy.data.objects.remove(glows[n], do_unlink=True)
        o.name = n  # (the scripted one is gone: the crafted one takes its name)
        glows[n] = o
    ghighs.update(chighs)
    print('crafted:', ', '.join(sorted(clows)) or 'none')

    class Src:  # (what bake.py needs of a piece: where its high mesh is)
        def __init__(self, high):
            self.high, self.frame, self.cage, self.ray, self.wear = high, Matrix.Identity(4), 0.12, 0.6, True
    for ob in glows.values():
        bake.unwrap(ob)
    gmaps = bake.textures(glows, {n: Src(h) for n, h in ghighs.items()}, ART)
    gn, gt, GA = bake.pack(glows, gmaps, sizes=(2048, 4096))
    bake.save_atlas(gn, os.path.join(models, 'gun_normal.webp'))
    bake.save_atlas(gt, os.path.join(models, 'gun_tint.webp'))
    for ob in glows.values():
        ob.data.uv_layers.active = ob.data.uv_layers['UVMap']
    lib.export_glb(gcol, os.path.join(models, 'guns.glb'))
    with open(OUT.replace('.glb', '.json'), 'w') as f:
        json.dump({'heads': parts_head.ANCHORS, 'atlas': A, 'guns': guns.ANCHORS, 'gunAtlas': GA}, f, indent=1)
    gtris = sum(len(o.data.polygons) for o in glows.values())
    print(f'guns: {len(glows)} pieces, {gtris} faces, atlas {GA}')
    sculpt.clear_highs()
    # the library to paint in: every piece unwrapped, its maps beside it
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(ART, 'beastparts.blend'), copy=True)
    tris = sum(len(o.data.polygons) for o in col.objects)
    print(f'beastparts: {len(objs)} pieces, {tris} faces, atlas {A} -> {OUT}')


if __name__ == '__main__' or os.environ.get('BEASTPARTS_EXPORT'):
    export()
