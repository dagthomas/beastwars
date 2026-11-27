// Loads the Quake 3 map library (server/maplib.js: finds the pk3s, converts
// their BSPs or reads the conversion cache, lays out items, makes the
// browser binaries) on a short-lived thread, then hands the main thread
// only what it keeps: each map's JSON part, each pack's compressed binaries
// and its brush table and PVS as typed arrays (the brush table in a
// SharedArrayBuffer that room threads share). The hundreds of MB of brush
// objects and collision trees the load builds die with this thread, so
// they're never in the main thread's heap (where every GC would walk them).
// maplib.js itself is unchanged, so the conversion cache stays valid.

import { parentPort, workerData } from 'node:worker_threads';
import zlib from 'node:zlib';
import { loadMapLibrary, getAnyMap, packBinary } from './maplib.js';
import { MAP_LIST } from '../shared/maps.js';
import { mapPayload } from './mapstore.js';
import { bwmLayout } from '../shared/bwm.js';

const builtin = MAP_LIST.length;
await loadMapLibrary(workerData.root);

const maps = [];
const packs = new Map(); // name -> { name, tables, bin }
for (const entry of MAP_LIST.slice(builtin)) {
  if (!entry.bsp) continue;
  try {
    const m = getAnyMap(entry.id);
    const pl = mapPayload(m);
    maps.push({ entry, map: pl.map });
    if (packs.has(m.bsp)) continue;
    const bin = packBinary(m.bsp);
    // the PVS (server/vis.js) from the binary: the chunk rows in its header, the tree after the brushes
    const raw = zlib.gunzipSync(bin.gzip);
    const { meta, tree } = bwmLayout(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
    const { name: _n, ...tables } = pl.pack;
    tables.vis = meta.vis?.rows && tree
      ? { meta: meta.vis, nodePlanes: tree.nodePlanes.slice(), nodeChildren: tree.nodeChildren.slice(), leafCluster: tree.leafCluster.slice() }
      : null;
    packs.set(m.bsp, { name: m.bsp, tables, bin });
  } catch (e) {
    console.warn(`map ${entry.id}: ${e.message}`);
  }
}

parentPort.postMessage({
  t: 'maps', maps,
  packs: [...packs.values()].map((p) => ({ name: p.name, tables: p.tables, gzip: p.bin.gzip, br: p.bin.br || null, etag: p.bin.etag })),
});

// brotli copies still being made (maplib compresses them in the background): send each when done
const pending = [...packs.values()].filter((p) => !p.bin.br);
const timer = setInterval(() => {
  for (let i = pending.length - 1; i >= 0; i--) {
    const p = pending[i];
    if (!p.bin.br) continue;
    parentPort.postMessage({ t: 'br', name: p.name, br: p.bin.br });
    pending.splice(i, 1);
  }
  if (!pending.length) { clearInterval(timer); parentPort.close(); }
}, 250);
