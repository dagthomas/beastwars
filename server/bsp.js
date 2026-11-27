// Quake 3 IBSP v46 loader + converter to Beastwars' style.
//
// Keeps: brush collision (exact Q3 planes, incl. bevels), curved patch
// collision (tessellated into thin brushes), spawn points (incl. Rocket
// Arena "arena" keys), jump pads, teleporters, hurt triggers and items.
// Replaces the textured look with flat low-poly colours: every triangle is
// painted with its texture's average colour times the baked lightmap light.

import { parseVisLumps, buildVisibility } from './vis.js';
import { makeTextureResolver } from './shaders.js';
import { evalWave, clamp01 } from '../shared/q3wave.js';
import { CollisionWorld, MASK_PLAYERSOLID } from '../shared/collision.js';
import { PLAYER_MINS, PLAYER_MAXS } from '../shared/pmove.js';

const LUMPS = ['entities', 'shaders', 'planes', 'nodes', 'leafs', 'leafsurfaces', 'leafbrushes', 'models',
  'brushes', 'brushsides', 'drawverts', 'drawindexes', 'fogs', 'surfaces', 'lightmaps', 'lightgrid', 'visibility'];

const CONTENTS_SOLID = 1;
const CONTENTS_LAVA = 8, CONTENTS_SLIME = 16, CONTENTS_WATER = 32, CONTENTS_FOG = 64;
const CONTENTS_PLAYERCLIP = 0x10000;
const SURF_NODAMAGE = 0x1, SURF_SKY = 0x4, SURF_NODRAW = 0x80, SURF_NONSOLID = 0x4000;
const CONTENTS_NODAMAGE = 0x40000000; // see shared/pmove.js

// ------------------------------------------------------------ parsing

function parseEntities(text) {
  const ents = [];
  const re = /\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(text))) {
    const e = {};
    const kv = /"([^"]*)"\s+"([^"]*)"/g;
    let k;
    while ((k = kv.exec(m[1]))) e[k[1].toLowerCase()] = k[2];
    ents.push(e);
  }
  return ents;
}

// an item's own respawn keys (Touch_Item): wait overrides the time (-1:
// never comes back), random varies it by up to that many seconds
export function itemTiming(e) {
  const t = {};
  if (Number(e.wait)) t.wait = Number(e.wait);
  if (Number(e.random)) t.random = Number(e.random);
  return t;
}

export function parseBsp(buf) {
  if (buf.toString('latin1', 0, 4) !== 'IBSP') throw new Error('not an IBSP file');
  const version = buf.readInt32LE(4);
  if (version !== 46 && version !== 47) throw new Error(`unsupported BSP version ${version}`);
  const L = {};
  LUMPS.forEach((n, i) => { L[n] = { off: buf.readInt32LE(8 + i * 8), len: buf.readInt32LE(12 + i * 8) }; });
  const f32 = (o) => buf.readFloatLE(o);
  const i32 = (o) => buf.readInt32LE(o);

  const shaders = [];
  for (let o = L.shaders.off; o < L.shaders.off + L.shaders.len; o += 72) {
    const raw = buf.toString('latin1', o, o + 64);
    shaders.push({ name: raw.slice(0, raw.indexOf('\0') >= 0 ? raw.indexOf('\0') : 64), surfaceFlags: i32(o + 64), contentFlags: i32(o + 68) });
  }
  const planes = [];
  for (let o = L.planes.off; o < L.planes.off + L.planes.len; o += 16) planes.push([f32(o), f32(o + 4), f32(o + 8), f32(o + 12)]);
  const models = [];
  for (let o = L.models.off; o < L.models.off + L.models.len; o += 40) {
    models.push({
      mins: [f32(o), f32(o + 4), f32(o + 8)], maxs: [f32(o + 12), f32(o + 16), f32(o + 20)],
      firstSurface: i32(o + 24), numSurfaces: i32(o + 28), firstBrush: i32(o + 32), numBrushes: i32(o + 36),
    });
  }
  const brushes = [];
  for (let o = L.brushes.off; o < L.brushes.off + L.brushes.len; o += 12) brushes.push({ firstSide: i32(o), numSides: i32(o + 4), shader: i32(o + 8) });
  const sides = [];
  for (let o = L.brushsides.off; o < L.brushsides.off + L.brushsides.len; o += 8) sides.push({ plane: i32(o), shader: i32(o + 4) });

  const nv = L.drawverts.len / 44;
  const verts = { xyz: new Float32Array(nv * 3), st: new Float32Array(nv * 2), lm: new Float32Array(nv * 2), normal: new Float32Array(nv * 3), color: new Uint8Array(nv * 4) };
  for (let i = 0, o = L.drawverts.off; i < nv; i++, o += 44) {
    verts.xyz[i * 3] = f32(o); verts.xyz[i * 3 + 1] = f32(o + 4); verts.xyz[i * 3 + 2] = f32(o + 8);
    verts.st[i * 2] = f32(o + 12); verts.st[i * 2 + 1] = f32(o + 16);
    verts.lm[i * 2] = f32(o + 20); verts.lm[i * 2 + 1] = f32(o + 24);
    verts.normal[i * 3] = f32(o + 28); verts.normal[i * 3 + 1] = f32(o + 32); verts.normal[i * 3 + 2] = f32(o + 36);
    verts.color[i * 4] = buf[o + 40]; verts.color[i * 4 + 1] = buf[o + 41]; verts.color[i * 4 + 2] = buf[o + 42]; verts.color[i * 4 + 3] = buf[o + 43];
  }
  const indexes = new Int32Array(L.drawindexes.len / 4);
  for (let i = 0; i < indexes.length; i++) indexes[i] = i32(L.drawindexes.off + i * 4);

  const surfaces = [];
  for (let o = L.surfaces.off; o < L.surfaces.off + L.surfaces.len; o += 104) {
    surfaces.push({
      shader: i32(o), type: i32(o + 8), firstVert: i32(o + 12), numVerts: i32(o + 16),
      firstIndex: i32(o + 20), numIndexes: i32(o + 24), lightmap: i32(o + 28),
      patchWidth: i32(o + 96), patchHeight: i32(o + 100),
    });
  }
  const fogs = [];
  for (let o = L.fogs.off; o < L.fogs.off + L.fogs.len; o += 72) {
    const raw = buf.toString('latin1', o, o + 64);
    fogs.push({ shader: raw.slice(0, raw.indexOf('\0') >= 0 ? raw.indexOf('\0') : 64), brush: i32(o + 64), visibleSide: i32(o + 68) });
  }
  const lightmaps = buf.subarray(L.lightmaps.off, L.lightmaps.off + L.lightmaps.len);
  const lightgrid = buf.subarray(L.lightgrid.off, L.lightgrid.off + L.lightgrid.len);
  const entities = parseEntities(buf.toString('latin1', L.entities.off, L.entities.off + L.entities.len));
  return { shaders, planes, models, brushes, sides, verts, indexes, surfaces, lightmaps, lightgrid, entities, fogs, ...parseVisLumps(buf, L) };
}

// ------------------------------------------------------------ light grid

// Q3's light grid (lump 15): one cell every `gridsize` units (worldspawn,
// default 64 64 128) over the world model's bounds, snapped inwards to the
// grid like ioq3's R_LoadLightGrid. Each cell is 8 bytes: ambient RGB,
// directed RGB, then two direction bytes (ioq3 reads lng = data[6], the
// angle from +z, and lat = data[7], the angle around z). Shipped as the
// lump's own bytes, except that cells inside walls (no ambient light, which
// the renderer skips) are zeroed entirely so they compress away. (Tried a
// planar layout too: it gzips 5-20% worse than this.)
// Returns { info: {origin, size, dims}, data } or null.
function convertLightGrid(bsp) {
  const raw = bsp.lightgrid;
  const world = bsp.models[0];
  if (!raw || !raw.length || !world) return null;
  const size = [64, 64, 128];
  const gs = (bsp.entities[0]?.gridsize || '').trim().split(/\s+/).map(Number);
  if (gs.length === 3 && gs.every((v) => v > 0)) for (let k = 0; k < 3; k++) size[k] = gs[k];
  const origin = [0, 0, 0], dims = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    origin[k] = size[k] * Math.ceil(world.mins[k] / size[k]);
    const max = size[k] * Math.floor(world.maxs[k] / size[k]);
    dims[k] = Math.round((max - origin[k]) / size[k]) + 1;
  }
  const n = dims[0] * dims[1] * dims[2];
  if (!(n > 0) || raw.length !== n * 8) return null; // "light grid mismatch": ioq3 drops it too
  const data = new Uint8Array(raw);
  for (let o = 0; o < data.length; o += 8) if (!(data[o] + data[o + 1] + data[o + 2])) data.fill(0, o + 3, o + 8);
  return { info: { origin, size, dims }, data };
}

// ------------------------------------------------------------ patches

// Evaluate a biquadratic Bezier patch grid into a (level+1)^2 vertex grid
// per 3x3 control block. Returns {positions:[[x,y,z]], normals, lm, color, w, h}.
function tessellatePatch(bsp, surf, level) {
  const { verts } = bsp;
  const cw = surf.patchWidth, ch = surf.patchHeight;
  const ctrl = (x, y) => surf.firstVert + y * cw + x;
  const out = [];
  const bx = (cw - 1) / 2, by = (ch - 1) / 2;
  const n = level;
  const grid = [];
  const W = bx * n + 1, H = by * n + 1;
  const b = (t) => [(1 - t) * (1 - t), 2 * t * (1 - t), t * t];
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      const cx = Math.min(bx - 1, Math.floor(px / n)), cy = Math.min(by - 1, Math.floor(py / n));
      const u = (px - cx * n) / n, v = (py - cy * n) / n;
      const bu = b(u), bv = b(v);
      const pos = [0, 0, 0], nor = [0, 0, 0], lm = [0, 0], col = [0, 0, 0], st = [0, 0];
      for (let j = 0; j < 3; j++) {
        for (let i = 0; i < 3; i++) {
          const w = bu[i] * bv[j];
          const vi = ctrl(cx * 2 + i, cy * 2 + j);
          for (let k = 0; k < 3; k++) {
            pos[k] += verts.xyz[vi * 3 + k] * w;
            nor[k] += verts.normal[vi * 3 + k] * w;
            col[k] += verts.color[vi * 4 + k] * w;
          }
          lm[0] += verts.lm[vi * 2] * w; lm[1] += verts.lm[vi * 2 + 1] * w;
          st[0] += verts.st[vi * 2] * w; st[1] += verts.st[vi * 2 + 1] * w;
        }
      }
      grid.push({ pos, nor, lm, col, st });
    }
  }
  for (let y = 0; y < H - 1; y++) {
    for (let x = 0; x < W - 1; x++) {
      const a = grid[y * W + x], bq = grid[y * W + x + 1], c = grid[(y + 1) * W + x], d = grid[(y + 1) * W + x + 1];
      out.push([a, c, bq], [bq, c, d]);
    }
  }
  return out;
}

// ------------------------------------------------------------ collision

function brushBounds(planes) {
  const min = [-65536, -65536, -65536], max = [65536, 65536, 65536];
  for (const p of planes) {
    const [nx, ny, nz, d] = p;
    if (nx === 1 && !ny && !nz) max[0] = Math.min(max[0], d);
    else if (nx === -1 && !ny && !nz) min[0] = Math.max(min[0], -d);
    else if (ny === 1 && !nx && !nz) max[1] = Math.min(max[1], d);
    else if (ny === -1 && !nx && !nz) min[1] = Math.max(min[1], -d);
    else if (nz === 1 && !nx && !ny) max[2] = Math.min(max[2], d);
    else if (nz === -1 && !nx && !ny) min[2] = Math.max(min[2], -d);
  }
  return { min, max };
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]); return l ? [a[0] / l, a[1] / l, a[2] / l] : null; };

