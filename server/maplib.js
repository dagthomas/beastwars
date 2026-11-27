// Quake 3 map library: finds .pk3 files, converts their BSPs into
// Beastwars maps (one entry per Rocket Arena arena), generates item
// layouts, and serves a compact gzipped binary for browsers.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Pk3 } from './pk3.js';
import { parseBsp, convertBsp, Q3_ITEMS, itemTiming } from './bsp.js';
import { CollisionWorld, MASK_SHOT, MASK_PLAYERSOLID } from '../shared/collision.js';
import { ITEMS } from '../shared/game.js';
import { MAP_LIST, getMap } from '../shared/maps.js';
import { parseBwm } from '../shared/bwm.js';

// Converted maps are cached on disk (cache/maps, a volume in production):
// the BWM1 binary browsers download, its gzip / brotli copies, and the
// per-arena item layouts inside it. The key hashes the pk3 and the
// converter's own source, so new maps or converter changes reconvert.
let CACHE_DIR = null;
let CONVERTER_HASH = '';
function initCache(root) {
  CACHE_DIR = process.env.BEASTWARS_CACHE || path.join(root, 'cache', 'maps');
  try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch { CACHE_DIR = null; }
  const h = crypto.createHash('sha1');
  for (const f of ['bsp.js', 'shaders.js', 'maplib.js', 'images.js', 'pk3.js', 'vis.js']) {
    try { h.update(fs.readFileSync(new URL(`./${f}`, import.meta.url))); } catch { /* optional */ }
  }
  for (const f of ['game.js', 'q3wave.js']) {
    try { h.update(fs.readFileSync(new URL(`../shared/${f}`, import.meta.url))); } catch { /* optional */ }
  }
  CONVERTER_HASH = h.digest('hex').slice(0, 12);
  pruneCache();
}
// conversions by older converters are never read again: delete them (and
// their .gz / .br copies), or every deploy leaves another copy of every map
function pruneCache() {
  if (!CACHE_DIR) return;
  let n = 0, bytes = 0;
  try {
    for (const f of fs.readdirSync(CACHE_DIR)) {
      const m = /-([0-9a-f]{12})\.bwm(\.gz|\.br)?$/.exec(f);
      if (!m || m[1] === CONVERTER_HASH) continue;
      const file = path.join(CACHE_DIR, f);
      try { bytes += fs.statSync(file).size; fs.unlinkSync(file); n++; } catch { /* in use or gone */ }
    }
  } catch { return; }
  if (n) console.log(`Map cache: removed ${n} stale file(s), ${(bytes / 1048576).toFixed(0)} MB`);
}
const fileHash = new Map();
function pk3Hash(file) {
  if (!fileHash.has(file)) fileHash.set(file, crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 12));
  return fileHash.get(file);
}
function cachePath(pak, packName) {
  if (!CACHE_DIR) return null;
  return path.join(CACHE_DIR, `${packName}-${pk3Hash(pak.file)}-${CONVERTER_HASH}.bwm`);
}

const packs = new Map(); // pack name -> { converted, world, arenaMaps: Map, binary }
const mapIndex = new Map(); // map id -> { pack, arena }

export function mapDirs(root) {
  const dirs = [path.join(root, 'maps')];
  if (process.env.BEASTWARS_MAPS) dirs.push(...process.env.BEASTWARS_MAPS.split(path.delimiter));
  return dirs.filter((d) => fs.existsSync(d));
}

