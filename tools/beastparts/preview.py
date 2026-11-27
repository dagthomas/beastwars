# Assemble a beast from the built parts on render/models.js's joint layout
# (rest pose) inside Blender, to look at the parts together:
#   preview.assemble(made, dict(head='wolf', body='normal', legs='long', tail='bushy'), x=0)
# Colours: region -> preview material.

import math
import bpy
from mathutils import Matrix, Vector
from parts_body import BODY, LEGS, ARM_UPPER, ARM_FORE, TAIL

C = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))  # game -> Blender
Ci = C.inverted()

TAIL_BASE = {'bushy': -1.9, 'long': -2.2, 'thin': -2.4, 'lizard': -1.35, 'fishtail': -1.75}
TAIL_CURL = {'bushy': -0.1, 'long': -0.08, 'thin': -0.15, 'lizard': 0.04, 'fishtail': 0.1}


def T(x, y, z):
    return Matrix.Translation((x, y, z))


def Rz(a):
    return Matrix.Rotation(a, 4, 'Z')


def mat(name, rgb):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.diffuse_color = (*rgb, 1)
    return m


def place(made, key, M, cols, col, scale=None):
    out = []
    for src in made.get(key, []):
        ob = src.copy()
        ob.name = 'pv.' + src.name
        region = src.name.rsplit('.', 1)[1]
        ob.color = (*cols.get(region, (1, 0, 1)), 1)
        S = Matrix.Diagonal((*(scale or (1, 1, 1)), 1))
        ob.matrix_world = C @ M @ S @ Ci
        col.objects.link(ob)
        out.append(ob)
    return out


def hexc(h):
    return tuple(((h >> s) & 255) / 255 for s in (16, 8, 0))


def assemble(made, a, x=0.0, cols=None, colname='preview', pose=None):
    col = bpy.data.collections.get(colname)
    if not col:
        col = bpy.data.collections.new(colname)
        bpy.context.scene.collection.children.link(col)
    fur, belly, acc = hexc(a.get('fur', 0x8a8f99)), hexc(a.get('belly', 0xdfe3e8)), hexc(a.get('accent', 0x33363d))
    cols = cols or {
        'fur': fur, 'front': belly, 'muzzle': belly, 'paw': belly, 'sole': acc, 'tip': belly, 'accent': acc,
        'nose': hexc(0x1a1210), 'claw': hexc(0xe8e0cc), 'nail': hexc(0x2a2420), 'claw_dark': hexc(0x1a1614),
        'scaly': hexc(0xe8b830), 'hoof': hexc(0x2a2420), 'dark': hexc(0x3a0e14), 'patch': acc, 'pink': hexc(0xe07a8a),
        'beak': hexc(0xe8b030), 'beak_lo': hexc(0xc88e22),
    }
    B, Lg = BODY[a['body']], LEGS[a['legs']]
    H, chestY = B['h'], B['h'] * 0.45
    hipH = Lg['thigh'] + Lg['shin'] + 1
    root = T(x, 0, 0)
    hips = root @ T(0, hipH, 0)
    spine = hips
    chest = spine @ T(0, chestY, 0)
    neck = chest @ T(0, H - chestY, 0)
    head = neck @ T(0, 1, 0)
    place(made, f"body.{a['body']}.spine", spine, cols, col)
    place(made, f"body.{a['body']}.chest", chest, cols, col)
    place(made, f"body.{a['body']}.neck", neck, cols, col)
    for side, hand in ((-1, 'L'), (1, 'R')):
        sh = chest @ T(1, H - 3 - chestY, side * B['shoulder']) @ Matrix.Rotation(-side * 0.12, 4, 'X')
        if pose == 'gun':
            sh = sh @ Rz(1.25) @ Matrix.Rotation(side * 0.35, 4, 'Y')
        el = sh @ T(0, -ARM_UPPER, 0) @ Rz(0.5 if pose != 'gun' else 0.9)
        hd = el @ T(0, -ARM_FORE, 0)
        place(made, f"arm.{a['body']}.upper.{hand}", sh, cols, col)
        place(made, f"arm.{a['body']}.fore.{hand}", el, cols, col)
        place(made, f'hand.std.{hand}', hd, cols, col)
        hp = hips @ T(0, 0, side * B['hip'])
        kn = hp @ T(0, -Lg['thigh'], 0)
        an = kn @ T(0, -Lg['shin'], 0)
        place(made, f"leg.{a['legs']}.thigh.{hand}", hp, cols, col)
        place(made, f"leg.{a['legs']}.shin.{hand}", kn, cols, col)
        place(made, f"foot.{a['legs']}", an, cols, col)
    t = a.get('tail')
    if t in TAIL:
        seg = hips @ T(-B['r'], 2, 0) @ Rz(TAIL_BASE[t])
        for i in range(len(TAIL[t]['col'])):
            if i:
                seg = seg @ T(0, -TAIL[t]['len'], 0) @ Rz(TAIL_CURL[t])
            place(made, f'tail.{t}.{i}', seg, cols, col)
    hk = a['head']
    for piece in ('skull', 'snout', 'nose', 'jaw'):
        place(made, f'head.{hk}.{piece}', head, cols, col)
    import parts_head
    an = parts_head.ANCHORS.get(hk) or {}
    if an.get('eye'):
        x, y, z, r = an['eye']
        for s in (-1, 1):
            yaw = s * an.get('eyeYaw', 1.0)
            # pupil out along the eye's look direction
            d = (math.sin(abs(yaw)), 0, s * math.cos(abs(yaw)))
            sphere(col, head @ T(x, y, s * z), r, (0.95, 0.75, 0.2))
            sphere(col, head @ T(x + d[0] * r * 0.75, y, s * z + d[2] * r * 0.75), r * 0.42, (0.03, 0.03, 0.03))
    return col


def sphere(col, M, r, rgb):
    import bmesh
    me = bpy.data.meshes.new('eye')
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=12, v_segments=8, radius=r)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new('pv.eye', me)
    ob.matrix_world = C @ M @ Ci
    ob.color = (*rgb, 1)
    col.objects.link(ob)


def clear(colname='preview'):
    col = bpy.data.collections.get(colname)
    if col:
        for ob in list(col.objects):
            bpy.data.objects.remove(ob, do_unlink=True)


def shoot(path, target=(0, 0, 28), dist=120, yaw=-40, pitch=8, lens=60, res=(900, 1100)):
    """a workbench render (object colours, flat-ish studio light)"""
    sc = bpy.context.scene
    cam = bpy.data.objects.get('pvcam')
    if not cam:
        cam = bpy.data.objects.new('pvcam', bpy.data.cameras.new('pvcam'))
        sc.collection.objects.link(cam)
    cam.data.lens = lens
    yr, pr = math.radians(yaw), math.radians(pitch)
    tgt = Vector(target)
    # yaw 0: looking at the beast's face (it faces +x in Blender)
    d = Vector((math.cos(pr) * math.cos(yr), math.cos(pr) * math.sin(yr), math.sin(pr)))
    cam.location = tgt + d * dist
    cam.rotation_euler = (tgt - cam.location).to_track_quat('-Z', 'Y').to_euler()
    sc.camera = cam
    sc.render.engine = 'BLENDER_WORKBENCH'
    sh = sc.display.shading
    sh.light = 'STUDIO'
    sh.color_type = 'OBJECT'
    sh.show_shadows = True
    sh.show_cavity = True
    sc.display.shading.show_object_outline = False
    sc.render.resolution_x, sc.render.resolution_y = res
    sc.render.resolution_percentage = 100
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True)