// A thin prism brush for one patch triangle (with axial bevels so box
// traces don't snag on its edges, like Q3's patch collide facets).
function triangleBrush(a, b, c, thickness = 4) {
  const n = norm(cross(sub(b, a), sub(c, a)));
  if (!n) return null;
  const planes = [[n[0], n[1], n[2], dot(n, a)], [-n[0], -n[1], -n[2], -dot(n, a) + thickness]];
  const back = (p) => [p[0] - n[0] * thickness, p[1] - n[1] * thickness, p[2] - n[2] * thickness];
  const pts = [a, b, c, back(a), back(b), back(c)];
  for (const [p, q, r] of [[a, b, c], [b, c, a], [c, a, b]]) {
    let en = norm(cross(sub(q, p), n));
    if (!en) return null;
    if (dot(en, sub(r, p)) > 0) en = en.map((v) => -v);
    planes.push([en[0], en[1], en[2], dot(en, p)]);
  }
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of pts) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
  planes.push([1, 0, 0, max[0]], [-1, 0, 0, -min[0]], [0, 1, 0, max[1]], [0, -1, 0, -min[1]], [0, 0, 1, max[2]], [0, 0, -1, -min[2]]);
  return { planes, min, max };
}

// Lamps, flames, lava, glowing pads and teleporter surfaces are drawn
// unlit and over-bright so the bloom pass makes them glow.
const GLOW_NAME = /(^|\/)(base_light|gothic_light)\/|light|lamp|glow|flame|fire|lava|tele_|bouncepad|_zap/;
// q3map_surfacelight also sits on walls, floors and banners that only carry
// a few lit details: those stay ordinary lit surfaces unless the name reads
// like a light fixture (or carries an intensity suffix such as _2k / _5000)
// (not jump pads: their surfacelight feeds a pulsing glow stage, but the pad
// itself is a lit floor; the jump pad effects mark it)
const LIGHT_FIXTURE = /light|lite|lamp|lt\d|lt_|_lt|ceil|flame|fire|torch|tele|electro|zap|beam|flare|spawn|\d+k(_|$)|_\d{3,5}$/;
// The stock teleporter and portal models are built from parts: only the
// energy column in the middle is the portal (the membrane, on portal_2); the
// base, rims, pad and widgets are solid stone, and the "transparency" glow
// sheet over the arch is dropped.
const PORTAL_MODEL = /^models\/mapobjects\/(teleporter|portal_2)\/(\w+)/i;
const PORTAL_PARTS = /^energy$/i;
const modelPart = (name) => PORTAL_MODEL.exec(name)?.[2] ?? null;
const STONE_TINT = [0.46, 0.44, 0.41];
// lamp models' housings (the lit part is its own shader: spotlamp_l)
const LAMP_BODY = /^models\/mapobjects\/(spotlamp\/spotlamp|gratelamp\/gratelamp)$/;
// jump / launch pads (their pulsing glow stage is drawn as a ring, see padAnimOf)
const PAD_NAME = /bounce|jump(pad|_?tile)|launch(pad)?|jumpie/;
// pak0's pads have no script here: Q3's own jump pad stages (textures/sfx/
// bounce*, bouncepad*, launchpad*): a soft pulse and a breathing ring
const PAK0_PAD = /^textures\/sfx\/(bounce|launchpad|jumppad)\w*$|^textures\/sfx\/\w+_bounce$/;
const PAK0_PAD_STAGE = {
  wave: { func: 'sin', base: 0.5, amp: 0.5, phase: 0, freq: 1.5 }, frames: null, additive: true, whole: false,
  image: 'textures/sfx/jumppadsmall.tga', scroll: null, rotate: 0, stretch: { func: 'sin', base: 1.2, amp: 0.8, phase: 0, freq: 1.5 }, turb: null,
};
// the pads' ring colour when neither a coloured light nor an image gives one
const PAD_COLOR = [1, 0.55, 0.16];

// Procedural light fixtures for lamps whose image isn't in any pk3 (Q3's
// base_light, gothic_light, ... live in the retail pak0): the client draws a
// metal housing with a glowing lens (client/render/fx-world.js). The family
// comes from the shader name, and the fixture's shape (w x h world units).
export const FIX = { none: 0, panel: 1, tube: 2, round: 3, generic: 4, cage: 5 };
export function fixtureKind(name, w = 1, h = 1) {
  const full = name.toLowerCase(), n = full.slice(full.lastIndexOf('/') + 1);
  const long = Math.max(w, h) / Math.max(1e-3, Math.min(w, h)) > 2.5;
  // wrought-iron lights: a grille over the glass
  if (/ironcross|cross|cage|grill|lantern|gothic_light|flicker/.test(full)) return FIX.cage;
  if (/strip|lt2|tube|fluor|baslt|trim|_lt|lt_|bar|stepside|line/.test(n) || long) return FIX.tube;
  if (/proto|round|spot|circ|dome|bulb|globe|ball|skull|penta|clight|lamp/.test(n)) return FIX.round;
  // (triangle lights are triangular faces: a panel's grid fills them)
  if (/ceil|panel|square|flat|plate|triangle/.test(n)) return FIX.panel;
  return FIX.generic;
}

// ------------------------------------------------------------ conversion

export const Q3_ITEMS = {
  weapon_gauntlet: 'weapon_gt', weapon_machinegun: 'weapon_mg', weapon_shotgun: 'weapon_sg', weapon_grenadelauncher: 'weapon_gl',
  weapon_rocketlauncher: 'weapon_rl', weapon_lightning: 'weapon_lg', weapon_railgun: 'weapon_rg', weapon_plasmagun: 'weapon_pg', weapon_bfg: 'weapon_bfg',
  ammo_bullets: 'ammo_mg', ammo_shells: 'ammo_sg', ammo_grenades: 'ammo_gl', ammo_rockets: 'ammo_rl', ammo_lightning: 'ammo_lg',
  ammo_slugs: 'ammo_rg', ammo_cells: 'ammo_pg', ammo_bfg: 'ammo_bfg',
  item_health_small: 'health_small', item_health: 'health', item_health_large: 'health_large', item_health_mega: 'health_mega',
  item_armor_shard: 'armor_shard', item_armor_jacket: 'armor_green', item_armor_combat: 'armor_yellow', item_armor_body: 'armor_red',
  item_quad: 'powerup_quad', item_enviro: 'powerup_battlesuit', item_haste: 'powerup_haste',
  item_invis: 'powerup_invis', item_regen: 'powerup_regen', item_flight: 'powerup_flight',
};

const parseVec = (s) => (s || '0 0 0').trim().split(/\s+/).map(Number);

// Procedural surface materials (see client/render/materials.js)
const MAT = {
  generic: 0, lava: 1, slime: 2, water: 3, grate: 4, metal: 5, wood: 6, brick: 7, tile: 8, stone: 9, sand: 10, snow: 11, ice: 12, crate: 13,
  rock: 14, smooth: 15, blocks: 16, trim: 17, support: 18, brushed: 19, skin: 20, plate: 21, team: 22,
};
// flag bit on a vertex's material id: the triangle belongs to a curved patch
const MAT_CURVED = 128;
// Picks a pattern from the Q3 shader name, by texture family. Order matters:
// the first match wins. (Glowing sfx / light shaders never get here: they
// are drawn emissive.) Curved patches keep their texture's family: convertBsp
// flags them MAT_CURVED (smooth-shaded, the pattern follows the curve).
function classifyMaterial(name, contents) {
  const n = name.toLowerCase();
  if ((contents & CONTENTS_LAVA) || /lava|magma/.test(n)) return MAT.lava;
  if ((contents & CONTENTS_SLIME) || /slime|toxic|sludge|acid(?![^/]*\/)/.test(n)) return MAT.slime;
  if ((contents & CONTENTS_WATER) || /water|liquid|calm/.test(n)) return MAT.water;
  // (arches take their texture's family like anything else: gothic_door/
  // archpart*, dm5_archifin and xcurve_q3dm6 are gothic blocks, skullarch_b
  // and xian_tourneyarch_inside2 carved stone, see below)
  if (/grate|grill|mesh|vent|\bst_grid/.test(n)) return MAT.grate;
  if (/brick/.test(n)) return MAT.brick;
  // (a beam with a prefix, e8beam01, is a steel girder: a support below)
  if (/wood|plank|crate|(?<![a-z0-9])beam/.test(n)) return MAT.wood;
  // Q3's skin / flesh walls: skin/skin5, pulpywalla, proto/meaty_skull
  if (/skin|flesh|pulpy|meat|gut|vein/.test(n)) return MAT.skin;
  // natural rock and ground: eq2_rock_02, pjrock21, cray_rock_01, organics/dirt2,
  // organics/grass3, grassdirt, grasstone1, bdirt2 ("dirty" is a finish, as in
  // dirty_pewter, not earth)
  if (/rock|cliff|dirt(?!y)|mud|grass|moss|organic/.test(n)) return MAT.rock;
  // diamond-plate metal floors (before `floor` makes them tiles): st_floor1,
  // sg_metfloor, eq2_floor_05, clang_floor2, flr_tmtl_drk, metalbridge06
  if (/metfloor|metalbridge|diamond|st_floor|clang|flr_tmtl|eq2_floor/.test(n)) return MAT.plate;
  // poured concrete, cement, plaster: seamless rock (concrete trims excepted)
  if (/conc|cem(ent|\d)|stucco|plaster/.test(n) && !/trim/.test(n)) return MAT.rock;
  // CTF / team panels: team-coloured textures in CTF packs or named as team
  // markers (cpmctf3/pipe_red, test_blue, bounce_red, weapfloor_blue, ra3_redflag,
  // promode_logo_red_large); a blue variant of another texture keeps its family
  const base = n.slice(n.lastIndexOf('/') + 1);
  if (n.includes('/ctf/') || (/(^|[_-])(red|blue)(flag)?($|[_\d])/.test(base) && /ctf|flag|test|bounce|weapfloor|logo|banner|bnr|team/.test(n))) return MAT.team;
  // step edges and stair tops read as trims
  if (/stepborder|stairtop|step|stair/.test(n)) return MAT.trim;
  // big floor blocks (gothic_floor/largerblock3b, largeblockfloor3, blocks17floor2)
  if (/largerblock|largeblock|blocks?\d*\w*floor/.test(n)) return MAT.blocks;
  if (/tile|marble|floor(?!.*met)/.test(n)) return MAT.tile;
  // rusted, pitted, brushed metal: pitted_rust3, rust2_1, steelrst, zinc_rusty1,
  // iron01_e, base_trim/pewter, and gothic_trim/metalsupsolid (plain sheet
  // metal, not a riveted support)
  if (/rust|rst|pitted|corrod|zinc|steel|chrome|pewter|iron|\btin\b|brushed|metalsupsolid/.test(n)) return MAT.brushed;
  // supports, pillars, girders, columns: vertical ribs (metalsupport4, x_support,
  // xiantourneycolumn_b6, zinc_pillar is brushed above)
  if (/support|pillar|girder|column|strut|beam/.test(n)) return MAT.support;
  // trims, borders, baseboards: horizontal bands (gothic_trim/*, killtrim,
  // st_trim128_*, eq2_trimv_02, baseboard09_c3, border11, techborder)
  if (/trim|border|baseboard|lintel|molding|ledge/.test(n)) return MAT.trim;
  // tech panels: base_wall, metaltech, pipes, the storm3dm5 panel set
  // (st_grpan5, st_hpan128, st_grbase, st_hex1, st_mat48, st_wallg_2), "mtl"
  // (e8_mtlwall1, eq2_bmtl) and the evil8 / majestic base panels
  if (/metal|tech|pipe|plate|panel|met|mtl|wire|cable|lamp|base_wall|base_floor|\bst_(gr|hpan|hex|mat48|wallg)|e8_?base|majestic\/base_/.test(n)) return MAT.metal;
  // carved gothic detail: plain seamless stone (gkc15_big, blocks15_relief2,
  // window_evil6a, xiantourneywall_r1, jesuswall, wallhead02)
  if (/window|relief|geomtr|gkc|xian_?tourney|jumptower|skull|statue|jesus|wallhead|angel/.test(n)) return MAT.rock;
  // flagstones keep the irregular cell pattern
  if (/flagstone|cobble/.test(n)) return MAT.stone;
  // everything else of stone: big bevelled gothic blocks (gothic_block/blocks18c_3,
  // blocks9, killblock*, sgblocks10, egyptsoc stone03c, gothic_wall/*)
  if (/block|blk|stone|wall|slate|gothic_/.test(n)) return MAT.blocks;
  if (/sand/.test(n)) return MAT.sand;
  if (/snow/.test(n)) return MAT.snow;
  if (/ice/.test(n)) return MAT.ice;
  return MAT.generic;
}

