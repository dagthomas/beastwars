// Loads maps for the client: built-in maps directly, converted Quake 3
// maps ("bsp:<pack>:<arena>") from the server's binary format.
import { getMap } from '/shared/maps.js';
import { CollisionWorld } from '/shared/collision.js';
import { parseBwm } from '/shared/bwm.js';
import { LightGrid } from './render/lightgrid.js';

// pack -> Promise<{meta, brushes, mesh}>, the most recently used last. A
// parsed pack (mesh, brushes, collision tree) is tens of MB: only the last
// few are kept (the match's, the create form's warm-up, one more), so
// rejoining or warming the same arena stays instant while a long session
// of map changes doesn't keep every arena it ever saw.
const packCache = new Map();
const KEEP_PACKS = 3;
function remember(pack, p) {
  packCache.delete(pack);
  packCache.set(pack, p);
  while (packCache.size > KEEP_PACKS) packCache.delete(packCache.keys().next().value);
}

async function loadPack(pack, onProgress) {
  const hit = packCache.get(pack);
  if (hit) { remember(pack, hit); return hit; }
  const p = (async () => {
    // a background prefetch already has (or is getting) the bytes
    const early = prefetched.get(pack);
    if (early) {
      prefetched.delete(pack);
      const buf = await early.catch(() => null);
      if (buf) return parsePack(buf);
    }
    const res = await fetch(`/bspdata/${encodeURIComponent(pack)}.bwm`);
    if (!res.ok) throw new Error(`map download failed (${res.status})`);
    // stream so we can show progress (the body is gzip-decoded by the browser)
    const reader = res.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      onProgress?.(got);
    }
    const buf = new Uint8Array(got);
    let o = 0;
    for (const c of chunks) { buf.set(c, o); o += c.length; }
    return parsePack(buf.buffer);
  })();
  remember(pack, p);
  p.catch(() => { if (packCache.get(pack) === p) packCache.delete(pack); });
  return p;
}

function parsePack(ab) {
  const parsed = parseBwm(ab);
  return { ...parsed, world: new CollisionWorld(parsed.brushes) };
}

// Download a pack's bytes in the background (menu idle time) so starting a
// match on it later is served from the HTTP cache. Only the transfer is
// done here; parsing waits until the map is actually played.
const prefetched = new Map(); // pack -> Promise<ArrayBuffer>
export function prefetchMaps(list) {
  const packs = [...new Set(list.filter((m) => m.id.startsWith('bsp:')).map((m) => m.id.split(':')[1]))];
  let chain = Promise.resolve();
  for (const pack of packs) {
    if (prefetched.has(pack) || packCache.has(pack)) continue;
    // one at a time, so the first pack finishes as early as possible
    const p = chain.then(async () => {
      const res = await fetch(`/bspdata/${encodeURIComponent(pack)}.bwm`);
      if (!res.ok) throw new Error(`map download failed (${res.status})`);
      return res.arrayBuffer();
    });
    p.catch(() => prefetched.delete(pack));
    prefetched.set(pack, p);
    chain = p.catch(() => {});
  }
  return chain;
}

// Returns a map object for the client (same shape as built-in maps, plus
// `mesh` and `world` for converted Q3 maps).
export async function loadClientMap(id, onProgress) {
  if (!id.startsWith('bsp:')) return getMap(id);
  const [, pack, arena] = id.split(':');
  const data = await loadPack(pack, onProgress);
  const { meta } = data;
  const a = meta.arenas.find((x) => String(x.id ?? 'all') === arena) || meta.arenas[0];
  return {
    id,
    name: a.name,
    bsp: pack,
    brushes: data.brushes,
    world: data.world,
    mesh: data.mesh,
    vis: meta.vis,
    tree: data.tree,
    bounds: meta.bounds,
    items: meta.arenaItems[arena] || [],
    jumppads: meta.jumppads,
    teleports: meta.teleports,
    hurts: meta.hurts,
    glowSprites: meta.glowSprites || [],
    fogVolumes: meta.fogVolumes || [],
    anims: meta.anims || [], // animated shaders (render/fx-world.js); per vertex in mesh.anims / glowAnims
    movers: meta.movers || [], // animated brush models (render/movers.js); triangles in mesh.movers
    // doors, plats and buttons: their brushes (the tail of the table) and triggers (shared/movers.js)
    allBrushes: data.allBrushes, triggers: meta.triggers || [], links: meta.links || [],
    arena: arena === 'all' ? null : arena,
    speakers: meta.speakers || [], // ambient target_speakers (ambience-audio.js)
    spawns: meta.spawns.filter((s) => arena === 'all' || s.arena === arena),
    // Q3's baked light grid: lights players and items (render/lightgrid.js)
    lightGrid: data.lightGrid && meta.lightGrid ? (data.grid ??= new LightGrid(meta.lightGrid, data.lightGrid)) : null,
    theme: {
      sky: 0x9fb4c8, skyTop: 0x2c3e5c, fog: 0x8a94a0, fogNear: 2500, fogFar: 9000,
      sun: 0xfff2dc, ambient: 0xffffff, ground: 0x6a6056, mats: {},
    },
    decor: 'bsp',
  };
}