// Async: yields between maps so the HTTP server answers while it loads
// (maps show up in the list as they finish).
export async function loadMapLibrary(root) {
  initCache(root);
  const pk3s = [];
  for (const d of mapDirs(root)) {
    for (const f of fs.readdirSync(d)) if (/\.pk3$/i.test(f)) pk3s.push(path.join(d, f));
  }
  // every pk3 is searched for textures (e.g. drop Q3's pak0.pk3 in for base textures)
  const paks = [];
  for (const f of pk3s) {
    try { paks.push(new Pk3(f)); } catch (e) { console.warn(`skipping ${f}: ${e.message}`); }
  }
  for (const pak of paks) {
    // big packs (Q3's pak0, the CPMA map pack) only contribute the maps
    // listed for them in map-credits.json
    const only = CREDITS._include?.[path.basename(pak.file, '.pk3').toLowerCase()];
    for (const bspName of pak.list('maps/', '.bsp')) {
      const packName = path.basename(bspName, '.bsp').toLowerCase();
      if (packs.has(packName)) continue;
      if (Array.isArray(only) && !only.includes(packName)) continue;
      try {
        const t = performance.now();
        const cp = cachePath(pak, packName);
        let converted, cached = null;
        if (cp && fs.existsSync(cp)) {
          // straight from the cache: no conversion, items already laid out
          const raw = fs.readFileSync(cp);
          const parsed = parseBwm(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
          converted = parsed;
          cached = { raw, items: parsed.meta.arenaItems || {} };
        } else {
          const bsp = parseBsp(pak.read(bspName));
          converted = convertBsp(bsp, [pak, ...paks.filter((p) => p !== pak)], { name: packName });
        }
        const world = new CollisionWorld(converted.brushes);
        const entry = { name: packName, converted, world, arenaMaps: new Map(), binary: null, cached, cachePath: cp };
        packs.set(packName, entry);
        for (const arena of converted.meta.arenas) {
          const id = `bsp:${packName}:${arena.id ?? 'all'}`;
          mapIndex.set(id, { pack: packName, arena: arena.id });
          MAP_LIST.push({ id, bsp: true, ...creditFor(packName, arena, converted.meta.arenas.length > 1) });
        }
        console.log(`${cached ? 'Cached' : 'Converted'} Q3 map ${packName}: ${converted.meta.arenas.length} arena(s), ` +
          `${converted.brushes.length} brushes, ${converted.mesh.positions.length / 9} triangles ` +
          `in ${Math.round(performance.now() - t)} ms`);
        packBinary(packName);
      } catch (e) {
        console.warn(`failed to load ${bspName} from ${pak.file}: ${e.message}`);
      }
      await new Promise((r) => setImmediate(r));
    }
  }
  loadLayouts(root);
}

// ------------------------------------------------------------ CPMA layouts
// Alternative item layouts (CPMA's maps/*.map entity files, copied into
// <maps dir>/layouts by scripts/import-cpma-layouts.js from your own CPMA
// install; they aren't ours to ship, so none are in the repo).
// Each one for a BSP we host becomes its own map: same arena, its items,
// spawns and flags.
function loadLayouts(root) {
  const dirs = mapDirs(root).map((d) => path.join(d, 'layouts'));
  for (const d of dirs) {
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d)) {
      if (!/\.map$/i.test(f)) continue;
      try {
        const text = fs.readFileSync(path.join(d, f), 'latin1');
        const bsp = /^\s*\/\/\s*"([^"]+)"/.exec(text)?.[1]?.toLowerCase();
        const pack = bsp && packs.get(bsp);
        if (!pack || pack.converted.meta.arenas.length !== 1) continue;
        const layout = path.basename(f, '.map').toLowerCase();
        const id = `bsp:${bsp}:all:${layout}`;
        if (mapIndex.has(id)) continue;
        const parsed = parseLayout(text);
        if (parsed.items.length < 5) continue;
        mapIndex.set(id, { pack: bsp, arena: null, layout: parsed });
        const base = creditFor(bsp, pack.converted.meta.arenas[0], false);
        MAP_LIST.push({ id, bsp: true, ...base, name: `${base.name} (${layout} layout)`, layout });
        console.log(`CPMA layout ${layout} for ${bsp}: ${parsed.items.length} items, ${parsed.spawns.length} spawns`);
      } catch (e) {
        console.warn(`layout ${f}: ${e.message}`);
      }
    }
  }
}