// warm lamp palette for plain white/grey light textures
const WARM = [[1, 0.8, 0.5], [1, 0.68, 0.36], [1, 0.88, 0.62], [1, 0.74, 0.44], [1, 0.6, 0.3]];
function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }

// Build the full converted map from a parsed BSP and its pk3s.
// The point entity a teleporter / jump pad aims at, by targetname. Mappers
// often give the destination's name to other entities too (Wicked's second
// teleporter shares "t2" with the target_speaker humming inside it, listed
// after the misc_teleporter_dest), so entities meant as destinations win over
// whichever happens to come last; speakers, triggers and brush models never
// count.
const DEST_RANK = ['misc_teleporter_dest', 'target_position', 'info_notnull', 'info_null'];
export function targetPicker(entities) {
  const byName = new Map(); // targetname -> every entity carrying it
  for (const e of entities) {
    if (!e.targetname) continue;
    if (!byName.has(e.targetname)) byName.set(e.targetname, []);
    byName.get(e.targetname).push(e);
  }
  const rank = (e) => { const r = DEST_RANK.indexOf(e.classname); return r < 0 ? DEST_RANK.length : r; };
  return (name) => {
    const list = (name && byName.get(name)) || [];
    return list.filter((e) => e.origin && !/^(target_speaker|trigger_|func_)/.test(e.classname || ''))
      .sort((a, b) => rank(a) - rank(b))[0] || null;
  };
}

// A teleporter exit set too low (a target_position a few units off the
// floor, a misc_teleporter_dest flush with it) puts the player's box in the
// floor. Q3's PM_CorrectAllSolid wriggles out of a unit or so; lift the exit
// until the box is clear instead (at most 64 units, else leave it).
export function liftClear(world, p, maxLift = 64) {
  for (let lift = 0; lift <= maxLift; lift++) {
    const q = [p[0], p[1], p[2] + lift];
    if (!world.trace(q, q, PLAYER_MINS, PLAYER_MAXS, null, -1, MASK_PLAYERSOLID).startsolid) return q;
  }
  return p;
}

// r_fullbright: the light a lightmap of plain white stands for, in the units
// of pushTri's lit colours (tint 0..1 times lightmap byte x 2.3). With Q3's
// one overbright bit a lightmap byte of 128 is the texture's own colour,
// which is what r_fullbright's white lightmap gives.
const FULLBRIGHT_LIGHT = 128 * 2.3;

// ------------------------------------------------------------ render mesh

// The render mesh being built: its output arrays, and what the surface being
// converted sets for the triangles it pushes (mat, decal, anim, surf, mover).
function meshBuilder(bsp, resolveColor, entities) {
  return {
    bsp, verts: bsp.verts, resolveColor,
    lightEnts: lightEntities(entities),
    positions: [], colors: [], mats: [],
    fullColors: [], // per vertex: the r_fullbright colour (u8 RGB, see pushTri)
    triSurf: [], // BSP surface of each triangle, for visibility (see vis.js)
    vertAnims: [], // per world vertex: its anim's index + 1 (0 = still)
    glowPositions: [], glowColors: [], glowAnims: [],
    // per glow vertex, for lamps drawn as procedural fixtures (fixtureOf):
    // position in the fixture (tile units) and the tile's size (world units),
    // f32 x4; the housing's lit colour and the fixture kind (FIX), u8 x4
    glowFixUVs: [], glowFix: [], fixtures: 0,
    additivePositions: [], additiveColors: [], // light beams and other add-blended effects
    // per additive vertex: across (0..1), along the beam (0 at the lamp),
    // kind (0 plain, 1 flat beam, 2 round beam, 3 glow sheet), streak scale (world units)
    additiveFx: [], beamFx: 0,
    flamePositions: [], flameUVs: [], // torch fire, drawn animated by the client
    moverPositions: [], moverColors: [], moverMats: [], moverFull: [],
    glowSprites: [],
    // ---- animated shaders (meta.anims). Glow and world vertices carry their
    // anim's index + 1 (0 = still); client/render/fx-world.js evaluates them.
    anims: [], animIndex: new Map(),
    seed: 1, // the colour jitter's (see jitter)
    // the surface being converted
    surf: -1, mat: 0, decal: false, anim: 0, mover: null,
  };
}

const FLAME_NAME = /(^|\/)(flame|fire)[^/]*$|gratetorch2|bigflame/i;

// the map's own light entities: lamps near one take its _color
function lightEntities(entities) {
  return entities.filter((e) => e.classname === 'light' && e._color).map((e) => {
    const o = parseVec(e.origin); const c = parseVec(e._color);
    const m = Math.max(c[0], c[1], c[2], 0.01);
    return { o, c: c.map((v) => v / m) };
  });
}
function lightColorNear(mb, p) {
  let best = null, bd = 256;
  for (const l of mb.lightEnts) {
    const d = Math.hypot(l.o[0] - p[0], l.o[1] - p[1], l.o[2] - p[2]);
    if (d < bd) { bd = d; best = l; }
  }
  return best ? best.c : null;
}

// ---- vertices
const vpos = (verts, i) => [verts.xyz[i * 3], verts.xyz[i * 3 + 1], verts.xyz[i * 3 + 2]];
// a vertex with what clipping and colouring need (the shape tessellatePatch gives)
const vattr = (verts, i) => ({
  pos: vpos(verts, i), st: [verts.st[i * 2], verts.st[i * 2 + 1]], lm: [verts.lm[i * 2], verts.lm[i * 2 + 1]],
  col: [verts.color[i * 4], verts.color[i * 4 + 1], verts.color[i * 4 + 2]],
});
const LM_SIZE = 128;
function lightAt(bsp, lmIndex, u, v, fallback) {
  if (lmIndex < 0 || !bsp.lightmaps.length) return fallback;
  const x = Math.max(0, Math.min(LM_SIZE - 1, Math.floor(u * LM_SIZE)));
  const y = Math.max(0, Math.min(LM_SIZE - 1, Math.floor(v * LM_SIZE)));
  const o = lmIndex * LM_SIZE * LM_SIZE * 3 + (y * LM_SIZE + x) * 3;
  return [bsp.lightmaps[o], bsp.lightmaps[o + 1], bsp.lightmaps[o + 2]];
}
const vlight = (bsp, i, lmIndex) => {
  const { verts } = bsp;
  return lightAt(bsp, lmIndex, verts.lm[i * 2], verts.lm[i * 2 + 1], [verts.color[i * 4], verts.color[i * 4 + 1], verts.color[i * 4 + 2]]);
};
const lerpV = (p, q, t) => {
  const l = (a, b) => a.map((v, k) => v + (b[k] - v) * t);
  return { pos: l(p.pos, q.pos), st: l(p.st, q.st), lm: l(p.lm, q.lm), col: l(p.col, q.col) };
};
// keep the part of a polygon where sign * (u - c) >= 0 (u: texture axis ax)
function clipU(poly, ax, c, sign) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const dp = sign * (p.st[ax] - c), dq = sign * (q.st[ax] - c);
    if (dp >= 0) out.push(p);
    if ((dp >= 0) !== (dq >= 0)) out.push(lerpV(p, q, dp / (dp - dq)));
  }
  return out;
}
// the min / max corners of a list of points
function pointBounds(pts) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of pts) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); }
  return { min, max };
}
const isFlat = (s) => s.type === 1 || s.type === 3;

// ---- animated shaders
const r3 = (v) => Math.round(v * 1000) / 1000;
const waveRec = (w) => (w ? { func: w.func, base: r3(w.base), amp: r3(w.amp), phase: r3(w.phase), freq: r3(w.freq) } : null);
// does it swing enough to cast moving light? (sampled over four periods)
function swings(info) {
  if (info.frames) return Math.max(...info.frames.lum) - Math.min(...info.frames.lum) > 0.25;
  let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < 96; k++) {
    const v = clamp01(evalWave(info.wave, (k / 96) * 4 / Math.max(0.05, Math.abs(info.wave.freq))));
    lo = Math.min(lo, v); hi = Math.max(hi, v);
  }
  return hi - lo > 0.25;
}
function addAnim(mb, key, make) {
  if (mb.animIndex.has(key)) return mb.animIndex.get(key);
  const a = mb.anims.length < 255 ? make() : null;
  if (a) mb.anims.push(a);
  mb.animIndex.set(key, a ? mb.anims.length : 0);
  return a ? mb.anims.length : 0;
}
// a lamp's own wave: its glow, halo, shaft and moving light follow it
function glowAnimOf(mb, n) {
  return addAnim(mb, `g:${n}`, () => {
    const info = mb.resolveColor.anim(n);
    if (!info || !(info.wave || info.frames)) return null;
    const a = { kind: 'glow', shader: n, wave: waveRec(info.wave), lo: info.whole ? 0 : 0.35, pulse: swings(info) ? 1 : 0 };
    if (info.frames) a.frames = info.frames;
    return a;
  });
}
// a flat surface's texture axes: world units per 1.0 of s and of t (from
// its first non-degenerate triangle), the plane normal they span, and the
// world point of the texture centre (0.5, 0.5) in the repeat nearest its middle
function texAxes(bsp, s) {
  const { verts } = bsp;
  for (let k = 0; k + 2 < s.numIndexes; k += 3) {
    const [i0, i1, i2] = [0, 1, 2].map((j) => s.firstVert + bsp.indexes[s.firstIndex + k + j]);
    const p0 = vpos(verts, i0), e1 = sub(vpos(verts, i1), p0), e2 = sub(vpos(verts, i2), p0);
    const s0 = verts.st[i0 * 2], t0 = verts.st[i0 * 2 + 1];
    const s1 = verts.st[i1 * 2] - s0, t1 = verts.st[i1 * 2 + 1] - t0, s2 = verts.st[i2 * 2] - s0, t2 = verts.st[i2 * 2 + 1] - t0;
    const det = s1 * t2 - s2 * t1;
    if (Math.abs(det) < 1e-8) continue;
    const ds = [0, 1, 2].map((c) => (e1[c] * t2 - e2[c] * t1) / det);
    const dt = [0, 1, 2].map((c) => (e2[c] * s1 - e1[c] * s2) / det);
    const axis = norm(cross(ds, dt));
    if (!axis) continue;
    let ms = 0, mt = 0;
    for (let v = s.firstVert; v < s.firstVert + s.numVerts; v++) { ms += verts.st[v * 2]; mt += verts.st[v * 2 + 1]; }
    const cs = Math.floor(ms / s.numVerts) + 0.5 - s0, ct = Math.floor(mt / s.numVerts) + 0.5 - t0;
    return { ds, dt, axis, center: [0, 1, 2].map((c) => p0[c] + ds[c] * cs + dt[c] * ct) };
  }
  return null;
}
// an ordinary surface's animated stage: a pulsing overlay in the stage's
// colour (jump pads, energy strips, banners), and its texture motion laid
// onto the procedural pattern, in world units along the surface's own
// texture axes (flat surfaces only; liquids have their own flow)
function stageAnimOf(mb, sh, s) {
  const n = sh.name.toLowerCase();
  const info = mb.resolveColor.anim(n);
  if (!info) return 0;
  const pulse = !!(info.wave || info.frames);
  const axes = (info.scroll || info.rotate || info.stretch || info.turb) && isFlat(s) &&
    !(mb.mat >= MAT.lava && mb.mat <= MAT.water) ? texAxes(mb.bsp, s) : null;
  if (!pulse && !axes) return 0;
  const centred = !!axes && !!(info.rotate || info.stretch);
  const sv = axes && info.scroll ? [0, 1, 2].map((k) => Math.round(info.scroll[0] * axes.ds[k] + info.scroll[1] * axes.dt[k])) : null;
  const key = `s:${n}` + (centred ? `:${axes.center.map(Math.round)}:${axes.axis.map((v) => Math.round(v * 100))}` : '') + (sv ? `:${sv}` : '') + (axes && info.turb ? ':t' : '');
  return addAnim(mb, key, () => stageAnim(mb, n, info, { pulse, axes, centred, sv }));
}
function stageAnim(mb, n, info, { pulse, axes, centred, sv }) {
  const a = { kind: 'stage', shader: n, wave: waveRec(info.wave), pulse: pulse && swings(info) ? 1 : 0 };
  if (info.frames) a.frames = info.frames;
  if (pulse) {
    // Q3 adds the stage's image times the wave: its average colour,
    // normalised, stronger for brighter images
    const c = mb.resolveColor.stageColor(n, info);
    const m = Math.max(c[0], c[1], c[2], 0.05);
    const k = Math.min(0.9, Math.max(0.35, m * 2.5));
    a.color = c.map((v) => r3((v / m) * k));
  }
  if (axes) {
    if (sv && sv.some(Boolean)) a.scroll = sv;
    if (centred) { a.center = axes.center.map(Math.round); a.axis = axes.axis.map(r3); }
    if (centred && info.rotate) a.rotate = r3(info.rotate);
    if (centred && info.stretch) a.stretch = waveRec(info.stretch);
    if (info.turb) a.turb = { amp: r3(info.turb.amp), phase: r3(info.turb.phase), freq: r3(info.turb.freq), vec: [0, 1, 2].map((k) => r3(axes.ds[k] + axes.dt[k])) };
  }
  return a.color || a.scroll || a.rotate || a.stretch || a.turb ? a : null;
}
// Jump pads. Their pulsing stages (Q3's bouncepad01b_layer1 glow and the
// stretching jumppadsmall ring, or a map's own copy) mostly use pak0
// images we don't have; drawn as a plain overlay they flashed the whole
// pad white with the ring stage's square wave. Instead the client draws a
// ring pattern around the pad texture's centre (anim.pad: its radius),
// breathing with the stage's tcMod stretch and pulsing softly (a square
// wave becomes a sine) in the colour of a nearby coloured light, else of
// the stage's image, else amber.
const isPad = (n) => PAD_NAME.test(n);
function padStage(resolveColor, n) {
  if (!isPad(n)) return null;
  const info = resolveColor.anim(n);
  if (info) return (info.wave || info.frames) && !resolveColor.imageColor(info.image) ? info : null;
  return PAK0_PAD.test(n) && !resolveColor.scripted(n) ? PAK0_PAD_STAGE : null;
}
function padAnimOf(mb, sh, s) {
  const n = sh.name.toLowerCase();
  const info = padStage(mb.resolveColor, n);
  const axes = info && isFlat(s) ? texAxes(mb.bsp, s) : null;
  if (!axes) return 0;
  const len = (v) => Math.hypot(v[0], v[1], v[2]);
  const radius = 0.5 * Math.min(len(axes.ds), len(axes.dt));
  if (!(radius > 4)) return 0;
  const key = `p:${n}:${axes.center.map(Math.round)}:${axes.axis.map((v) => Math.round(v * 100))}`;
  return addAnim(mb, key, () => padAnim(mb, n, info, axes, radius));
}
function padAnim(mb, n, info, axes, radius) {
  const { resolveColor } = mb;
  const soft = info.wave ? { ...info.wave, func: info.wave.func === 'square' ? 'sin' : info.wave.func } : null;
  let c = lightColorNear(mb, axes.center);
  const sat = (v) => (v ? 1 - Math.min(...v) / Math.max(...v, 1e-3) : 0);
  if (sat(c) < 0.25) c = resolveColor.imageColor(info.image) || resolveColor.imageColor(resolveColor.lightImage(n));
  if (sat(c) < 0.25) c = PAD_COLOR;
  const m = Math.max(c[0], c[1], c[2], 0.05);
  const a = {
    kind: 'stage', shader: n, wave: waveRec(soft), pulse: 0, color: c.map((v) => r3((v / m) * 0.9)),
    center: axes.center.map(Math.round), axis: axes.axis.map(r3), pad: r3(radius),
  };
  if (info.frames) a.frames = info.frames;
  if (info.stretch) a.stretch = waveRec(info.stretch);
  return a;
}

