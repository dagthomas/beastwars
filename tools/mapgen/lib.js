// A small authoring model for Beastwars arenas, turned into q3edit MCP
// operations (see build.js).
//
// The world is a grid of columns (CELL units square). Every column starts
// solid from zMin to zTop; carve() opens air spans in it and fill() closes
// them again, so a layout is "dig the rooms, corridors and the open field
// out of rock", and the result is always sealed. Columns are merged into
// boxes, textured by role (floors on tops, ceilings on bottoms, walls or
// trim on the sides) and by zone (areas with their own palette). Air that
// reaches zTop is open to the sky.
//
// Details (stairs, ramps, pillars, lamps, jump pads, teleporters) and
// entities are added on top as their own operations.

export const CELL = 32;

// the bounds of a solid detail operation, or null
function bboxOf(o) {
  if (['create_box', 'create_stairs', 'create_wedge', 'create_prefab', 'create_primitive'].includes(o.type)) return [o.mins, o.maxs];
  if (o.type === 'create_brush') {
    const pts = o.faces.flatMap((f) => f.points);
    return [0, 1].map((m) => [0, 1, 2].map((c) => (m ? Math.max : Math.min)(...pts.map((p) => p[c]))));
  }
  return null;
}

const key = (i, j) => i * 100003 + j;
const unkey = (k) => { const i = Math.round(k / 100003); return [i, k - i * 100003]; };
// is (x, y, z) inside one of the boxes [x0, y0, z0, x1, y1, z1]?
const inZones = (zones, x, y, z) => zones.some(([x0, y0, z0, x1, y1, z1]) => x >= x0 && x < x1 && y >= y0 && y < y1 && z >= z0 && z < z1);

function addSpan(spans, a, b) {
  const out = [];
  let na = a, nb = b;
  for (const [s, e] of spans) {
    if (e < na || s > nb) out.push([s, e]);
    else { na = Math.min(na, s); nb = Math.max(nb, e); }
  }
  out.push([na, nb]);
  return out.sort((x, y) => x[0] - y[0]);
}

function subSpan(spans, a, b) {
  const out = [];
  for (const [s, e] of spans) {
    if (e <= a || s >= b) { out.push([s, e]); continue; }
    if (s < a) out.push([s, a]);
    if (e > b) out.push([b, e]);
  }
  return out;
}

export class Arena {
  // bounds: [x0, y0, x1, y1] (multiples of CELL), theme: default palette
  constructor({ name, title, bounds, zMin, zTop, theme, sky, worldspawn = {} }) {
    Object.assign(this, { name, title, bounds, zMin, zTop, theme, sky, worldspawn });
    this.stripTextures = new Set(['dsi/cretetrimlight2', 'dsi/cretetrimlight2r', 'evil8_trim/e8trimlight2_blue', 'evil8_trim/e8trimlight2_red']);
    this.shaders = new Map(); // custom shader name -> script text (packed into the pk3)
    this.lampLight = 0; // > 0: every lamp also gets a point light this strong
    this.cols = new Map(); // column key -> air spans [[z0, z1], ...]
    this.zones = []; // [{x0, y0, x1, y1, z0, z1, theme}] later ones win
    this.extra = []; // detail / entity operations
    this.detailIds = new Set();
    this.n = 0;
  }

  id(prefix) { return `${prefix}${++this.n}`; }

  cells(x0, y0, x1, y1, fn) {
    const [bx0, by0, bx1, by1] = this.bounds;
    const i0 = Math.max(Math.floor(Math.min(x0, x1) / CELL), Math.floor(bx0 / CELL) + 1);
    const i1 = Math.min(Math.ceil(Math.max(x0, x1) / CELL), Math.ceil(bx1 / CELL) - 1);
    const j0 = Math.max(Math.floor(Math.min(y0, y1) / CELL), Math.floor(by0 / CELL) + 1);
    const j1 = Math.min(Math.ceil(Math.max(y0, y1) / CELL), Math.ceil(by1 / CELL) - 1);
    for (let i = i0; i < i1; i++) for (let j = j0; j < j1; j++) fn(i, j);
  }

  // open air in a box
  carve(x0, y0, z0, x1, y1, z1) {
    this.cells(x0, y0, x1, y1, (i, j) => {
      const k = key(i, j);
      this.cols.set(k, addSpan(this.cols.get(k) || [], Math.min(z0, z1), Math.max(z0, z1)));
    });
    return this;
  }

  // make a box solid again (platforms, walls, pillars that are part of the shell)
  fill(x0, y0, z0, x1, y1, z1) {
    this.cells(x0, y0, x1, y1, (i, j) => {
      const k = key(i, j);
      if (this.cols.has(k)) this.cols.set(k, subSpan(this.cols.get(k), Math.min(z0, z1), Math.max(z0, z1)));
    });
    return this;
  }

  // a palette override for shell surfaces inside a box
  zone(x0, y0, z0, x1, y1, z1, theme) { this.zones.push({ x0, y0, z0, x1, y1, z1, theme }); return this; }

  // z heights where zones covering this column start or end
  cutsAt(x, y) {
    const out = new Set();
    for (const zn of this.zones) {
      if (x >= zn.x0 && x < zn.x1 && y >= zn.y0 && y < zn.y1) { out.add(zn.z0); out.add(zn.z1); }
    }
    return [...out].sort((p, q) => p - q);
  }