// entities of a .map file: items, spawns and CTF flags (same offsets as bsp.js)
function parseLayout(text) {
  const items = [], spawns = [], flags = {};
  const vec = (s) => (s || '0 0 0').trim().split(/\s+/).map(Number);
  let depth = 0, ent = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    if (!line) continue;
    if (line === '{') { if (++depth === 1) ent = {}; continue; }
    if (line === '}') {
      if (--depth === 0 && ent) {
        const cls = ent.classname;
        if (Q3_ITEMS[cls] && ITEMS[Q3_ITEMS[cls]]) { const o = vec(ent.origin); items.push({ type: Q3_ITEMS[cls], origin: [o[0], o[1], o[2] + 8], ...itemTiming(ent) }); }
        else if (cls === 'info_player_deathmatch' || cls === 'info_player_start') { const o = vec(ent.origin); spawns.push({ origin: [o[0], o[1], o[2] + 9], yaw: Number(ent.angle || 0), arena: null }); }
        else if (/^team_CTF_(red|blue)(spawn|player)$/.test(cls || '')) { const o = vec(ent.origin); spawns.push({ origin: [o[0], o[1], o[2] + 9], yaw: Number(ent.angle || 0), arena: null, team: cls.includes('red') ? 'red' : 'blue' }); }
        else if (cls === 'team_CTF_redflag' || cls === 'team_CTF_blueflag') { const o = vec(ent.origin); flags[cls.includes('red') ? 'red' : 'blue'] = [o[0], o[1], o[2] + 8]; }
        ent = null;
      }
      continue;
    }
    const kv = /^"([^"]*)"\s+"([^"]*)"$/.exec(line);
    if (kv && depth === 1 && ent) ent[kv[1]] = kv[2];
  }
  return { items, spawns, flags: flags.red && flags.blue ? flags : null };
}

// Map object used by the server room (same shape as built-in maps).
export function getAnyMap(id) {
  const ref = mapIndex.get(id);
  if (!ref) return getMap(id);
  const pack = packs.get(ref.pack);
  if (pack.arenaMaps.has(id)) return pack.arenaMaps.get(id);
  const meta = pack.converted.meta;
  const arenaName = MAP_LIST.find((m) => m.id === id)?.name ?? meta.arenas.find((a) => a.id === ref.arena)?.name ?? ref.pack;
  let spawns = meta.spawns.filter((s) => ref.arena == null || s.arena === ref.arena);
  let items;
  if (ref.layout) {
    // a CPMA layout: its own items (and spawns / flags when it has them)
    items = ref.layout.items;
    if (ref.layout.spawns.length >= 2) spawns = ref.layout.spawns;
  } else items = pack.cached?.items[ref.arena ?? 'all'] || arenaItems(pack, spawns, ref.arena);
  const map = {
    id, name: arenaName, bsp: ref.pack, arena: ref.arena,
    brushes: pack.converted.brushes, world: pack.world,
    spawns, items,
    flags: ref.layout?.flags || meta.flags || null,
    jumppads: meta.jumppads, teleports: meta.teleports, hurts: meta.hurts,
    // doors, plats, buttons and what triggers them (shared/movers.js)
    movers: meta.movers || [], allBrushes: pack.converted.allBrushes, triggers: meta.triggers || [], links: meta.links || [],
  };
  pack.arenaMaps.set(id, map);
  return map;
}

// Binary for the browser: header JSON (meta + per-arena items) then
// positions (f32), colours (u8, padded), brush planes (f32) and brush
// table (i32 firstPlane, numPlanes, contents) + bounds (f32 x6).
export function packBinary(packName) {
  const pack = packs.get(packName);
  if (!pack) return null;
  if (pack.binary) return pack.binary;
  if (pack.cached) return (pack.binary = binaryFromRaw(pack, pack.cached.raw));
  const { meta, brushes: staticBrushes, allBrushes, mesh, tree, lightGrid } = pack.converted;
  // the whole brush table: the world's, then each mover's (meta.movers[i].brushes)
  const brushes = allBrushes || staticBrushes;
  // make sure every arena's items exist
  const arenaItemsById = {};
  for (const a of meta.arenas) {
    const id = `bsp:${packName}:${a.id ?? 'all'}`;
    arenaItemsById[a.id ?? 'all'] = getAnyMap(id).items;
  }
  let nPlanes = 0;
  for (const b of brushes) nPlanes += b.planes.length;
  const header = Buffer.from(JSON.stringify({
    ...meta, arenaItems: arenaItemsById, counts: binaryCounts(mesh, brushes, nPlanes, tree, lightGrid),
  }));
  const out = writeBinary(header, meshSections(mesh), brushes, nPlanes, tailSections(mesh, tree, lightGrid));
  if (pack.cachePath) { try { fs.writeFileSync(pack.cachePath, out); } catch (e) { console.warn(`map cache: ${e.message}`); } }
  return (pack.binary = binaryFromRaw(pack, out));
}

// a typed array's element count / per (0 when it's absent)
const per = (a, n) => (a?.length || 0) / n;