// ---- lamps
// is the shader a lamp (drawn as glow)? liquids, lamp housings and jump pads aren't
function isLamp(resolveColor, sh, n) {
  if (sh.surfaceFlags & (SURF_SKY | SURF_NODRAW)) return false;
  // liquids get animated materials instead of plain glow
  if ((sh.contentFlags & (CONTENTS_LAVA | CONTENTS_SLIME | CONTENTS_WATER)) || /lava|slime|water|acid(?![^/]*\/)/.test(n)) return false;
  // lamp housings are metal; jump pads are lit floors with a pulsing ring (padAnimOf)
  if (LAMP_BODY.test(n) || isPad(n)) return false;
  return GLOW_NAME.test(n) || (resolveColor.isLight(n) && LIGHT_FIXTURE.test(n.split('/').pop()));
}
function glowOf(mb, sh) {
  const n = sh.name.toLowerCase();
  if (!isLamp(mb.resolveColor, sh, n)) return null;
  // it animates only as its shader says (rgbGen / alphaGen wave, animMap)
  const anim = glowAnimOf(mb, n);
  // a surface that casts light is drawn in the colour of that light
  const emits = mb.resolveColor.lightColor(n);
  if (emits) {
    const m = Math.max(emits[0], emits[1], emits[2], 0.05);
    return { color: emits.map((v) => v / m), anim, lava: false, name: n, emits: true };
  }
  return { color: lampColor(mb.resolveColor(n), n), anim, lava: false, name: n };
}
// full-bright version of the texture's colour
function lampColor(c, n) {
  const m = Math.max(c[0], c[1], c[2], 0.05);
  const col = c.map((v) => v / m);
  const sat = 1 - Math.min(...col);
  // plain white/grey lamp: pick a warm tone, varied per light texture
  if (sat < 0.25) return WARM[hashStr(n) % WARM.length];
  // coloured lamp: keep the hue, nudge it warmer
  return [Math.min(1, col[0] * 1.05 + 0.05), col[1], col[2] * 0.9];
}
function pushGlowTri(mb, pa, pb, pc, g, fix = null) {
  mb.glowPositions.push(...pa, ...pb, ...pc);
  const c = g.color.map((v) => Math.round(v * 255));
  mb.glowColors.push(...c, ...c, ...c);
  mb.glowAnims.push(g.anim || 0, g.anim || 0, g.anim || 0);
  for (let k = 0; k < 3; k++) {
    const f = fix?.[k];
    if (f) { mb.glowFixUVs.push(r3(f.uv[0]), r3(f.uv[1]), r3(f.size[0]), r3(f.size[1])); mb.glowFix.push(...f.col, f.kind); mb.fixtures++; }
    else { mb.glowFixUVs.push(0, 0, 0, 0); mb.glowFix.push(0, 0, 0, 0); }
  }
}
// A surface's texture repeats: world units per 1.0 of s and of t, area-weighted
// over the triangles (ls, lt), and the s / t range it covers; null when degenerate
function texRepeats(tris) {
  let ls = 0, lt = 0, wsum = 0;
  let s0 = Infinity, s1 = -Infinity, t0 = Infinity, t1 = -Infinity;
  for (const [a, b, c] of tris) {
    for (const v of [a, b, c]) { s0 = Math.min(s0, v.st[0]); s1 = Math.max(s1, v.st[0]); t0 = Math.min(t0, v.st[1]); t1 = Math.max(t1, v.st[1]); }
    const e1 = sub(b.pos, a.pos), e2 = sub(c.pos, a.pos);
    const su = b.st[0] - a.st[0], tu = b.st[1] - a.st[1], sv = c.st[0] - a.st[0], tv = c.st[1] - a.st[1];
    const det = su * tv - sv * tu;
    if (Math.abs(det) < 1e-8) continue;
    const ds = [0, 1, 2].map((k) => (e1[k] * tv - e2[k] * tu) / det);
    const dt = [0, 1, 2].map((k) => (e2[k] * su - e1[k] * sv) / det);
    const area = Math.hypot(...cross(e1, e2));
    ls += Math.hypot(...ds) * area; lt += Math.hypot(...dt) * area; wsum += area;
  }
  if (!(wsum > 0)) return null;
  ls /= wsum; lt /= wsum;
  return { ls, lt, s0, s1, t0, t1 };
}
// whole fixtures over a texture range lo..hi (len world units per 1.0)
function fitFixtures(lo, hi, len) {
  const r = hi - lo;
  if (!(r > 1e-4)) return null;
  const reps = r < 1.25 ? 1 : Math.round(r);
  return { lo, k: reps / r, size: (len * r) / reps };
}
// A lamp whose image is missing (pak0's base_light etc.) becomes a
// procedural fixture: returns (vertex, triangle up-component) -> its
// fixture attributes, or null (the lamp stays plain glow). The texture's
// repeats across the surface are kept, rounded to whole fixtures (0..2.1
// becomes 2), and a surface showing less than one repeat gets one fixture
// stretched over it, so the frame always runs round its edges.
// tris: vertices (pos, st, lm, col) in draw order.
const HOUSING = [0.36, 0.36, 0.38];
function fixtureOf(mb, sh, tris, lmIndex) {
  const n = sh.name.toLowerCase();
  if (mb.resolveColor.hasImage(n)) return null;
  const rep = texRepeats(tris);
  if (!rep) return null;
  const fs = fitFixtures(rep.s0, rep.s1, rep.ls), ft = fitFixtures(rep.t0, rep.t1, rep.lt);
  if (!fs || !ft || fs.size < 2 || ft.size < 2) return null;
  const kind = fixtureKind(n, fs.size, ft.size);
  return (v, up) => {
    // the housing, lit like any surface (see pushTri)
    // (a lamp lights its own lightmap: cap it, so the housing reads as metal, not light)
    const L = lightAt(mb.bsp, lmIndex, v.lm[0], v.lm[1], v.col).map((c) => Math.min(c, 96));
    const lum = (L[0] + L[1] + L[2]) / 3;
    const shade = up > 0.6 ? 1.1 : up < -0.6 ? 0.92 : 0.78;
    const col = [0, 1, 2].map((k) => Math.max(0, Math.min(255, Math.round(HOUSING[k] * Math.max(0, lum + (L[k] - lum) * 1.7) * 2.3 * shade + 16 * shade))));
    return { uv: [(v.st[0] - fs.lo) * fs.k, (v.st[1] - ft.lo) * ft.k], size: [fs.size, ft.size], col, kind };
  };
}
// a lamp's triangles (vertices in draw order), as a fixture when its image is missing
function pushGlowSurface(mb, tris, g, sh, lmIndex, pts) {
  const fix = fixtureOf(mb, sh, tris, lmIndex);
  for (const [a, b, c] of tris) {
    const nn = norm(cross(sub(b.pos, a.pos), sub(c.pos, a.pos)));
    const up = nn ? nn[2] : 0;
    pushGlowTri(mb, a.pos, b.pos, c.pos, g, fix && [fix(a, up), fix(b, up), fix(c, up)]);
    pts.push(a.pos, c.pos, b.pos);
  }
}
// one soft halo per lamp surface (merged when close together)
function addSprite(mb, pts, g) {
  const { min, max } = pointBounds(pts);
  // which way the lamp faces (area-weighted triangle normal), for light cones
  const nrm = [0, 0, 0];
  for (let i = 0; i + 2 < pts.length; i += 3) {
    const cr = cross(sub(pts[i + 1], pts[i]), sub(pts[i + 2], pts[i]));
    nrm[0] += cr[0]; nrm[1] += cr[1]; nrm[2] += cr[2];
  }
  const nl = Math.hypot(...nrm) || 1;
  const size = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  if (g.lava || size > 320 || size < 2) return;
  const c = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const r = Math.min(90, Math.max(14, size * 0.9));
  const hex = (Math.round(g.color[0] * 255) << 16) | (Math.round(g.color[1] * 255) << 8) | Math.round(g.color[2] * 255);
  const near = mb.glowSprites.find((s) => !s[5] && s[4] === hex && s[9] === (g.anim || 0) && Math.hypot(s[0] - c[0], s[1] - c[1], s[2] - c[2]) < Math.max(s[3], r) * 0.6);
  if (near) { near[3] = Math.min(110, Math.max(near[3], r) * 1.1); return; }
  mb.glowSprites.push([Math.round(c[0]), Math.round(c[1]), Math.round(c[2]), Math.round(r), hex, 0,
    +(nrm[0] / nl).toFixed(2), +(nrm[1] / nl).toFixed(2), +(nrm[2] / nl).toFixed(2), g.anim || 0]);
}
// a flare quad (autosprite): a camera-facing glow sprite (flag 1 at [5]:
// brighter, not capped in size, casts no shaft)
function addFlare(mb, pts, sh) {
  const { min, max } = pointBounds(pts);
  const c = [0, 1, 2].map((k) => (min[k] + max[k]) / 2);
  const size = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  if (!(size >= 2)) return;
  const sample = mb.resolveColor.additiveSampler(sh);
  let col = sample ? sample(0.5, 0.5) : null;
  if (!col || Math.max(...col) < 0.05) col = lightColorNear(mb, c) || [1, 0.85, 0.6];
  const m = Math.max(...col, 1e-3);
  const hex = (Math.round((col[0] / m) * 255) << 16) | (Math.round((col[1] / m) * 255) << 8) | Math.round((col[2] / m) * 255);
  mb.glowSprites.push([Math.round(c[0]), Math.round(c[1]), Math.round(c[2]), Math.round(Math.min(96, Math.max(8, size * 0.6))), hex, 1, 0, 0, 0, 0]);
}