  themeAt(x, y, z) {
    let t = this.theme;
    for (const zn of this.zones) {
      if (x >= zn.x0 && x < zn.x1 && y >= zn.y0 && y < zn.y1 && z >= zn.z0 && z < zn.z1) t = { ...t, ...zn.theme };
    }
    return t;
  }

  // ---------------------------------------------------------------- details

  push(op, detail = true) {
    op.id = op.id || this.id(op.type.replace('create_', ''));
    if (detail && op.type !== 'create_entity' && op.type !== 'create_patch') this.detailIds.add(op.id);
    this.extra.push(op);
    return op.id;
  }

  box(mins, maxs, textures, detail = true) {
    const t = typeof textures === 'string' ? { texture: textures } : { textures };
    return this.push({ type: 'create_box', mins, maxs, ...t }, detail);
  }

  // stairs rising toward dir (x+, x-, y+, y-) from z0 to z1, 16 units a step
  stairs(x0, y0, x1, y1, z0, z1, dir, tex = {}) {
    const t = this.themeAt((x0 + x1) / 2, (y0 + y1) / 2, z0 + 1);
    const steps = Math.max(1, Math.round((z1 - z0) / 16));
    return this.push({
      type: 'create_stairs', mins: [x0, y0, z0], maxs: [x1, y1, z1], direction: dir, steps,
      textures: { treads: tex.treads || t.step || t.floor, risers: tex.risers || t.trim, sides: tex.sides || t.trim, underside: t.trim },
    });
  }

  // a wedge ramp rising toward dir
  ramp(x0, y0, x1, y1, z0, z1, dir, tex) {
    const t = this.themeAt((x0 + x1) / 2, (y0 + y1) / 2, z0 + 1);
    return this.push({ type: 'create_wedge', mins: [x0, y0, z0], maxs: [x1, y1, z1], direction: dir, texture: tex || t.ramp || t.floor });
  }

  // square pillar with a trim base and cap
  pillar(cx, cy, z0, z1, w = 48, tex = {}) {
    const t = this.themeAt(cx, cy, z0 + 1), h = w / 2, b = h + 8;
    this.box([cx - b, cy - b, z0], [cx + b, cy + b, z0 + 16], tex.trim || t.trim);
    this.box([cx - h, cy - h, z0 + 16], [cx + h, cy + h, z1 - 16], tex.pillar || t.pillar || t.wall);
    this.box([cx - b, cy - b, z1 - 16], [cx + b, cy + b, z1], tex.trim || t.trim);
  }

  // a lamp panel hanging under a ceiling at z (its light comes from the shader)
  ceilLamp(cx, cy, z, w = 64, l = 64, tex) {
    const t = this.themeAt(cx, cy, z - 1);
    this.box([cx - w / 2 - 8, cy - l / 2 - 8, z - 4], [cx + w / 2 + 8, cy + l / 2 + 8, z], t.trim);
    this.box([cx - w / 2, cy - l / 2, z - 12], [cx + w / 2, cy + l / 2, z - 4], { top: 'common/caulk', bottom: tex || t.lamp, sides: t.trim });
    if (this.lampLight) this.light(cx, cy, z - 40, this.lampLight, t.lampColor);
  }

  // a lamp strip on a wall: face = which way it shines (x+, x-, y+, y-)
  wallLamp(x, y, z, face, len = 64, h = 16, tex) {
    const t = this.themeAt(x, y, z);
    const d = 8, L = len / 2;
    const mins = face[0] === 'x' ? [face[1] === '+' ? x : x - d, y - L, z] : [x - L, face[1] === '+' ? y : y - d, z];
    const maxs = face[0] === 'x' ? [face[1] === '+' ? x + d : x, y + L, z + h] : [x + L, face[1] === '+' ? y + d : y, z + h];
    this.box(mins, maxs, tex || t.wallLamp || t.lamp);
    if (this.lampLight) {
      const o = 32, [dx, dy] = { 'x+': [o, 0], 'x-': [-o, 0], 'y+': [0, o], 'y-': [0, -o] }[face];
      this.light(x + dx, y + dy, z + h / 2, this.lampLight * 0.8, t.lampColor);
    }
  }

  light(x, y, z, light = 300, color = null) {
    const properties = { light: String(light) };
    if (color) properties._color = color.join(' ');
    return this.push({ type: 'create_entity', classname: 'light', origin: [x, y, z], properties });
  }

  // jump pad on the floor at z, launching to apex (the top of its arc)
  jumpPad(cx, cy, z, apex, r = 48) {
    const t = this.themeAt(cx, cy, z + 1);
    this.push({
      type: 'create_prefab', prefab: 'jump_pad_base', mins: [cx - r - 8, cy - r - 8, z], maxs: [cx + r + 8, cy + r + 8, z + 8],
      texture: t.padBase || t.trim, textures: { focal: t.pad, sides: t.padBase || t.trim, bottom: 'common/caulk' },
    });
    this.push({ type: 'create_jump_pad', mins: [cx - r, cy - r, z + 8], maxs: [cx + r, cy + r, z + 24], apex }, false);
    this.light(cx, cy, z + 48, 200, t.padLight || [0.4, 0.7, 1]);
  }