// the header's counts: how much of each section follows (shared/bwm.js)
function binaryCounts(mesh, brushes, nPlanes, tree, lightGrid) {
  return {
    verts: per(mesh.positions, 3), glowVerts: per(mesh.glowPositions, 3), portalVerts: per(mesh.portalPositions, 3),
    flameVerts: per(mesh.flamePositions, 3),
    brushes: brushes.length, planes: nPlanes,
    visNodes: per(tree?.nodeChildren, 2), visLeafs: per(tree?.leafCluster, 1),
    moverVerts: per(mesh.moverPositions, 3),
    lightGrid: per(lightGrid, 8), // cells
    // animated shaders (meta.anims): u8 per world / glow vertex
    animVerts: per(mesh.anims, 1), glowAnimVerts: per(mesh.glowAnims, 1),
    // additive effect surfaces (light beams): positions f32, colours u8
    additiveVerts: per(mesh.additivePositions, 3),
    // procedural light fixtures (per glow vertex: f32 x4, u8 x4) and
    // beams (per additive vertex: f32 x4)
    glowFixVerts: per(mesh.glowFixUVs, 4), additiveFxVerts: per(mesh.additiveFx, 4),
    // r_fullbright colours (u8 RGB per world / mover vertex)
    fullVerts: per(mesh.fullColors, 3), moverFullVerts: per(mesh.moverFullColors, 3),
  };
}

const pad4 = (n) => (n + 3) & ~3;

// The typed arrays before the brush table, in order: [array, padded to 4
// bytes]. Absent or empty ones take no space.
function meshSections(mesh) {
  return [
    [mesh.positions], [mesh.colors, true], [mesh.glowPositions], [mesh.glowColors, true],
    [mesh.portalPositions], [mesh.portalUVs],
    [mesh.flamePositions], [mesh.flameUVs],
    [mesh.mats, true],
  ];
}

// ... and after it
function tailSections(mesh, tree, lightGrid) {
  const out = [];
  if (tree) out.push([tree.nodePlanes, true], [tree.nodeChildren, true], [tree.leafCluster, true]);
  // animated movers (meta.movers): positions f32, colours u8, materials u8
  if (mesh.moverPositions?.length) out.push([mesh.moverPositions, true], [mesh.moverColors, true], [mesh.moverMats, true]);
  // the light grid (meta.lightGrid): 8 bytes per cell, as in the BSP
  if (lightGrid?.length) out.push([lightGrid, true]);
  out.push(
    // per-vertex anim indices (meta.anims index + 1): world mesh, then glow
    [mesh.anims, true], [mesh.glowAnims, true],
    // additive effect surfaces (light beams): positions f32, colours u8
    [mesh.additivePositions, true], [mesh.additiveColors, true],
    // procedural light fixtures, then beams (see shared/bwm.js)
    [mesh.glowFixUVs], [mesh.glowFix], [mesh.additiveFx],
    // r_fullbright colours: world, then movers (u8 RGB, padded)
    [mesh.fullColors, true], [mesh.moverFullColors, true],
  );
  return out;
}

const sectionBytes = (sections) => sections.reduce((n, [a, pad]) => n + (a?.byteLength ? (pad ? pad4(a.byteLength) : a.byteLength) : 0), 0);

// copies the sections into out from offset o; returns the offset after them
function writeSections(out, o, sections) {
  for (const [a, pad] of sections) {
    if (!a?.byteLength) continue;
    Buffer.from(a.buffer, a.byteOffset, a.byteLength).copy(out, o);
    o += pad ? pad4(a.byteLength) : a.byteLength;
  }
  return o;
}

// the brush table at offset o: planes, then (firstPlane, numPlanes, contents), then bounds
function writeBrushTable(out, o, brushes) {
  for (const b of brushes) for (const p of b.planes) {
    out.writeFloatLE(p.normal[0], o); out.writeFloatLE(p.normal[1], o + 4); out.writeFloatLE(p.normal[2], o + 8); out.writeFloatLE(p.dist, o + 12); o += 16;
  }
  let first = 0;
  for (const b of brushes) { out.writeInt32LE(first, o); out.writeInt32LE(b.planes.length, o + 4); out.writeInt32LE(b.contents, o + 8); o += 12; first += b.planes.length; }
  for (const b of brushes) { for (let k = 0; k < 3; k++) { out.writeFloatLE(b.min[k], o + k * 4); out.writeFloatLE(b.max[k], o + 12 + k * 4); } o += 24; }
  return o;
}