// ---- lit triangles
// the colour jitter: a fixed-seed generator, so conversions are repeatable
function jitter(mb) {
  mb.seed = (mb.seed * 16807) % 2147483647;
  return mb.seed / 2147483647;
}
// a triangle's light from its samples: lights[0] is the centroid sample
// (weighted double): corner texels often sit on dark lightmap borders
function triangleLight(lights) {
  const l = [0, 0, 0];
  lights.forEach((li, i) => { const w = i === 0 ? 2 : 1; l[0] += li[0] * w; l[1] += li[1] * w; l[2] += li[2] * w; });
  const tw = lights.length + 1;
  l[0] = l[0] / tw * 3; l[1] = l[1] / tw * 3; l[2] = l[2] / tw * 3;
  // coloured lights read stronger: push the lightmap's hue away from grey
  const lum = (l[0] + l[1] + l[2]) / 3;
  for (let k = 0; k < 3; k++) l[k] = Math.max(0, lum + (l[k] - lum) * 1.7);
  return l;
}
// flat low-poly colour for one triangle: texture tint x average light
function pushTri(mb, pa, pb, pc, tint, lights) {
  if (mb.decal) {
    // lift decals off the wall they sit on (Q3 uses polygonOffset) so they
    // don't z-fight with it
    const nn = norm(cross(sub(pb, pa), sub(pc, pa)));
    if (nn) { const o = 0.6; pa = pa.map((v, k) => v + nn[k] * o); pb = pb.map((v, k) => v + nn[k] * o); pc = pc.map((v, k) => v + nn[k] * o); }
  }
  const l = triangleLight(lights);
  // darker walls, a little lighter floors (and ceilings in between)
  const nrm = norm(cross(sub(pb, pa), sub(pc, pa)));
  const up = nrm ? nrm[2] : 0;
  const shade = up > 0.6 ? 1.1 : up < -0.6 ? 0.92 : 0.78;
  // Q3 lightmaps are stored with one overbright bit
  const j = (0.94 + jitter(mb) * 0.12) * shade;
  const c = [0, 1, 2].map((k) => Math.max(0, Math.min(255, Math.round(tint[k] * (l[k] / 3) * 2.3 * j + 16 * shade))));
  // r_fullbright (Q3 swaps the lightmap for white): the texture's colour
  // at one neutral light, no baked shadows, no light tint, no jitter (so
  // flat surfaces come out even); only the facet shading is kept
  const f = [0, 1, 2].map((k) => Math.max(0, Math.min(255, Math.round(tint[k] * FULLBRIGHT_LIGHT * shade + 16 * shade))));
  if (mb.mover) {
    // a mover's own run of triangles (its model is stored relative to its
    // origin key: put it back in world space, in its spawn pose)
    const off = mb.mover.offset;
    for (const p of [pa, pb, pc]) mb.moverPositions.push(p[0] + off[0], p[1] + off[1], p[2] + off[2]);
    mb.moverColors.push(...c, ...c, ...c);
    mb.moverFull.push(...f, ...f, ...f);
    mb.moverMats.push(mb.mat, mb.mat, mb.mat);
    return;
  }
  mb.positions.push(...pa, ...pb, ...pc);
  mb.colors.push(...c, ...c, ...c);
  mb.fullColors.push(...f, ...f, ...f);
  mb.mats.push(mb.mat, mb.mat, mb.mat);
  mb.vertAnims.push(mb.anim, mb.anim, mb.anim);
  mb.triSurf.push(mb.surf);
}

// the texture coordinates (along bands.axis) where a triangle crosses a
// band's edge, with its own lowest and highest in front and behind
function bandEdges(vs, bands) {
  const us = vs.map((v) => v.st[bands.axis]);
  const lo = Math.min(...us), hi = Math.max(...us);
  const cuts = [];
  for (let k = Math.floor(lo); k <= Math.ceil(hi); k++) {
    for (const [a, b] of bands.bands) for (const c of [k + a, k + b]) if (c > lo + 1e-5 && c < hi - 1e-5) cuts.push(c);
  }
  return [lo, ...cuts.sort((a, b) => a - b), hi];
}
// A lamp triangle (vertices in draw order) cut along the texture axis of
// its glow bands (resolveColor.glowBands): the band parts glow, the rest is
// the fixture's housing, lit by the lightmap like any surface. Lit points
// go to pts (in Q3's winding, for the halo's facing).
function splitGlowTri(mb, vs, bands, glow, lmIndex, pts) {
  const ax = bands.axis;
  const edges = bandEdges(vs, bands);
  const L = (v) => lightAt(mb.bsp, lmIndex, v.lm[0], v.lm[1], v.col);
  for (let j = 0; j + 1 < edges.length; j++) {
    if (edges[j + 1] - edges[j] < 1e-6 && edges.length > 2) continue;
    const poly = clipU(clipU(vs, ax, edges[j], 1), ax, edges[j + 1], -1);
    if (poly.length < 3) continue;
    const mid = (edges[j] + edges[j + 1]) / 2, f = mid - Math.floor(mid);
    const lit = bands.bands.some(([a, b]) => f >= a && f <= b);
    for (let k = 1; k + 1 < poly.length; k++) {
      const a = poly[0], b = poly[k], c = poly[k + 1];
      if (lit) {
        pushGlowTri(mb, a.pos, b.pos, c.pos, glow);
        pts.push(a.pos, c.pos, b.pos);
      } else {
        const centre = lightAt(mb.bsp, lmIndex, (a.lm[0] + b.lm[0] + c.lm[0]) / 3, (a.lm[1] + b.lm[1] + c.lm[1]) / 3, L(a));
        pushTri(mb, a.pos, b.pos, c.pos, bands.housing, [centre, L(a), L(b), L(c)]);
      }
    }
  }
}

// ---- additive effects
// the procedural beam's frame: flat surfaces run across (u) and down the
// surface (v, from its top); curved ones (spotlamp cones) wrap u with s.
// Returns v -> [u, v, kind, streak scale] (see meshBuilder's additiveFx).
function beamFrame(tris, zmin, zmax) {
  const n0 = norm(cross(sub(tris[0][1].pos, tris[0][0].pos), sub(tris[0][2].pos, tris[0][0].pos)));
  const flat = !!n0 && tris.every((t) => { const m = norm(cross(sub(t[1].pos, t[0].pos), sub(t[2].pos, t[0].pos))); return !m || Math.abs(dot(m, n0)) > 0.995; });
  if (!flat) return (v) => [v.st[0], zmax > zmin ? (zmax - v.pos[2]) / (zmax - zmin) : 0, 2, 48];
  const downIn = sub([0, 0, -1], n0.map((c) => c * -n0[2]));
  const level = Math.hypot(...downIn) < 0.3;
  // a level sheet: its own two axes; else across and down the surface
  const vAx = level ? norm(cross(n0, Math.abs(n0[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])) : norm(downIn);
  const uAx = norm(cross(n0, vAx));
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const t of tris) for (const v of t) { const a = dot(v.pos, uAx), b = dot(v.pos, vAx); u0 = Math.min(u0, a); u1 = Math.max(u1, a); v0 = Math.min(v0, b); v1 = Math.max(v1, b); }
  const W = Math.max(1e-3, u1 - u0), H = Math.max(1e-3, v1 - v0);
  return (v) => [(dot(v.pos, uAx) - u0) / W, (dot(v.pos, vAx) - v0) / H, level ? 3 : 1, W];
}
// Additive effect triangles (vertices in draw order, front counter-
// clockwise): each vertex coloured by the effect's image at its texture
// coordinates (Q3 adds the image to what is behind it); without the image
// (pak0's sfx/beam), a beam of the nearby light's colour fading out
// towards its bottom.
// Without the image the client draws a procedural beam (additiveFx):
// bright at the lamp, fading along the beam, with soft sides and faint
// streaks, and dissolving where it is seen edge-on; flat sheets that are no
// beam (lying level) get a soft glow fading to their edges.
function pushAdditive(mb, sh, tris) {
  if (!tris.length) return;
  const sample = mb.resolveColor.additiveSampler(sh);
  let zmin = Infinity, zmax = -Infinity;
  const ctr = [0, 0, 0];
  let n = 0;
  for (const t of tris) for (const v of t) { zmin = Math.min(zmin, v.pos[2]); zmax = Math.max(zmax, v.pos[2]); for (let k = 0; k < 3; k++) ctr[k] += v.pos[k]; n++; }
  const base = sample ? null : (lightColorNear(mb, ctr.map((v) => v / n)) || [1, 0.92, 0.78]);
  const fx = sample ? null : beamFrame(tris, zmin, zmax);
  const colorOf = (v) => (sample ? sample(v.st[0], v.st[1]).map((c) => Math.min(1, c * 0.8)) : base.map((c) => c * (fx(v)[2] === 2 ? 0.16 : 0.45)));
  for (const t of tris) {
    // a hair off the surface it may lie on (add-blended decals, glow sheets)
    const nn = norm(cross(sub(t[1].pos, t[0].pos), sub(t[2].pos, t[0].pos))) || [0, 0, 0];
    for (const v of t) {
      mb.additivePositions.push(v.pos[0] + nn[0] * 0.25, v.pos[1] + nn[1] * 0.25, v.pos[2] + nn[2] * 0.25);
      mb.additiveColors.push(...colorOf(v).map((c) => Math.round(Math.max(0, Math.min(1, c)) * 255)));
      if (fx) { mb.additiveFx.push(...fx(v).map(r3)); mb.beamFx++; } else mb.additiveFx.push(0, 0, 0, 0);
    }
  }
}

// ------------------------------------------------------------ surfaces

// teleporter volumes: which one (index in teleBoxes) a surface's middle is in, or -1
function inTeleporter(bsp, teleBoxes, s) {
  if (!teleBoxes.length || s.numVerts <= 0) return -1;
  let x = 0, y = 0, z = 0;
  for (let i = 0; i < s.numVerts; i++) {
    const v = s.firstVert + i;
    x += bsp.verts.xyz[v * 3]; y += bsp.verts.xyz[v * 3 + 1]; z += bsp.verts.xyz[v * 3 + 2];
  }
  x /= s.numVerts; y /= s.numVerts; z /= s.numVerts;
  const pad = 40;
  return teleBoxes.findIndex((m) => x > m.mins[0] - pad && x < m.maxs[0] + pad && y > m.mins[1] - pad && y < m.maxs[1] + pad &&
    z > m.mins[2] - pad && z < m.maxs[2] + pad);
}
// a surface's triangles as vertex indices, in draw order (Q3 winds
// triangles clockwise; flipped to three.js's counter-clockwise)
function flatTris(bsp, s, vertex) {
  const tris = [];
  for (let k = 0; k < s.numIndexes; k += 3) {
    tris.push([0, 2, 1].map((j) => vertex(s.firstVert + bsp.indexes[s.firstIndex + k + j])));
  }
  return tris;
}