  // teleporter: a framed swirl panel standing on the floor at z, which the
  // player walks into along `along` (x or y); dest and exitAngle as in Q3
  teleporter(cx, cy, z, dest, exitAngle, along = 'x') {
    const t = this.themeAt(cx, cy, z + 1);
    const W = 56, H = 112; // opening half-width, height
    const ax = along === 'x';
    // (u: across the opening, v: along the walk axis) -> world box
    const B = (u0, v0, z0, u1, v1, z1) => (ax ? [[cx + v0, cy + u0, z0], [cx + v1, cy + u1, z1]] : [[cx + u0, cy + v0, z0], [cx + u1, cy + v1, z1]]);
    const add = (u0, v0, z0, u1, v1, z1, tex) => { const [mn, mx] = B(u0, v0, z0, u1, v1, z1); this.box(mn, mx, tex); };
    add(-W - 24, -32, z, W + 24, 32, z + 8, { top: t.trim, sides: t.trim, bottom: 'common/caulk' }); // step
    add(-W - 24, -24, z + 8, -W, 24, z + H + 24, t.trim); // posts
    add(W, -24, z + 8, W + 24, 24, z + H + 24, t.trim);
    add(-W - 24, -24, z + H + 8, W + 24, 24, z + H + 40, { top: t.trim, sides: t.trim, bottom: t.lamp }); // lintel, lamp underneath
    add(-W, -2, z + 8, W, 2, z + H + 8, t.tele || 'cosmo_sfx/teleporter'); // the swirl
    const [mn, mx] = B(-W, -20, z + 8, W, 20, z + H + 8);
    this.push({ type: 'create_teleporter', mins: mn, maxs: mx, destination: dest, exitAngle }, false);
    for (const v of [-56, 56]) { const [p] = B(0, v, z + 72, 0, v, z + 72); this.light(p[0], p[1], p[2], 140, t.teleLight || [0.6, 0.5, 1]); }
  }

  // pilasters along a wall line: from (x0,y0) to (x1,y1) (axis-aligned),
  // sticking out toward `face` (x+, x-, y+, y-), every `step` units
  pilasters(x0, y0, x1, y1, z0, z1, face, step = 256, w = 32, d = 16, lamp = false) {
    const t = this.themeAt((x0 + x1) / 2, (y0 + y1) / 2, z0 + 1);
    const alongX = y0 === y1;
    const len = alongX ? x1 - x0 : y1 - y0;
    const n = Math.max(1, Math.round(len / step));
    for (let k = 0; k <= n; k++) {
      const p = (alongX ? x0 : y0) + (len * k) / n;
      const s = face[1] === '+' ? 1 : -1;
      const wall = alongX ? y0 : x0;
      const lo = Math.min(wall, wall + s * d), hi = Math.max(wall, wall + s * d);
      const blo = Math.min(wall, wall + s * (d + 8)), bhi = Math.max(wall, wall + s * (d + 8));
      const P = (o0, o1, z0_, z1_, l, h) => (alongX ? [[p - o0, l, z0_], [p + o1, h, z1_]] : [[l, p - o0, z0_], [h, p + o1, z1_]]);
      let [mn, mx] = P(w / 2 + 8, w / 2 + 8, z0, z0 + 24, blo, bhi); this.box(mn, mx, t.trim);
      [mn, mx] = P(w / 2, w / 2, z0 + 24, z1 - 16, lo, hi); this.box(mn, mx, t.pillar || t.wall);
      [mn, mx] = P(w / 2 + 8, w / 2 + 8, z1 - 16, z1, blo, bhi); this.box(mn, mx, t.trim);
      if (lamp && k > 0 && k < n) {
        const lz = Math.min(z1 - 64, z0 + 160);
        [mn, mx] = P(8, 8, lz, lz + 48, Math.min(wall + s * d, wall + s * (d + 6)), Math.max(wall + s * d, wall + s * (d + 6)));
        const out = s * (d + 24);
        const lx = alongX ? p : wall + out, ly = alongX ? wall + out : p;
        if (this.isAir(lx, ly, lz + 24) && this.isAir(lx, ly, z0 + 8)) {
          this.box(mn, mx, t.wallLamp || t.lamp);
          this.light(lx, ly, lz + 24, lamp === true ? 180 : lamp, t.lampColor);
        }
      }
    }
  }

  // a curved arch (patch) filling the top of a rectangular opening; the
  // opening runs through a wall along `along` (x or y)
  arch(x0, y0, x1, y1, z0, z1, along) {
    const t = this.themeAt((x0 + x1) / 2, (y0 + y1) / 2, z0 + 1);
    return this.push({ type: 'create_patch', preset: 'arch', mins: [x0, y0, z0], maxs: [x1, y1, z1], axis: along, texture: t.trim, textureMode: 'natural', classification: 'detail' });
  }