// BWM1: magic, header length, the header (padded), the mesh sections, the brush table, the rest
function writeBinary(header, head, brushes, nPlanes, tail) {
  const size = 8 + pad4(header.length) + sectionBytes(head) + nPlanes * 16 + brushes.length * 12 + brushes.length * 24 + sectionBytes(tail);
  const out = Buffer.alloc(size);
  out.write('BWM1', 0, 'latin1');
  out.writeUInt32LE(header.length, 4);
  header.copy(out, 8);
  const o = writeBrushTable(out, writeSections(out, 8 + pad4(header.length), head), brushes);
  writeSections(out, o, tail);
  return out;
}

// gzip (cached on disk) right away; the much smaller brotli copy (quality
// 11 takes a while) comes from the cache or is made in the background
function binaryFromRaw(pack, raw) {
  const cp = pack.cachePath;
  const read = (f) => { try { return fs.readFileSync(f); } catch { return null; } };
  let gzip = cp && read(cp + '.gz');
  if (!gzip) { gzip = zlib.gzipSync(raw, { level: 9 }); if (cp) try { fs.writeFileSync(cp + '.gz', gzip); } catch { /* read-only */ } }
  const bin = { gzip, br: cp && read(cp + '.br'), etag: `"${crypto.createHash('sha1').update(raw).digest('base64url').slice(0, 20)}"` };
  if (!bin.br) {
    zlib.brotliCompress(raw, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length },
    }, (err, br) => {
      if (err) return;
      bin.br = br;
      if (cp) try { fs.writeFileSync(cp + '.br', br); } catch { /* read-only */ }
    });
  }
  return bin;
}

// ------------------------------------------------------------ item layout

// Use the map's own items when an arena has a real layout, else generate
// one: sample walkable floor points that can be seen from the arena's
// spawns, then spread items out with farthest-point sampling.
function arenaItems(pack, spawns, arena) {
  const meta = pack.converted.meta;
  const world = pack.world;
  const known = meta.items.filter((it) => ITEMS[it.type]);
  // assign the map's items to this arena if they are visible from its spawns
  const mine = known.filter((it) => spawns.some((s) => near(s.origin, it.origin, 1600) && visible(world, eye(s.origin), it.origin)));
  if (mine.filter((it) => it.type !== 'armor_shard').length >= 5 || (arena == null && known.length >= 5)) {
    return (arena == null ? known : mine).map(({ type, origin, wait, random }) => ({ type, origin, wait, random }));
  }
  return generateItems(world, spawns, meta);
}

const eye = (o) => [o[0], o[1], o[2] + 26];
const near = (a, b, d) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < d;
function visible(world, a, b) {
  return world.trace(a, b, undefined, undefined, null, -1, MASK_SHOT).fraction === 1;
}