// surfaces never drawn: sky, nodraw, fog, common/ tool textures, flares and
// the stock teleporter's "transparency" glow sheet
function skipSurface(sh, part) {
  return !!((sh.surfaceFlags & (SURF_SKY | SURF_NODRAW)) || (sh.contentFlags & CONTENTS_FOG) ||
    /^textures\/common\//i.test(sh.name) || /^flareshader/i.test(sh.name) || (part && /^transparency$/i.test(part)));
}
// the map's own (translucent) portal surface inside a teleporter: kept for
// the client's swirl (portals.portalTris) instead of drawn. True if it was one.
function portalSurface(mb, s, sh, part, portals) {
  const { bsp } = mb;
  if (!(part ? PORTAL_PARTS.test(part) : mb.resolveColor.isTranslucent(sh.name))) return false;
  const ti = inTeleporter(bsp, portals.teleBoxes, s);
  if (ti < 0) return false;
  const tris = portals.portalTris[ti];
  if (isFlat(s)) {
    for (let k = 0; k < s.numIndexes; k += 3) {
      tris.push([vpos(bsp.verts, s.firstVert + bsp.indexes[s.firstIndex + k]), vpos(bsp.verts, s.firstVert + bsp.indexes[s.firstIndex + k + 2]), vpos(bsp.verts, s.firstVert + bsp.indexes[s.firstIndex + k + 1])]);
    }
  } else if (s.type === 2) {
    for (const [a, b, c] of tessellatePatch(bsp, s, 6)) tris.push([a.pos, c.pos, b.pos]);
  }
  return true;
}
// torch and brazier flames: Q3 animates them with animMap frames that
// live in the base game's pak0, so the client draws procedural fire
function pushFlame(mb, s) {
  const { bsp, verts } = mb;
  // the quad may use only part of the flame texture: stretch the
  // coordinates it does use to 0..1 so the fire fills it base to tip
  let s0 = Infinity, s1 = -Infinity, t0 = Infinity, t1 = -Infinity;
  for (let v = s.firstVert; v < s.firstVert + s.numVerts; v++) {
    s0 = Math.min(s0, verts.st[v * 2]); s1 = Math.max(s1, verts.st[v * 2]);
    t0 = Math.min(t0, verts.st[v * 2 + 1]); t1 = Math.max(t1, verts.st[v * 2 + 1]);
  }
  for (let k = 0; k < s.numIndexes; k++) {
    const i = s.firstVert + bsp.indexes[s.firstIndex + k];
    mb.flamePositions.push(verts.xyz[i * 3], verts.xyz[i * 3 + 1], verts.xyz[i * 3 + 2]);
    mb.flameUVs.push((verts.st[i * 2] - s0) / Math.max(1e-4, s1 - s0), (verts.st[i * 2 + 1] - t0) / Math.max(1e-4, t1 - t0));
  }
}
// light beams and other additive-only effect surfaces: a see-through
// additive layer, not a solid surface
function additiveSurface(mb, s, sh) {
  const { bsp, verts } = mb;
  let tris = [];
  if (isFlat(s)) tris = flatTris(bsp, s, (i) => vattr(verts, i));
  else if (s.type === 2) for (const [a, b, c] of tessellatePatch(bsp, s, 5)) tris.push([a, c, b]);
  if (mb.resolveColor.autoSprite(sh.name) === 1 && tris.length) {
    // a flare (deformVertexes autosprite: each quad turns to face the
    // viewer): a soft glow sprite per quad, in its image's colour or
    // the nearby light's
    for (let q = 0; q < tris.length; q += 2) addFlare(mb, tris.slice(q, q + 2).flat().map((v) => v.pos), sh);
    return;
  }
  pushAdditive(mb, sh, tris);
}

// the surface's material id (MAT, + MAT_CURVED on patches)
function surfaceMaterial(sh, s, stone) {
  let mat = stone ? MAT.rock : classifyMaterial(sh.name, sh.contentFlags);
  // curved patches keep their family's pattern, flagged: the client
  // smooth-shades them and projects the pattern along the smoothed normal
  // (a layout per tessellated facet would break at every facet edge)
  if (s.type === 2 && !(mat >= MAT.lava && mat <= MAT.water)) mat |= MAT_CURVED;
  return mat;
}
// a light entity right by this lamp is the light it gives: the lamp
// takes its colour (measured from the middle of the surface)
function lampLight(mb, s, glow) {
  const ctr = [0, 0, 0];
  for (let k = 0; k < s.numVerts; k++) for (let c = 0; c < 3; c++) ctr[c] += mb.bsp.verts.xyz[(s.firstVert + k) * 3 + c] / s.numVerts;
  const lc = lightColorNear(mb, ctr);
  return lc ? { ...glow, color: lc } : glow;
}
// a lamp's triangles (vertices in draw order): its glow bands, else the whole of it, and its halo
function drawLamp(mb, sh, s, tris, glow) {
  const pts = [];
  const bands = mb.resolveColor.glowBands(sh.name);
  if (bands) for (const t of tris) splitGlowTri(mb, t, bands, glow, s.lightmap, pts);
  else pushGlowSurface(mb, tris, glow, sh, s.lightmap, pts);
  if (pts.length) addSprite(mb, pts, glow);
}
// a planar / triangle-soup surface
function drawFlat(mb, sh, s, tint, glow) {
  const { bsp, verts } = mb;
  if (glow) return drawLamp(mb, sh, s, flatTris(bsp, s, (i) => vattr(verts, i)), glow);
  for (let k = 0; k < s.numIndexes; k += 3) {
    const i0 = s.firstVert + bsp.indexes[s.firstIndex + k];
    const i1 = s.firstVert + bsp.indexes[s.firstIndex + k + 1];
    const i2 = s.firstVert + bsp.indexes[s.firstIndex + k + 2];
    // Q3 winds triangles clockwise; flip to three.js's counter-clockwise
    const cu = (verts.lm[i0 * 2] + verts.lm[i1 * 2] + verts.lm[i2 * 2]) / 3;
    const cv = (verts.lm[i0 * 2 + 1] + verts.lm[i1 * 2 + 1] + verts.lm[i2 * 2 + 1]) / 3;
    const centre = lightAt(bsp, s.lightmap, cu, cv, vlight(bsp, i0, s.lightmap));
    pushTri(mb, vpos(verts, i0), vpos(verts, i2), vpos(verts, i1), tint, [centre, vlight(bsp, i0, s.lightmap), vlight(bsp, i1, s.lightmap), vlight(bsp, i2, s.lightmap)]);
  }
}
// a curved patch: drawn (unless skipped) and, in the world model, collided
// with as thin brushes (one per triangle)
function drawPatch(mb, sh, s, { tint, glow, skip, isWorld }, brushes) {
  const { bsp } = mb;
  const liquid = sh.contentFlags & (CONTENTS_WATER | CONTENTS_SLIME | CONTENTS_LAVA);
  const solid = isWorld && !(sh.surfaceFlags & SURF_NONSOLID) && (sh.contentFlags & (CONTENTS_SOLID | CONTENTS_PLAYERCLIP)) && !liquid;
  if (!skip && glow) {
    drawLamp(mb, sh, s, tessellatePatch(bsp, s, 5).map(([a, b, c]) => [a, c, b]), glow);
  } else if (!skip) {
    for (const [a, b, c] of tessellatePatch(bsp, s, 5)) {
      const la = lightAt(bsp, s.lightmap, a.lm[0], a.lm[1], a.col), lb = lightAt(bsp, s.lightmap, b.lm[0], b.lm[1], b.col), lc = lightAt(bsp, s.lightmap, c.lm[0], c.lm[1], c.col);
      const centre = lightAt(bsp, s.lightmap, (a.lm[0] + b.lm[0] + c.lm[0]) / 3, (a.lm[1] + b.lm[1] + c.lm[1]) / 3, la);
      pushTri(mb, a.pos, c.pos, b.pos, tint, [centre, la, lb, lc]);
    }
  }
  if (solid) {
    for (const [a, b, c] of tessellatePatch(bsp, s, 3)) {
      // orient so the front faces along the vertex normals
      const avgN = [a.nor[0] + b.nor[0] + c.nor[0], a.nor[1] + b.nor[1] + c.nor[1], a.nor[2] + b.nor[2] + c.nor[2]];
      const tn = cross(sub(b.pos, a.pos), sub(c.pos, a.pos));
      const tb = dot(tn, avgN) >= 0 ? triangleBrush(a.pos, b.pos, c.pos) : triangleBrush(a.pos, c.pos, b.pos);
      if (tb) brushes.push({ ...tb, contents: CONTENTS_SOLID, patch: true });
    }
  }
}
// an ordinary (lit, glowing or skipped) surface: sets the surface's
// material, decal flag and anim, then draws it
function drawSurface(mb, sh, s, { part, skip, isWorld }, brushes) {
  const { resolveColor } = mb;
  const stone = part && !PORTAL_PARTS.test(part);
  const tint = skip ? null : stone ? STONE_TINT : resolveColor(sh.name);
  let glow = skip || stone ? null : glowOf(mb, sh);
  mb.mat = surfaceMaterial(sh, s, stone);
  mb.decal = resolveColor.isDecal(sh.name);
  mb.anim = skip || glow || mb.mover ? 0 : (padAnimOf(mb, sh, s) || stageAnimOf(mb, sh, s));
  if (glow && s.numVerts > 0) glow = lampLight(mb, s, glow);
  if (mb.mover) glow = null; // a lamp on a mover is drawn with it (the glow layer is static)
  if (isFlat(s)) {
    if (!skip) drawFlat(mb, sh, s, tint, glow);
  } else if (s.type === 2) drawPatch(mb, sh, s, { tint, glow, skip, isWorld }, brushes);
}
// One BSP surface into the mesh (si: its index; isWorld: of the world model)
function convertSurface(mb, si, isWorld, portals, brushes) {
  const { bsp } = mb;
  const s = bsp.surfaces[si];
  mb.surf = isWorld ? si : -1;
  const sh = bsp.shaders[s.shader] || { name: '', surfaceFlags: 0, contentFlags: 0 };
  const part = modelPart(sh.name);
  const skip = skipSurface(sh, part) || portalSurface(mb, s, sh, part, portals);
  if (!skip && !mb.mover && FLAME_NAME.test(sh.name) && isFlat(s)) return pushFlame(mb, s);
  if (!skip && !mb.mover && !part && mb.resolveColor.additive(sh)) return additiveSurface(mb, s, sh);
  drawSurface(mb, sh, s, { part, skip, isWorld }, brushes);
}

// Movers are drawn on their own (mesh.mover* arrays, meta.movers):
// rotating / bobbing / swinging brush models are animated by the client
// (visual only); plats, doors and buttons are drawn in their Q3 spawn pose
// for the gameplay code to move.
const STATIC_MOVERS = new Set(['func_static']);
const MOVERS = new Set(['func_rotating', 'func_bobbing', 'func_pendulum', 'func_plat', 'func_door', 'func_button']);
// the models drawn (the world, then func_static and mover models) and each mover model's entity
function renderModelsOf(entities, world, modelOf) {
  const renderModels = [world];
  const moverEnt = new Map(); // model -> its mover entity
  for (const e of entities) {
    const m = modelOf(e);
    if (!m || renderModels.includes(m)) continue;
    if (STATIC_MOVERS.has(e.classname)) renderModels.push(m);
    else if (MOVERS.has(e.classname)) { renderModels.push(m); moverEnt.set(m, e); }
  }
  return { renderModels, moverEnt };
}
// where a mover spawns relative to where the editor put it: a func_plat
// starts lowered by `height` (default: its own height minus `lip`)
function spawnOffsetOf(e, m) {
  if (e.classname !== 'func_plat') return [0, 0, 0];
  const lip = Number(e.lip ?? 8) || 0;
  const h = e.height != null && e.height !== '' ? Number(e.height) : (m.maxs[2] - m.mins[2]) - lip;
  return [0, 0, -(Number.isFinite(h) ? h : 0)];
}
// a mover model's run of the mover arrays, starting here
function startMover(mb, me, m) {
  // the model is stored relative to its origin key: offset = origin + spawn pose
  const origin = me.origin ? parseVec(me.origin) : [0, 0, 0];
  const spawnOffset = spawnOffsetOf(me, m);
  return { ent: me, model: m, origin, spawnOffset, offset: origin.map((v, k) => v + spawnOffset[k]), first: mb.moverPositions.length / 3 };
}
// Every drawn model's surfaces into the mesh (patch collision into brushes).
// Returns the movers, each with its run [first, end) of the mover arrays.
function buildRenderMesh(mb, { renderModels, moverEnt }, world, portals, brushes) {
  const movers = [];
  for (const m of renderModels) {
    const isWorld = m === world;
    if (mb.mover) mb.mover.end = mb.moverPositions.length / 3;
    const me = moverEnt.get(m);
    mb.mover = me ? startMover(mb, me, m) : null;
    if (mb.mover) movers.push(mb.mover);
    for (let si = m.firstSurface; si < m.firstSurface + m.numSurfaces; si++) convertSurface(mb, si, isWorld, portals, brushes);
  }
  if (mb.mover) mb.mover.end = mb.moverPositions.length / 3;
  mb.mover = null;
  return movers;
}

// ------------------------------------------------------------ movers

// ---- movers (meta.movers): each is a run of vertices in the mover arrays
// (count may be 0), its own collision brushes in the spawn pose (appended
// after the world's in the brush table) and the Q3 keys that drive it.
// Rotating / bobbing / swinging ones also carry their motion (g_mover.c):
// everyone animates them from the server clock, so all players see the
// same phase. Plats, doors and buttons stand still until gameplay moves
// them; staticFallback ones (plats, buttons) also sit in the static
// collision in their spawn pose meanwhile.
const MOVER_KEYS = ['classname', 'model', 'origin', 'speed', 'lip', 'height', 'wait', 'dmg', 'spawnflags', 'angle', 'angles', 'targetname', 'target',
  'team', 'health', 'sounds', 'sound_start', 'sound_end', 'phase', 'random', 'delay', 'arena'];
const r2 = (a) => a.map((x) => Math.round(x * 100) / 100);
const keyNum = (e, k, d) => (e[k] != null && e[k] !== '' && Number.isFinite(Number(e[k])) ? Number(e[k]) : d);

// collision brushes, in the spawn pose (planes shifted by the offset)
function pushMoverBrushes(bsp, mv, out) {
  const { shaders, planes } = bsp;
  const mdl = mv.model;
  for (let bi = mdl.firstBrush; bi < mdl.firstBrush + mdl.numBrushes; bi++) {
    const b = bsp.brushes[bi];
    const contents = shaders[b.shader]?.contentFlags ?? CONTENTS_SOLID;
    if (!(contents & (CONTENTS_SOLID | CONTENTS_PLAYERCLIP))) continue;
    const pls = [];
    for (let si = b.firstSide; si < b.firstSide + b.numSides; si++) {
      const q = planes[bsp.sides[si].plane];
      pls.push([q[0], q[1], q[2], q[3] + q[0] * mv.offset[0] + q[1] * mv.offset[1] + q[2] * mv.offset[2]]);
    }
    const { min, max } = brushBounds(pls);
    if (min[0] > max[0] || min[1] > max[1] || min[2] > max[2]) continue;
    out.push({ planes: pls, min, max, contents: contents & (CONTENTS_SOLID | CONTENTS_PLAYERCLIP) });
  }
}
// bounds in the spawn pose: from the drawn triangles, else the brushes
// (moverBrushes from index `from` on)
function moverBounds(mv, moverPositions, moverBrushes, from) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let v = mv.first; v < mv.end; v++) for (let k = 0; k < 3; k++) {
    const x = moverPositions[v * 3 + k];
    if (x < min[k]) min[k] = x; if (x > max[k]) max[k] = x;
  }
  for (let i = from; i < moverBrushes.length; i++) {
    for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], moverBrushes[i].min[k]); max[k] = Math.max(max[k], moverBrushes[i].max[k]); }
  }
  return { min, max };
}
// how a mover moves: its kind and motion (see meta.movers)
function moverMotion(mv, centre, min, max) {
  const { ent: e, model: mdl } = mv;
  const sf = Number(e.spawnflags || 0);
  if (e.classname === 'func_rotating') {
    // spawnflags 4 = roll (X axis), 8 = pitch (Y axis), else yaw (Z)
    return { kind: 'rotate', pivot: r2(e.origin ? mv.origin : centre), axis: sf & 4 ? [1, 0, 0] : sf & 8 ? [0, 1, 0] : [0, 0, 1], speed: keyNum(e, 'speed', 0) || 100 };
  }
  if (e.classname === 'func_bobbing') {
    // sine along X (1), Y (2) or Z; speed = seconds per cycle
    return { kind: 'bob', pivot: r2(centre), axis: sf & 1 ? [1, 0, 0] : sf & 2 ? [0, 1, 0] : [0, 0, 1], height: keyNum(e, 'height', 32), period: keyNum(e, 'speed', 0) || 4, phase: keyNum(e, 'phase', 0) };
  }
  if (e.classname === 'func_pendulum') {
    // swings `speed` degrees about its (yawed) roll axis, with the period
    // of a pendulum as long as the model hangs down
    const pivot = e.origin ? mv.origin : [centre[0], centre[1], max[2]];
    const length = Math.max(8, pivot[2] - min[2]);
    const freq = Math.sqrt(800 / (3 * length)) / (Math.PI * 2);
    const ang = e.angles ? parseVec(e.angles) : [0, Number(e.angle || 0), 0];
    const p = ang[0] * Math.PI / 180, y = ang[1] * Math.PI / 180;
    const axis = r2([Math.cos(p) * Math.cos(y), Math.cos(p) * Math.sin(y), -Math.sin(p)]);
    return { kind: 'swing', pivot: r2(pivot), axis, amp: keyNum(e, 'speed', 30), period: +(1 / freq).toFixed(3), phase: keyNum(e, 'phase', 0) };
  }
  // func_plat / func_door / func_button: gameplay, moved and collided
  // by shared/movers.js from the Q3 keys. It sizes their moves by the
  // brush model's bounds (trap_SetBrushModel's r.mins / r.maxs), here
  // in the spawn pose.
  return {
    kind: e.classname.slice(5), // 'plat' | 'door' | 'button'
    mmin: r2(mdl.mins.map((v, k) => v + mv.offset[k])),
    mmax: r2(mdl.maxs.map((v, k) => v + mv.offset[k])),
  };
}
// The movers' records (meta.movers) and collision brushes (after the world's
// worldBrushCount in the brush table)
function convertMovers(bsp, movers, moverPositions, worldBrushCount) {
  const moverList = [];
  const moverBrushes = [];
  for (const mv of movers) {
    const { ent: e, first } = mv;
    const count = mv.end - first;
    const bfirst = worldBrushCount + moverBrushes.length;
    pushMoverBrushes(bsp, mv, moverBrushes);
    const bcount = worldBrushCount + moverBrushes.length - bfirst;
    if (count <= 0 && !bcount) continue;
    const { min, max } = moverBounds(mv, moverPositions, moverBrushes, bfirst - worldBrushCount);
    const centre = [0, 1, 2].map((k) => (min[k] + max[k]) / 2);
    const keys = {};
    for (const k of MOVER_KEYS) if (e[k] != null && e[k] !== '') keys[k] = e[k];
    const rec = { kind: '', first, count, brushes: [bfirst, bcount], staticFallback: false, min: r2(min), max: r2(max), spawnOffset: mv.spawnOffset, keys };
    moverList.push(Object.assign(rec, moverMotion(mv, centre, min, max)));
  }
  return { moverList, moverBrushes };
}

