// Maps for room worker threads (server/rooms.js). The main thread owns the
// Q3 map library (server/maplib.js); a worker gets a map as a payload: the
// arena's JSON part (spawns, items, flags, pads, movers...) plus its pack's
// brush table packed into a SharedArrayBuffer, made once per pack on the
// main thread and posted without copying. The worker rebuilds the brushes
// and the collision BVH once per pack and keeps a few packs in an LRU (the
// ones its rooms are playing on are never dropped).

import { CollisionWorld } from '../shared/collision.js';
import { ServerPvs } from '../shared/interest.js';
import { brushesFromTable } from '../shared/bwm.js';

// ------------------------------------------------------------ main thread

const packed = new Map(); // pack name -> { sab, brushes, planes, statics }

// the brush table as typed arrays: per brush [firstPlane, numPlanes,
// contents] (i32) and bounds (f32 x6); planes (f32 x4). Float32 is what
// the disk cache (BWM1) stores, so cached maps come back bit-identical.
function packBrushes(all, statics) {
  let np = 0;
  for (const b of all) np += b.planes.length;
  const nb = all.length;
  const index = new Map(all.map((b, i) => [b, i]));
  const st = statics.map((b) => index.get(b));
  const bytes = nb * 12 + np * 16 + nb * 24 + st.length * 4;
  const sab = new SharedArrayBuffer(bytes);
  const { table, planes, bounds, statIdx } = packViews(sab, nb, np, st.length);
  let q = 0;
  all.forEach((b, i) => {
    table[i * 3] = q / 4; table[i * 3 + 1] = b.planes.length; table[i * 3 + 2] = b.contents;
    for (const p of b.planes) { planes[q++] = p.normal[0]; planes[q++] = p.normal[1]; planes[q++] = p.normal[2]; planes[q++] = p.dist; }
    for (let k = 0; k < 3; k++) { bounds[i * 6 + k] = b.min[k]; bounds[i * 6 + 3 + k] = b.max[k]; }
  });
  st.forEach((v, i) => { statIdx[i] = v ?? -1; });
  return { sab, brushes: nb, planes: np, statics: st.length };
}

// the pack's typed views: brush table, planes, bounds, then the static brushes' indices
function packViews(sab, nb, np, ns) {
  return {
    table: new Int32Array(sab, 0, nb * 3),
    planes: new Float32Array(sab, nb * 12, np * 4),
    bounds: new Float32Array(sab, nb * 12 + np * 16, nb * 6),
    statIdx: new Int32Array(sab, nb * 12 + np * 16 + nb * 24, ns),
  };
}

// What a worker needs to play `id` (a map object from the map library).
// Built-in maps (no .bsp) need nothing: workers have them. A map from the
// main thread's library (server/maplibrary.js) brings its pack's tables
// ready made (`tables`, with the PVS in `vis`); otherwise they're packed
// from its brush objects.
export function mapPayload(map) {
  if (!map?.bsp) return null;
  let pack = packed.get(map.bsp);
  if (!pack) {
    pack = map.tables || packBrushes(map.allBrushes || map.brushes, map.brushes);
    packed.set(map.bsp, pack);
  }
  // (only its own enumerable data: the library's lazy brush getters stay behind)
  const rest = { ...map };
  delete rest.brushes; delete rest.allBrushes; delete rest.world; delete rest.pvs; delete rest.tables;
  return { map: rest, pack: { name: map.bsp, ...pack } };
}

// ------------------------------------------------------------ worker

export function unpackBrushes(pack) {
  const { sab, brushes: nb, planes: np, statics: ns } = pack;
  const { table, planes, bounds, statIdx } = packViews(sab, nb, np, ns);
  const all = brushesFromTable(table, planes, bounds, nb);
  const statics = Array.from(statIdx, (i) => all[i]).filter(Boolean);
  return { allBrushes: all, brushes: statics, world: new CollisionWorld(statics), pvs: packPvs(pack) };
}

// the pack's visibility (who can see whom, for snapshot culling), if it has one
function packPvs(pack) {
  const v = pack.vis;
  return v?.meta?.rows && v.nodePlanes ? new ServerPvs(v.meta, v) : null;
}

// A worker's maps: packs rebuilt from payloads, an LRU of `keep` packs on
// top of the ones in use (inUse(name) says whether a room plays on it).
export class MapStore {
  constructor({ keep = 3, inUse = () => false } = {}) {
    this.keep = keep;
    this.inUse = inUse;
    this.packs = new Map(); // name -> { allBrushes, brushes, world, maps: Map id -> map }, oldest first
    this.buildMs = 0;
  }

  has(id) {
    for (const p of this.packs.values()) if (p.maps.has(id)) return true;
    return false;
  }

  get(id) {
    for (const [name, p] of this.packs) {
      const m = p.maps.get(id);
      if (m) { this.packs.delete(name); this.packs.set(name, p); return m; } // most recently used
    }
    return null;
  }

  add(payload) {
    if (!payload) return null;
    const { map, pack } = payload;
    let p = this.packs.get(pack.name);
    if (!p) {
      const t = performance.now();
      p = { ...unpackBrushes(pack), maps: new Map() };
      this.buildMs = performance.now() - t;
      this.packs.set(pack.name, p);
    }
    let m = p.maps.get(map.id);
    if (!m) {
      // one object per map id: the bots' nav graph is cached per map object
      m = { ...map, brushes: p.brushes, allBrushes: p.allBrushes, world: p.world, pvs: p.pvs };
      p.maps.set(map.id, m);
    }
    this.trim();
    return m;
  }

  trim() {
    let idle = [...this.packs.keys()].filter((n) => !this.inUse(n));
    while (idle.length > this.keep) this.packs.delete(idle.shift());
  }
}