function generateItems(world, spawns, meta) {
  if (!spawns.length) return [];
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const s of spawns) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], s.origin[k]); max[k] = Math.max(max[k], s.origin[k]); }
  const pad = 900;
  const top = max[2] + 700, bottom = min[2] - 500;
  const MINS = [-15, -15, -24], MAXS = [15, 15, 32];

  // 1. candidate floor points on a grid, several floors per column
  const cands = [];
  // keep the grid to ~3000 columns however big the arena is
  const w = max[0] - min[0] + pad * 2, h = max[1] - min[1] + pad * 2;
  const step = Math.max(56, Math.ceil(Math.sqrt((w * h) / 3000)));
  // look from at most 10 spawns
  const eyes = spread(spawns.map((s) => s.origin), 10, [spawns[0].origin]).concat([spawns[0].origin]);
  for (let x = min[0] - pad; x <= max[0] + pad; x += step) {
    for (let y = min[1] - pad; y <= max[1] + pad; y += step) {
      let z = top;
      for (let floor = 0; floor < 4 && z > bottom; floor++) {
        const tr = world.trace([x, y, z], [x, y, bottom], undefined, undefined, null, -1, MASK_PLAYERSOLID);
        if (tr.fraction === 1) break;
        const p = tr.endpos;
        if (!tr.startsolid && tr.normal[2] > 0.7) {
          const o = [x, y, p[2] + 24.125];
          if (!world.trace(o, o, MINS, MAXS).startsolid) cands.push([x, y, p[2] + 24]);
        }
        z = p[2] - 72; // look for the next floor below this one
      }
    }
  }
  // 2. keep points that the arena can see (two hops from the spawns)
  const blockers = [...meta.jumppads, ...meta.teleports, ...meta.hurts];
  const inBox = (p, b, m = 48) => p[0] > b.min[0] - m && p[0] < b.max[0] + m && p[1] > b.min[1] - m && p[1] < b.max[1] + m && p[2] > b.min[2] - 64 && p[2] < b.max[2] + 64;
  let seen = cands.filter((c) => eyes.some((o) => near(o, c, 3000) && visible(world, eye(o), [c[0], c[1], c[2] + 8])));
  const hubs = spread(seen, 16, eyes);
  const seenSet = new Set(seen);
  for (const c of cands) {
    if (seenSet.has(c)) continue;
    if (hubs.some((h) => near(h, c, 1400) && visible(world, [h[0], h[1], h[2] + 26], [c[0], c[1], c[2] + 8]))) seen.push(c);
  }
  seen = seen.filter((c) => !blockers.some((b) => inBox(c, b)) && !spawns.some((s) => near(s.origin, c, 96)));
  if (!seen.length) return [];

  // 3. how many items fit: scale with playable area
  const area = seen.length * step * step;
  const budget = Math.max(6, Math.min(30, Math.round(area / 140000)));
  const picks = spread(seen, budget, spawns.map((s) => s.origin));

  // 4. assign types: power items furthest from spawns first
  const order = [
    'weapon_rl', 'powerup_quad', 'armor_red', 'health_mega', 'weapon_rg', 'weapon_lg', 'armor_yellow', 'weapon_pg', 'weapon_sg',
    'weapon_gl', 'ammo_rl', 'health', 'ammo_lg', 'health', 'ammo_rg', 'ammo_sg', 'health_large', 'ammo_pg',
    'health', 'ammo_gl', 'powerup_regen', 'armor_shard', 'armor_shard', 'ammo_mg', 'health', 'powerup_haste', 'armor_shard', 'health_small',
    'ammo_rl', 'health_small', 'ammo_lg', 'armor_shard', 'health',
  ].filter((t) => ITEMS[t]);
  const distToSpawn = (p) => Math.min(...spawns.map((s) => Math.hypot(p[0] - s.origin[0], p[1] - s.origin[1], p[2] - s.origin[2])));
  const ranked = [...picks].sort((a, b) => distToSpawn(b) - distToSpawn(a));
  return ranked.slice(0, order.length).map((p, i) => ({ type: order[i], origin: [p[0], p[1], p[2]] }));
}

// Farthest-point sampling, seeded with points to stay away from.
function spread(points, count, seeds) {
  const chosen = [];
  const d = points.map((p) => Math.min(...seeds.map((s) => Math.hypot(p[0] - s[0], p[1] - s[1], (p[2] - s[2]) * 2))));
  for (let n = 0; n < count && points.length; n++) {
    let best = -1, bi = -1;
    for (let i = 0; i < points.length; i++) if (d[i] > best) { best = d[i]; bi = i; }
    if (bi < 0 || best < 64) break;
    const c = points[bi];
    chosen.push(c);
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const dd = Math.hypot(p[0] - c[0], p[1] - c[1], (p[2] - c[2]) * 2);
      if (dd < d[i]) d[i] = dd;
    }
  }
  return chosen;
}

// Who made each map, from server/map-credits.json (compiled from the
// readmes the authors shipped with their packs)
let CREDITS = {};
try { CREDITS = JSON.parse(fs.readFileSync(new URL('./map-credits.json', import.meta.url), 'utf8')); } catch { /* no credits file */ }
function creditFor(packName, arena, multi) {
  const c = CREDITS[packName] || {};
  const a = (multi && c.arenas && c.arenas[arena.name]) || {};
  const title = a.title || (multi ? arena.name : c.title || c.pack) || arena.name || packName;
  const author = a.author || c.author || c.by || null;
  return {
    name: title,
    pack: c.pack || packName,
    type: c.type || null, // Rocket Arena, Tourney, Team Deathmatch...
    credit: {
      author, contact: a.contact || c.contact || null, uncertain: a.uncertain || null, note: c.note || null,
      pack: c.pack || packName, packAuthor: c.author || c.by || null, year: c.year || null,
      textures: c.textures || null, thanks: c.thanks || null,
      readme: c.readme ? `/credits/${c.readme}` : null,
    },
  };
}

// Build item layouts and browser binaries up front so the first player
// doesn't wait for them.