// ------------------------------------------------------------ entities

// Q3 trigger volumes that fire targets (doors, buttons, speakers...) and
// other entities in target chains (target_relay, target_delay, triggered speakers...)
function targetChains(entities, modelOf) {
  const triggers = [];
  const links = [];
  for (const e of entities) {
    if (e.classname === 'trigger_multiple' && modelOf(e)) {
      const m = modelOf(e);
      const t = { min: [...m.mins], max: [...m.maxs] };
      for (const k of ['target', 'targetname', 'wait', 'random', 'delay', 'spawnflags', 'arena']) if (e[k] != null && e[k] !== '') t[k] = e[k];
      triggers.push(t);
    } else if (e.targetname && !MOVERS.has(e.classname) && !/^(info_|misc_|target_position$|trigger_push$|trigger_teleport$)/.test(e.classname) && !Q3_ITEMS[e.classname]) {
      const l = { classname: e.classname };
      for (const k of ['targetname', 'target', 'origin', 'wait', 'random', 'delay', 'spawnflags', 'noise', 'message', 'model']) if (e[k] != null && e[k] !== '') l[k] = e[k];
      links.push(l);
    }
  }
  return { triggers, links };
}

// a trigger_push aimed at its target: the launch velocity that peaks there, or null
function jumpPadOf(m, target) {
  const mid = [(m.mins[0] + m.maxs[0]) / 2, (m.mins[1] + m.maxs[1]) / 2, (m.mins[2] + m.maxs[2]) / 2];
  const t = parseVec(target.origin);
  const height = t[2] - mid[2];
  if (height <= 0) return null;
  const time = Math.sqrt(height / (0.5 * 800));
  const dir = [t[0] - mid[0], t[1] - mid[1]];
  const dist = Math.hypot(dir[0], dir[1]);
  const v = [dist ? dir[0] / dist * dist / time : 0, dist ? dir[1] / dist * dist / time : 0, time * 800];
  return { min: m.mins, max: m.maxs, center: mid, velocity: v, aimed: true };
}
// ambient sound: looping (spawnflags 1 = on) or repeating (wait) target_speakers;
// triggered, switched-off and activator-only ones are left out (null)
function speakerOf(e) {
  const sf = Number(e.spawnflags || 0);
  const looped = !!(sf & 1), wait = Number(e.wait || 0), random = Number(e.random || 0);
  if ((sf & 8) || (sf & 2) || (!looped && !(wait > 0))) return null;
  const o = parseVec(e.origin);
  return { o: o.map(Math.round), noise: e.noise.toLowerCase().replace(/\\/g, '/'), looped, wait: looped ? 0 : wait, random: looped ? 0 : random, global: !!(sf & 4) };
}
// a player spawn point (team: CTF team spawns)
function spawnOf(e, team) {
  const o = parseVec(e.origin);
  const s = { origin: [o[0], o[1], o[2] + 9], yaw: Number(e.angle || 0), arena: e.arena ?? null };
  if (team) s.team = team;
  return s;
}
const ctfSpawn = (g, e) => {
  // CTF maps place players by team (*spawn = respawns, *player = match start)
  g.spawns.push(spawnOf(e, e.classname.includes('red') ? 'red' : 'blue'));
};
const ctfFlag = (g, e) => {
  const o = parseVec(e.origin);
  g.flags[e.classname === 'team_CTF_redflag' ? 'red' : 'blue'] = [o[0], o[1], o[2] + 8];
};
// classname -> (g, e, refs): one entity's gameplay part into g (see gameplayEntities)
const GAMEPLAY_ENTITIES = new Map([
  ['info_player_deathmatch', (g, e) => g.spawns.push(spawnOf(e, null))],
  ['info_player_start', (g, e) => g.spawns.push(spawnOf(e, null))],
  ['info_player_intermission', (g, e) => { if (e.arena && e.message) g.arenaNames.set(e.arena, e.message); }],
  ['trigger_push', (g, e, { modelOf, pickTarget }) => {
    if (!modelOf(e)) return;
    const target = pickTarget(e.target);
    const jp = target && jumpPadOf(modelOf(e), target);
    if (jp) g.jumppads.push(jp);
  }],
  ['trigger_teleport', (g, e, { modelOf, pickTarget, teleBoxes }) => {
    const m = modelOf(e);
    const dest = m && pickTarget(e.target);
    if (!dest) return;
    const d = parseVec(dest.origin);
    g.teleports.push({ min: m.mins, max: m.maxs, dest: [d[0], d[1], d[2] + 1], yaw: Number(dest.angle || (dest.angles ? parseVec(dest.angles)[1] : 0)), box: teleBoxes.indexOf(m) });
  }],
  ['team_CTF_redspawn', ctfSpawn], ['team_CTF_redplayer', ctfSpawn], ['team_CTF_bluespawn', ctfSpawn], ['team_CTF_blueplayer', ctfSpawn],
  ['team_CTF_redflag', ctfFlag], ['team_CTF_blueflag', ctfFlag],
  ['trigger_hurt', (g, e, { modelOf }) => {
    const m = modelOf(e);
    if (m) g.hurts.push({ min: m.mins, max: m.maxs, dmg: Number(e.dmg || 5) });
  }],
  ['target_speaker', (g, e) => {
    const sp = e.noise && !e.noise.startsWith('*') ? speakerOf(e) : null;
    if (sp) g.speakers.push(sp);
  }],
]);
function addGameplayEntity(g, e, refs) {
  const add = GAMEPLAY_ENTITIES.get(e.classname);
  if (add) add(g, e, refs);
  else if (Q3_ITEMS[e.classname]) {
    const o = parseVec(e.origin);
    g.items.push({ type: Q3_ITEMS[e.classname], origin: [o[0], o[1], o[2] + 8], ...itemTiming(e) });
  }
}
// ---- gameplay entities: spawns, arena names, jump pads, teleporters,
// hurt triggers, items, CTF flags (team_CTF_redflag / team_CTF_blueflag) and ambient speakers
function gameplayEntities(entities, refs) {
  const g = { spawns: [], speakers: [], arenaNames: new Map(), jumppads: [], teleports: [], hurts: [], items: [], flags: {} };
  for (const e of entities) addGameplayEntity(g, e, refs);
  return g;
}

