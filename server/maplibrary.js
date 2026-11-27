// The main thread's view of the Quake 3 map library. The library is loaded
// on a short-lived thread (server/maplib-worker.js, which runs maplib.js);
// what stays here is small for the garbage collector: each map's JSON part
// (spawns, items, flags, pads, movers...), each pack's gzip / brotli
// binaries for browsers (Buffers, outside the JS heap) and its brush table
// and PVS as typed arrays (the brush table in a SharedArrayBuffer, posted to
// room threads without copying, see server/mapstore.js).
//
// A room on the main thread (BEASTWARS_ROOM_THREADS=0) asks a map for its
// brushes / collision world / PVS: those are rebuilt from the typed arrays
// the first time, once per pack.

import { Worker } from 'node:worker_threads';
import { MAP_LIST, getMap } from '../shared/maps.js';
import { unpackBrushes } from './mapstore.js';

const packs = new Map(); // pack name -> { name, tables, gzip, br, etag, full }
const maps = new Map();  // map id -> map object

const toBuffer = (u8) => (u8 ? Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength) : null);

function full(pack) {
  if (!pack.full) pack.full = unpackBrushes(pack.tables);
  return pack.full;
}

// the map's JSON, plus (not enumerable, so never copied or posted) its
// pack's tables and the lazily rebuilt brushes, world and PVS
function leanMap(map, pack) {
  Object.defineProperties(map, {
    tables: { value: pack.tables },
    brushes: { get: () => full(pack).brushes },
    allBrushes: { get: () => full(pack).allBrushes },
    world: { get: () => full(pack).world },
    pvs: { get: () => full(pack).pvs },
  });
  return map;
}

// Resolves once the maps are listed (brotli copies may follow later).
export function loadMapLibrary(root) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    const w = new Worker(new URL('./maplib-worker.js', import.meta.url), { workerData: { root } });
    w.on('message', (m) => {
      if (m.t === 'maps') {
        for (const p of m.packs) packs.set(p.name, { name: p.name, tables: p.tables, gzip: toBuffer(p.gzip), br: toBuffer(p.br), etag: p.etag, full: null });
        for (const { entry, map } of m.maps) {
          const pack = packs.get(map.bsp);
          if (!pack || maps.has(entry.id)) continue;
          MAP_LIST.push(entry);
          maps.set(entry.id, leanMap(map, pack));
        }
        finish();
      } else if (m.t === 'br') {
        const p = packs.get(m.name);
        if (p) p.br = toBuffer(m.br);
      }
    });
    w.on('error', (e) => { console.warn(`map library: ${e.stack || e.message}`); finish(); });
    w.on('exit', finish);
  });
}

// Map object for a room (same shape as built-in maps).
export function getAnyMap(id) {
  return maps.get(id) || getMap(id);
}

// A pack's binary for browsers: { gzip, br (or null until made), etag }
export function packBinary(name) {
  return packs.get(name) || null;
}