  // a vertical prism over a convex polygon [[x, y], ...] from z0 to z1
  prism(poly, z0, z1, textures, detail = true) {
    const area = poly.reduce((acc, p, i) => { const q = poly[(i + 1) % poly.length]; return acc + p[0] * q[1] - q[0] * p[1]; }, 0);
    const P = area > 0 ? poly : [...poly].reverse(); // counter-clockwise
    const t = typeof textures === 'string' ? { top: textures, bottom: textures, sides: textures } : textures;
    const faces = [
      { points: [[P[0][0], P[0][1], z1], [P[1][0], P[1][1], z1], [P[2][0], P[2][1], z1]], texture: t.top },
      { points: [[P[0][0], P[0][1], z0], [P[2][0], P[2][1], z0], [P[1][0], P[1][1], z0]], texture: t.bottom },
    ];
    for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length];
      faces.push({ points: [[a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1]], texture: t.sides });
    }
    return this.push({ type: 'create_brush', faces }, detail);
  }

  // a 45-degree corner filler in the room corner at (x, y): q = which corner
  // of the room it is ('ne' = the max-x / max-y corner), legs `size` long
  corner(x, y, z0, z1, size, q, tex) {
    const t = this.themeAt(x, y, z0 + 1);
    const sx = q.includes('e') ? -1 : 1, sy = q.includes('n') ? -1 : 1;
    return this.prism([[x, y], [x + sx * size, y], [x, y + sy * size]], z0, z1, { top: t.trim, bottom: 'common/caulk', sides: tex || t.wall }, false);
  }

  // an angled wall slab between two points (45-degree runs), `thick` deep toward the room side `side` (+1/-1 normal)
  angledWall(x0, y0, x1, y1, z0, z1, thick = 32, tex) {
    const t = this.themeAt((x0 + x1) / 2, (y0 + y1) / 2, z0 + 1);
    const dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy), nx = -dy / l * thick, ny = dx / l * thick;
    return this.prism([[x0, y0], [x1, y1], [x1 + nx, y1 + ny], [x0 + nx, y0 + ny]], z0, z1, { top: t.trim, bottom: t.trim, sides: tex || t.wall }, false);
  }

  // octagonal pillar with a trim base and capital
  octPillar(cx, cy, z0, z1, r = 24, tex = {}) {
    const t = this.themeAt(cx, cy, z0 + 1);
    const cyl = (rr, a, b, tx) => this.push({ type: 'create_primitive', primitive: 'cylinder', axis: 'z', sides: 8, mins: [cx - rr, cy - rr, a], maxs: [cx + rr, cy + rr, b], textures: { top: t.trim, bottom: t.trim, sides: tx } });
    cyl(r + 10, z0, z0 + 16, tex.trim || t.trim);
    cyl(r + 4, z0 + 16, z0 + 24, tex.trim || t.trim);
    cyl(r, z0 + 24, z1 - 24, tex.pillar || t.pillar || t.wall);
    cyl(r + 4, z1 - 24, z1 - 16, tex.trim || t.trim);
    cyl(r + 10, z1 - 16, z1, tex.trim || t.trim);
  }

  // a floating walkable slab (bridge, ledge, platform): top at z, `chamfer`
  // bevels its corners (all, or the listed ones: 'min-min', 'max-min', ... as x-y)
  platform(x0, y0, x1, y1, z, thick = 16, chamfer = 0, corners) {
    const t = this.themeAt((x0 + x1) / 2, (y0 + y1) / 2, z + 1);
    const sides = t.edge || t.trim;
    const id = this.push({ type: 'create_box', mins: [x0, y0, z - thick], maxs: [x1, y1, z], textures: { top: t.floor, bottom: t.ceiling, sides }, ...(this.stripTextures.has(sides) ? { textureTransforms: { sides: { fit: true } } } : {}) }, !chamfer);
    // (a chamfer replaces the brush: classify it first, the bevel keeps it)
    if (chamfer) this.push({ type: 'set_brush_classification', targets: [`@${id}`], classification: 'detail' }, false);
    if (chamfer) this.push({ type: 'chamfer_brushes', targets: [`@${id}`], amount: chamfer, axis: 'z', ...(corners ? { corners } : {}) }, false);
    return id;
  }

  // a pipe run (patch cylinder) between two points along one axis, radius r
  pipe(x0, y0, z0, x1, y1, z1, r = 12, tex) {
    const t = this.themeAt((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    const axis = x0 !== x1 ? 'x' : y0 !== y1 ? 'y' : 'z';
    const mins = [Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1)], maxs = [Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1)];
    for (const [k, c] of [['x', 0], ['y', 1], ['z', 2]]) if (k !== axis) { mins[c] -= r; maxs[c] += r; }
    return this.push({ type: 'create_patch', preset: 'cylinder', axis, mins, maxs, texture: tex || t.pipe || 'base_trim/pewter_shiney', textureMode: 'natural', classification: 'detail' }, false);
  }

  // an elevator (func_plat): a lift slab whose top rides between zLow and zHigh
  elevator(x0, y0, x1, y1, zLow, zHigh, speed = 220) {
    const t = this.themeAt((x0 + x1) / 2, (y0 + y1) / 2, zLow + 1);
    const id = this.push({ type: 'create_entity', classname: 'func_plat', properties: { height: String(zHigh - zLow), speed: String(speed), lip: '0' } }, false);
    this.push({ type: 'create_box', parent: `@${id}`, mins: [x0, y0, zHigh - 16], maxs: [x1, y1, zHigh], textures: { top: t.lift || t.step || t.floor, bottom: t.trim, sides: t.edge || t.trim } }, false);
    this.push({ type: 'create_box', parent: `@${id}`, mins: [x0 + 16, y0 + 16, zLow - (zHigh - zLow) - 16], maxs: [x1 - 16, y1 - 16, zHigh - 16], textures: { top: t.trim, bottom: t.trim, sides: t.pillar || t.trim } }, false);
    return id;
  }

  // a fan (func_rotating about z) of `blades` thin blades, radius r, at height z
  fan(cx, cy, z, r = 48, speed = 240, tex) {
    const t = this.themeAt(cx, cy, z);
    const id = this.push({ type: 'create_entity', classname: 'func_rotating', origin: [cx, cy, z], properties: { speed: String(speed) } }, false);
    const b = tex || t.fan || 'base_trim/dark_tin2';
    this.push({ type: 'create_box', parent: `@${id}`, mins: [cx - r, cy - 6, z - 2], maxs: [cx + r, cy + 6, z + 2], texture: b }, false);
    this.push({ type: 'create_box', parent: `@${id}`, mins: [cx - 6, cy - r, z - 2], maxs: [cx + 6, cy + r, z + 2], texture: b }, false);
    this.push({ type: 'create_box', parent: `@${id}`, mins: [cx - 10, cy - 10, z - 6], maxs: [cx + 10, cy + 10, z + 6], texture: t.trim }, false);
    return id;
  }

  // a glowing light strip on a wall: along (x0,y0)-(x1,y1) (axis-aligned), at
  // height z, sticking out 4 units toward `face`
  stripe(x0, y0, x1, y1, z, face, h = 8, tex) {
    const t = this.themeAt((x0 + x1) / 2, (y0 + y1) / 2, z);
    const s = face[1] === '+' ? 1 : -1, d = 4;
    const mins = face[0] === 'x' ? [Math.min(x0, x0 + s * d), Math.min(y0, y1), z] : [Math.min(x0, x1), Math.min(y0, y0 + s * d), z];
    const maxs = face[0] === 'x' ? [Math.max(x0, x0 + s * d), Math.max(y0, y1), z + h] : [Math.max(x0, x1), Math.max(y0, y0 + s * d), z + h];
    return this.push({ type: 'create_box', mins, maxs, textures: { top: t.trim, bottom: t.trim, sides: tex || t.strip || t.edge || t.lamp }, textureTransforms: { sides: { fit: true } } });
  }

  // a battered (sloping) wall base along a wall: the wall at (x0,y0)-(x1,y1),
  // the room toward `face`; `depth` out at the floor, rising `h`
  talus(x0, y0, x1, y1, z, h, face, depth = 32, tex) {
    const t = this.themeAt((x0 + x1) / 2, (y0 + y1) / 2, z + 1);
    const s = face[1] === '+' ? 1 : -1;
    const toward = face[0] + (s > 0 ? '-' : '+'); // rises toward the wall
    const mins = face[0] === 'x' ? [Math.min(x0, x0 + s * depth), Math.min(y0, y1), z] : [Math.min(x0, x1), Math.min(y0, y0 + s * depth), z];
    const maxs = face[0] === 'x' ? [Math.max(x0, x0 + s * depth), Math.max(y0, y1), z + h] : [Math.max(x0, x1), Math.max(y0, y0 + s * depth), z + h];
    return this.push({ type: 'create_wedge', mins, maxs, direction: toward, texture: tex || t.talus || t.wall2 || t.wall });
  }

  // a buttress against a wall at (x, y): a slab `w` wide sticking `d` out
  // toward `face`, with a sloped foot and a trim cap
  buttress(x, y, z0, z1, face, w = 48, d = 32, tex) {
    const t = this.themeAt(x, y, z0 + 1);
    const s = face[1] === '+' ? 1 : -1, hw = w / 2;
    const B = (o0, o1, a, b) => (face[0] === 'x' ? [[Math.min(x + s * o0, x + s * o1), y - hw, a], [Math.max(x + s * o0, x + s * o1), y + hw, b]] : [[x - hw, Math.min(y + s * o0, y + s * o1), a], [x + hw, Math.max(y + s * o0, y + s * o1), b]]);
    let [mn, mx] = B(0, d, z0 + 48, z1 - 16); this.box(mn, mx, tex || t.pillar || t.wall);
    [mn, mx] = B(0, d + 8, z1 - 16, z1); this.box(mn, mx, t.trim);
    [mn, mx] = B(0, d + 24, z0, z0 + 48);
    this.push({ type: 'create_wedge', mins: mn, maxs: mx, direction: face[0] + (s > 0 ? '-' : '+'), texture: t.trim });
  }

  // Horror lighting: lamps along a path whose glow fades in and out one after
  // another (a wave of light rolling down a corridor; Beastwars animates the
  // shader's rgbGen wave and the light it casts). points: [[x, y, ceilingZ], ...]
  fadeLamps(points, { image = 'textures/base_light/ceil1_38.tga', period = 4, base = 0.15, amp = 0.85, func = 'sin', flicker = -1, size = [32, 48], light = 90, color = [1, 0.85, 0.7] } = {}) {
    const n = points.length;
    points.forEach(([x, y, z], k) => {
      const f = k === flicker ? 'noise' : func;
      const name = `textures/beastwars/fade_${this.name}_${k}`;
      this.shaders.set(name, `${name}
{
	qer_editorimage ${image}
	q3map_surfacelight 150
	q3map_lightimage ${image}
	{
		map ${image}
		rgbGen identity
	}
	{
		map $lightmap
		blendFunc GL_DST_COLOR GL_ZERO
	}
	{
		map ${image}
		blendFunc GL_ONE GL_ONE
		rgbGen wave ${f} ${base} ${amp} ${(k / n).toFixed(3)} ${(1 / period).toFixed(3)}
	}
}
`);
      this.ceilLamp(x, y, z, size[0], size[1], name.replace(/^textures\//, ''));
      if (light) this.light(x, y, z - 48, light, color);
    });
  }

  // a horizontal band texture over the whole map between z0 and z1
  band(z0, z1, theme) {
    const [bx0, by0, bx1, by1] = this.bounds;
    return this.zone(bx0, by0, z0, bx1, by1, z1, theme);
  }

  item(classname, x, y, z, properties) {
    return this.push({ type: 'create_entity', classname, origin: [x, y, z + 16], ...(properties ? { properties } : {}) });
  }

  // a row of items (shards, bubbles) from a to b at floor z
  itemRow(classname, [x0, y0], [x1, y1], z, n) {
    for (let k = 0; k < n; k++) {
      const f = n === 1 ? 0.5 : k / (n - 1);
      this.item(classname, Math.round(x0 + (x1 - x0) * f), Math.round(y0 + (y1 - y0) * f), z);
    }
  }

  spawn(x, y, z, angle) {
    return this.push({ type: 'create_entity', classname: 'info_player_deathmatch', origin: [x, y, z + 24], properties: { angle: String(angle) } });
  }

  // is (x, y, z) open air in the shell and outside every detail box?
  isAir(x, y, z) {
    const spans = this.cols.get(key(Math.floor(x / CELL), Math.floor(y / CELL))) || [];
    if (!spans.some(([a, b]) => z > a && z < b)) return false;
    return !this.extra.some((o) => { const bb = bboxOf(o); return bb && x > bb[0][0] && x < bb[1][0] && y > bb[0][1] && y < bb[1][1] && z > bb[0][2] && z < bb[1][2]; });
  }

  // entities whose origin is not in open air
  embedded() {
    return this.extra.filter((o) => o.type === 'create_entity' && o.origin && !o.classname.startsWith('func_') && !this.isAir(...o.origin)).map((o) => `${o.classname} ${o.origin.join(' ')}`);
  }

  // ---------------------------------------------------------------- dressing

  // is the column at cell (i, j) solid over the whole height range [z0, z1]?
  solidCell(i, j, z0, z1) {
    const spans = this.cols.get(key(i, j)) || [];
    return !spans.some(([a, b]) => a < z1 && b > z0);
  }

  // Wall dressing everywhere: a baseboard where every floor meets a wall, a
  // cornice under every ceiling, and ribs along long walls. Runs break at
  // openings by themselves (the neighbour isn't solid there).
  autoDress({ base = 16, baseDepth = 8, cornice = 12, ribEvery = 128, ribW = 16, ribD = 8, ribMinWall = 160, rail = 64, skipZones = [] } = {}) {
    const runs = new Map(); // key -> {dir, line, z, top, cells: []}
    const dirs = [['x+', 1, 0], ['x-', -1, 0], ['y+', 0, 1], ['y-', 0, -1]];
    const skip = (x, y, z) => inZones(skipZones, x, y, z);
    for (const [k, spans] of this.cols) {
      const [i, j] = unkey(k);
      for (const [a, b] of spans) {
        if (a <= this.zMin || skip(i * CELL + 16, j * CELL + 16, a + 1)) continue;
        for (const [dname, di, dj] of dirs) {
          // the wall is on the (di, dj) side of this cell
          if (!this.solidCell(i + di, j + dj, a, a + base)) continue;
          // how high is the wall above this floor? (until the neighbour opens or our ceiling)
          let h = base;
          while (a + h < b && this.solidCell(i + di, j + dj, a + h, Math.min(b, a + h + 16))) h += 16;
          h = Math.min(h, b - a);
          const along = di !== 0 ? j : i, line = di !== 0 ? i : j;
          const rk = `${dname}|${line}|${a}|${b < this.zTop ? b : 'sky'}`;
          if (!runs.has(rk)) runs.set(rk, { dname, di, dj, line, a, b, cells: [] });
          runs.get(rk).cells.push([along, h]);
        }
      }
    }
    for (const r of runs.values()) {
      r.cells.sort((p, q) => p[0] - q[0]);
      // split into contiguous segments
      let seg = [];
      const flush = () => { if (seg.length) this.dressRun(r, seg, { base, baseDepth, cornice, ribEvery, ribW, ribD, ribMinWall, rail }); seg = []; };
      for (const c of r.cells) { if (seg.length && c[0] !== seg[seg.length - 1][0] + 1) flush(); seg.push(c); }
      flush();
    }
  }

  // 45-degree bevels in every inside room corner (legs `size` long), up to
  // the ceiling (or `maxH` under the sky)
  autoCorners({ size = 64, maxH = 448, skipZones = [] } = {}) {
    const n = size / CELL;
    const skip = (x, y, z) => inZones(skipZones, x, y, z);
    const airAt = (i, j, z0, z1) => (this.cols.get(key(i, j)) || []).some(([a, b]) => a <= z0 && b >= z1);
    for (const [k, spans] of this.cols) {
      const [i, j] = unkey(k);
      for (const [a, b] of spans) {
        if (a <= this.zMin || b - a < 96) continue;
        const top = Math.min(b, a + maxH);
        for (const [di, dj, q] of [[1, 1, 'ne'], [-1, 1, 'nw'], [1, -1, 'se'], [-1, -1, 'sw']]) {
          // walls on both sides of this corner cell, over the whole height
          if (!this.solidCell(i + di, j, a, top) || !this.solidCell(i, j + dj, a, top)) continue;
          // the room runs on along both walls for the bevel's legs, at this floor
          let ok = true;
          for (let t = 1; t < n && ok; t++) {
            ok = airAt(i - di * t, j, a, top) && airAt(i, j - dj * t, a, top) && this.solidCell(i - di * t, j + dj, a, top) && this.solidCell(i + di, j - dj * t, a, top);
            const fl = (ii, jj) => (this.cols.get(key(ii, jj)) || []).find(([p0, p1]) => p0 <= a && p1 >= top)?.[0];
            ok = ok && fl(i - di * t, j) === a && fl(i, j - dj * t) === a;
          }
          const x = (di > 0 ? i + 1 : i) * CELL, y = (dj > 0 ? j + 1 : j) * CELL;
          if (!ok || skip(x - di, y - dj, a + 1)) continue;
          this.corner(x, y, a, top, size, q);
        }
      }
    }
  }

  // Ceiling beams across every roofed space: a 16 x 16 beam along x every
  // `step` units of y (or along y when axis = 'y'), merged into runs under the
  // same ceiling height
  autoBeams({ step = 128, w = 16, d = 16, axis = 'x', minSpan = 96, skipZones = [] } = {}) {
    const skip = (x, y, z) => inZones(skipZones, x, y, z);
    const rows = new Map(); // `${line}|${b}` -> sorted cell indices along the beam
    for (const [k, spans] of this.cols) {
      const [i, j] = unkey(k);
      const across = axis === 'x' ? j : i, along = axis === 'x' ? i : j;
      if ((across * CELL) % step !== 0) continue;
      for (const [a, b] of spans) {
        if (b >= this.zTop || b - a < minSpan || skip(i * CELL + 16, j * CELL + 16, b - 1)) continue;
        const rk = `${across}|${b}`;
        if (!rows.has(rk)) rows.set(rk, []);
        rows.get(rk).push(along);
      }
    }
    for (const [rk, cells] of rows) {
      const [across, b] = rk.split('|').map(Number);
      cells.sort((p, q) => p - q);
      let s0 = cells[0], prev = cells[0];
      const emit = (c0, c1) => {
        if (c1 - c0 + 1 < 3) return; // short stubs look like mistakes
        const t = this.themeAt(axis === 'x' ? c0 * CELL + 16 : across * CELL, axis === 'x' ? across * CELL : c0 * CELL + 16, b - 1);
        const lo = across * CELL - w / 2, hi = across * CELL + w / 2;
        const mins = axis === 'x' ? [c0 * CELL, lo, b - d] : [lo, c0 * CELL, b - d];
        const maxs = axis === 'x' ? [(c1 + 1) * CELL, hi, b] : [hi, (c1 + 1) * CELL, b];
        this.extra.push({ type: 'create_box', id: this.id('beam'), mins, maxs, texture: t.beam || t.trim });
        this.detailIds.add(this.extra[this.extra.length - 1].id);
      };
      for (const c of cells.slice(1)) { if (c !== prev + 1) { emit(s0, prev); s0 = c; } prev = c; }
      emit(s0, prev);
    }
  }

  dressRun(r, seg, o) {
    const { di, dj, line, a, b } = r;
    const u0 = seg[0][0] * CELL, u1 = (seg[seg.length - 1][0] + 1) * CELL;
    // the wall plane (world coordinate) and which way the room is
    const wall = di > 0 ? (line + 1) * CELL : di < 0 ? line * CELL : dj > 0 ? (line + 1) * CELL : line * CELL;
    const into = di !== 0 ? -di : -dj; // toward the room
    const t = this.themeAt(di !== 0 ? wall + into * 8 : (u0 + u1) / 2, di !== 0 ? (u0 + u1) / 2 : wall + into * 8, a + 1);
    const slab = (uA, uB, depth, z0, z1, tex) => {
      const w0 = Math.min(wall, wall + into * depth), w1 = Math.max(wall, wall + into * depth);
      const mins = di !== 0 ? [w0, uA, z0] : [uA, w0, z0], maxs = di !== 0 ? [w1, uB, z1] : [uB, w1, z1];
      this.extra.push({ type: 'create_box', id: this.id('dress'), mins, maxs, texture: tex });
      this.detailIds.add(this.extra[this.extra.length - 1].id);
    };
    const minH = Math.min(...seg.map((c) => c[1]));
    slab(u0, u1, o.baseDepth, a, a + o.base, t.base || t.trim);
    if (b < this.zTop && seg.every((c) => a + c[1] >= b)) slab(u0, u1, o.baseDepth, b - o.cornice, b, t.cornice || t.trim);
    // a chair rail at wainscot height on walls tall enough to carry it
    if (o.rail && minH >= o.rail + 64) slab(u0, u1, 4, a + o.rail, a + o.rail + 8, t.railTex || t.trim);
    // ribs on tall, long walls (not within 32 of either end)
    const len = u1 - u0;
    if (minH >= o.ribMinWall && len >= o.ribEvery + 64) {
      const n = Math.floor((len - 64) / o.ribEvery);
      const start = u0 + (len - n * o.ribEvery) / 2;
      const top = b < this.zTop ? b - o.cornice : a + Math.min(minH, 320);
      for (let k = 0; k <= n; k++) {
        const u = start + k * o.ribEvery;
        slab(u - o.ribW / 2, u + o.ribW / 2, o.ribD, a + o.base, top, t.rib || t.pillar || t.trim);
      }
    }
  }

  // ---------------------------------------------------------------- shell

  // the merged solid boxes of the shell
  shell() {
    const [bx0, by0, bx1, by1] = this.bounds;
    const { zMin, zTop } = this;
    const groups = new Map(); // signature -> Set of cell keys
    const ci0 = Math.floor(bx0 / CELL), ci1 = Math.ceil(bx1 / CELL);
    const cj0 = Math.floor(by0 / CELL), cj1 = Math.ceil(by1 / CELL);
    for (let i = ci0; i < ci1; i++) {
      for (let j = cj0; j < cj1; j++) {
        const air = (this.cols.get(key(i, j)) || []).map(([a, b]) => [Math.max(a, zMin), Math.min(b, zTop)]).filter(([a, b]) => b > a);
        // solids = complement of air in [zMin, zTop]
        let z = zMin;
        const solids = [];
        for (const [a, b] of air) { if (a > z) solids.push([z, a]); z = Math.max(z, b); }
        if (z < zTop) solids.push([z, zTop]);
        const cx = i * CELL + CELL / 2, cy = j * CELL + CELL / 2;
        for (const [a, b] of solids) {
          // cut at zone heights so wall bands (baseboards, wainscots) get their own texture
          const cuts = [a, ...this.cutsAt(cx, cy).filter((z) => z > a && z < b), b];
          const thin = b - a <= 48 && b < zTop;
          for (let c = 0; c + 1 < cuts.length; c++) {
            const p0 = cuts[c], p1 = cuts[c + 1];
            const tMid = this.themeAt(cx, cy, (p0 + p1) / 2);
            const top = p1 === b && b < zTop ? this.themeAt(cx, cy, b + 1).floor : 'common/caulk';
            const bottom = p0 === a && a > zMin ? this.themeAt(cx, cy, a - 1).ceiling : 'common/caulk';
            const sides = thin ? this.themeAt(cx, cy, b + 1).edge || this.themeAt(cx, cy, b + 1).trim : tMid.wall;
            const sig = `${p0}|${p1}|${top}|${bottom}|${sides}`;
            if (!groups.has(sig)) groups.set(sig, new Set());
            groups.get(sig).add(key(i, j));
          }
        }
      }
    }
    const ops = [];
    for (const [sig, set] of groups) {
      const [a, b, top, bottom, sides] = sig.split('|');
      // greedy rectangles: grow along j, then along i
      const todo = new Set(set);
      const keys = [...set].sort((p, q) => p - q);
      for (const k0 of keys) {
        if (!todo.has(k0)) continue;
        const [i0, j0] = unkey(k0);
        let j1 = j0;
        while (todo.has(key(i0, j1 + 1))) j1++;
        let i1 = i0;
        for (;;) {
          let ok = true;
          for (let j = j0; j <= j1; j++) if (!todo.has(key(i1 + 1, j))) { ok = false; break; }
          if (!ok) break;
          i1++;
        }
        for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) todo.delete(key(i, j));
        ops.push({
          type: 'create_box', mins: [i0 * CELL, j0 * CELL, +a], maxs: [(i1 + 1) * CELL, (j1 + 1) * CELL, +b],
          textures: { top, bottom, sides },
          ...(this.stripTextures.has(sides) ? { textureTransforms: { sides: { fit: true } } } : {}),
        });
      }
    }
    // the sky lid and the hull below / around the grid
    const pad = 16;
    ops.push({ type: 'create_box', mins: [bx0 - pad, by0 - pad, zTop], maxs: [bx1 + pad, by1 + pad, zTop + pad], texture: this.sky });
    ops.push({ type: 'create_box', mins: [bx0 - pad, by0 - pad, zMin - pad], maxs: [bx1 + pad, by1 + pad, zMin], texture: 'common/caulk' });
    return ops;
  }

  // every operation, shell first
  operations() {
    // dressing (baseboards, ribs, rails, beams) gives way to any entity it would swallow
    const ents = this.extra.filter((o) => o.type === 'create_entity' && o.origin).map((o) => o.origin);
    const inside = (o) => ents.some(([x, y, z]) => x > o.mins[0] - 1 && x < o.maxs[0] + 1 && y > o.mins[1] - 1 && y < o.maxs[1] + 1 && z > o.mins[2] - 1 && z < o.maxs[2] + 1);
    const keep = this.extra.filter((o) => !(/^(dress|beam)\d/.test(o.id || '') && inside(o)));
    return [...this.shell(), ...keep];
  }
}