// a teleporter's portal mesh from its portal surfaces' triangles (tris):
// UVs so the swirl wraps nicely, around the axis for standing energy
// cylinders, flat projection for membranes and pads
function portalMesh(tp, tris, portalPositions, portalUVs) {
  const { min, max } = pointBounds(tris.flat());
  const ext = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const ctr = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const cylinder = ext[0] > 16 && ext[1] > 16 && ext[2] > 24 && Math.min(ext[0], ext[1]) / Math.max(ext[0], ext[1]) > 0.6;
  // planar: project onto the two widest axes
  const axes = [0, 1, 2].sort((a, b) => ext[b] - ext[a]).slice(0, 2).sort();
  const uv = (p) => {
    if (cylinder) return [(Math.atan2(p[1] - ctr[1], p[0] - ctr[0]) / (Math.PI * 2) + 0.5) * 2, (p[2] - min[2]) / Math.max(1, ext[2])];
    return [(p[axes[0]] - min[axes[0]]) / Math.max(1, ext[axes[0]]), (p[axes[1]] - min[axes[1]]) / Math.max(1, ext[axes[1]])];
  };
  for (const t of tris) {
    let uvs = t.map(uv);
    // avoid the seam smearing the whole triangle on cylinders
    if (cylinder) {
      const us = uvs.map((q) => q[0]);
      if (Math.max(...us) - Math.min(...us) > 1) uvs = uvs.map((q) => [q[0] < 1 ? q[0] + 2 : q[0], q[1]]);
    }
    for (let k = 0; k < 3; k++) { portalPositions.push(...t[k]); portalUVs.push(...uvs[k]); }
  }
  tp.shape = cylinder ? 'cylinder' : 'plane';
  tp.pbox = [min.map(Math.round), max.map(Math.round)]; // the portal surface's own bounds
  // a tall teleporter whose own portal surface is only a small strip also
  // gets the generated oval (the surface is still drawn with the swirl)
  const trigH = tp.max[2] - tp.min[2];
  if (!cylinder && trigH > 64 && ext[2] < trigH * 0.4 && Math.max(ext[0], ext[1]) < 256) tp.portal = false;
}
// portal meshes: each teleporter's run of triangles in portalPositions (tp.ptris)
function portalMeshes(teleports, portalTris) {
  const portalPositions = [], portalUVs = [];
  for (const tp of teleports) {
    const tris = portalTris[tp.box];
    tp.portal = !!(tris && tris.length);
    delete tp.box;
    if (!tp.portal) continue;
    tp.ptris = tris.length; // this teleporter's run of triangles in portalPositions
    portalMesh(tp, tris, portalPositions, portalUVs);
  }
  return { portalPositions, portalUVs };
}

// fog volumes (the "fogs" lump): brush bounds + fogparms colour/distance
function convertFogs(bsp, resolveColor) {
  const fogVolumes = [];
  for (const f of bsp.fogs || []) {
    const b = bsp.brushes[f.brush];
    if (!b) continue;
    const pls = [];
    for (let s = b.firstSide; s < b.firstSide + b.numSides; s++) pls.push(bsp.planes[bsp.sides[s].plane]);
    const { min, max } = brushBounds(pls);
    if (min[0] > max[0] || max[0] - min[0] > 20000) continue;
    const fp = resolveColor.fogParms(f.shader);
    let color = fp ? fp.color : resolveColor(f.shader);
    const m = Math.max(...color, 0.05);
    if (m > 1) color = color.map((v) => v / m);
    fogVolumes.push({ min, max, color: color.map((v) => +v.toFixed(3)), dist: fp ? fp.dist : 512, shader: f.shader });
  }
  return fogVolumes;
}

// arenas: Rocket Arena maps tag spawns with "arena"; plain maps are one arena
function arenasOf(spawns, arenaNames, name) {
  const arenaIds = [...new Set(spawns.map((s) => s.arena).filter((a) => a != null && a !== '0'))].sort((a, b) => a - b);
  return arenaIds.length
    ? arenaIds.map((id) => ({ id, name: arenaNames.get(id) || `Arena ${id}` }))
    : [{ id: null, name: name }];
}

// ---- collision brushes (world model only; triggers & movers are submodels)
function worldBrushes(bsp, world) {
  const { shaders, planes } = bsp;
  // solid brushes for collision, liquids so pmove knows when it swims
  // (traces ignore them: they aren't in any collision mask)
  const KEEP = CONTENTS_SOLID | CONTENTS_PLAYERCLIP | CONTENTS_WATER | CONTENTS_SLIME | CONTENTS_LAVA;
  const brushes = [];
  for (let bi = world.firstBrush; bi < world.firstBrush + world.numBrushes; bi++) {
    const b = bsp.brushes[bi];
    const contents = shaders[b.shader]?.contentFlags ?? CONTENTS_SOLID;
    if (!(contents & KEEP)) continue;
    const pls = [];
    let nodamage = false;
    for (let s = b.firstSide; s < b.firstSide + b.numSides; s++) {
      pls.push(planes[bsp.sides[s].plane]);
      if ((shaders[bsp.sides[s].shader]?.surfaceFlags ?? 0) & SURF_NODAMAGE) nodamage = true;
    }
    const { min, max } = brushBounds(pls);
    if (min[0] > max[0] || min[1] > max[1] || min[2] > max[2]) continue;
    brushes.push({ planes: pls, min, max, contents: (contents & KEEP) | (nodamage ? CONTENTS_NODAMAGE : 0) });
  }
  return brushes;
}

// the mesh's typed arrays (the world's reordered into visibility chunks by vb)
function meshArrays(mb, vb, { portalPositions, portalUVs }) {
  return {
    positions: vb.positions, colors: vb.colors, mats: vb.mats, fullColors: vb.fullColors,
    glowPositions: new Float32Array(mb.glowPositions), glowColors: new Uint8Array(mb.glowColors),
    anims: vb.anims, glowAnims: new Uint8Array(mb.glowAnims), // per vertex: meta.anims index + 1
    portalPositions: new Float32Array(portalPositions), portalUVs: new Float32Array(portalUVs),
    flamePositions: new Float32Array(mb.flamePositions), flameUVs: new Float32Array(mb.flameUVs),
    additivePositions: new Float32Array(mb.additivePositions), additiveColors: new Uint8Array(mb.additiveColors),
    // procedural fixtures / beams (null when the map has none)
    glowFixUVs: mb.fixtures ? new Float32Array(mb.glowFixUVs) : null, glowFix: mb.fixtures ? new Uint8Array(mb.glowFix) : null,
    additiveFx: mb.beamFx ? new Float32Array(mb.additiveFx) : null,
    moverPositions: new Float32Array(mb.moverPositions), moverColors: new Uint8Array(mb.moverColors), moverMats: new Uint8Array(mb.moverMats),
    moverFullColors: new Uint8Array(mb.moverFull),
  };
}

// ------------------------------------------------------------ conversion

// Returns { meta, brushes, mesh: {positions: Float32Array, colors: Uint8Array} }
export function convertBsp(bsp, paks, { name }) {
  const resolveColor = makeTextureResolver(paks);
  const { models, entities } = bsp;

  // ---- entities by model / targetname
  const pickTarget = targetPicker(entities);
  const modelOf = (e) => (e.model && e.model.startsWith('*') ? models[Number(e.model.slice(1))] : null);

  const world = models[0];
  const brushes = worldBrushes(bsp, world);

  // ---- render mesh (+ patch collision)
  const mb = meshBuilder(bsp, resolveColor, entities);
  // teleporter volumes: the map's own (translucent) portal surfaces inside
  // them are dropped so our portal effect replaces them, re-drawn by the
  // client with the swirl shader (portalTris: per teleporter volume)
  const teleBoxes = entities.filter((e) => e.classname === 'trigger_teleport' && modelOf(e)).map(modelOf);
  const portals = { teleBoxes, portalTris: teleBoxes.map(() => []) };
  const movers = buildRenderMesh(mb, renderModelsOf(entities, world, modelOf), world, portals, brushes);

  const { moverList, moverBrushes } = convertMovers(bsp, movers, mb.moverPositions, brushes.length);
  const { triggers, links } = targetChains(entities, modelOf);
  const { spawns, speakers, arenaNames, jumppads, teleports, hurts, items, flags } = gameplayEntities(entities, { modelOf, pickTarget, teleBoxes });
  const portalArrays = portalMeshes(teleports, portals.portalTris);
  const fogVolumes = convertFogs(bsp, resolveColor);
  const arenas = arenasOf(spawns, arenaNames, name);

  // world bounds for lighting / fog
  const bmin = [...world.mins], bmax = [...world.maxs];

  const meta = {
    name, arenas, spawns, jumppads, teleports, hurts, items, glowSprites: mb.glowSprites, fogVolumes,
    flags: flags.red && flags.blue ? flags : null,
    bounds: { min: bmin, max: bmax },
    worldspawn: { message: entities[0]?.message || name },
    speakers, movers: moverList, triggers, links,
  };
  // the brush table: the world's brushes, then each mover's (meta.movers[i].brushes
  // = [first, count] in it). Static collision is the world's plus the
  // staticFallback movers' (shared/bwm.js staticBrushes does the same on load).
  const allBrushes = [...brushes, ...moverBrushes];
  meta.worldBrushes = brushes.length;
  // collision.js brushes use {normal, dist} planes
  for (const b of allBrushes) b.planes = b.planes.map((q) => ({ normal: [q[0], q[1], q[2]], dist: q[3] }));
  const staticSet = [...brushes];
  for (const mv of moverList) if (mv.staticFallback) staticSet.push(...allBrushes.slice(mv.brushes[0], mv.brushes[0] + mv.brushes[1]));
  // teleporter exits out of the floor (see liftClear)
  if (teleports.length) {
    const cw = new CollisionWorld(staticSet);
    for (const tp of teleports) tp.dest = liftClear(cw, tp.dest);
  }
  // the render mesh in visibility chunks
  const vb = buildVisibility(bsp, mb.positions, mb.colors, mb.mats, mb.triSurf, mb.vertAnims, mb.fullColors);
  meta.vis = vb.vis;
  if (mb.anims.length) meta.anims = mb.anims;
  // the baked light grid that lights players and items (see convertLightGrid)
  const lightGrid = convertLightGrid(bsp);
  if (lightGrid) meta.lightGrid = lightGrid.info;
  return {
    meta,
    brushes: staticSet, // static collision
    allBrushes, // the whole brush table (what the BWM stores)
    tree: vb.tree,
    lightGrid: lightGrid ? lightGrid.data : null,
    mesh: meshArrays(mb, vb, portalArrays),
  };
}
