// Interest management for protocol v2 snapshots: which players a client is
// sent, and in what order when a snapshot is too big for one datagram.
//
// Culling uses the map's PVS: the same per-cluster rows of visible world
// chunks the client's renderer uses to hide what the camera can't see
// (server/vis.js, client/render/pvs.js). A player out of the viewer's PVS is
// not sent at all (no wallhack data, fewer bytes), unless the client needs
// them anyway:
//   - they're close enough to hear (footsteps, jumps, positional sound;
//     further when both have voice chat on: a voice fades out by 1500)
//   - a teammate (team overlay, markers), or carrying a CTF flag
//   - the viewer is a spectator, or the match is in its intermission
// A player who drops out stays in for KEEP_MS more, so standing on a PVS
// boundary doesn't make them blink in and out. Maps without a PVS (the
// built-in arenas) send everyone.

export const HEAR_DIST = 1200;  // units: footsteps are still audible here
const VOICE_DIST = 1600; // units: voice chat (client/voice.js) is silent past 1500
export const KEEP_MS = 500;     // culled only after this long out of interest
const EYE = 26;

function b64(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// vis: the header's { cell, chunks, rows, clusterRow }; tree: { nodePlanes, nodeChildren, leafCluster }
export class ServerPvs {
  constructor(vis, tree) {
    this.rows = vis.rows.map(b64);
    this.clusterRow = new Uint16Array(b64(vis.clusterRow).buffer);
    this.planes = tree.nodePlanes;
    this.children = tree.nodeChildren;
    this.leafCluster = tree.leafCluster;
    this.cell = vis.cell || 640;
    this.cellChunk = new Map(); // numeric cell key -> chunk index
    vis.chunks.forEach((c, i) => { if (c.length >= 5) this.cellChunk.set(cellKey(c[2], c[3], c[4]), i); });
  }

  clusterAt(p) {
    const P = this.planes, C = this.children;
    let n = 0, guard = 0;
    while (n >= 0 && guard++ < 4096) {
      const o = n * 4;
      const d = P[o] * p[0] + P[o + 1] * p[1] + P[o + 2] * p[2] - P[o + 3];
      n = C[n * 2 + (d >= 0 ? 0 : 1)];
    }
    return n < 0 ? this.leafCluster[-n - 1] : -1;
  }

  // the chunk row a viewer at p sees, or null (outside the map: sees everything)
  rowAt(p) {
    const cl = this.clusterAt(p);
    return cl < 0 || cl >= this.clusterRow.length ? null : this.rows[this.clusterRow[cl]];
  }

  // can a viewer with this row see point p? (a cell with no world chunk counts as visible)
  static sees(pvs, row, p) {
    if (!row) return true;
    const s = pvs.cell;
    const i = pvs.cellChunk.get(cellKey(Math.floor(p[0] / s), Math.floor(p[1] / s), Math.floor(p[2] / s)));
    return i === undefined || !!(row[i >> 3] & (1 << (i & 7)));
  }
}

// cell coordinates (|c| < 2^15) packed into one number
const cellKey = (x, y, z) => ((x + 32768) * 65536 + (y + 32768)) * 65536 + (z + 32768);

// The map's PVS for culling, built once per map object: room threads get
// one per pack (server/mapstore.js), a browser-run room builds it from the
// map it downloaded.
const built = new WeakMap();
export function pvsOf(map) {
  if (!map || typeof map !== 'object') return null;
  if (map.pvs !== undefined) return map.pvs;
  if (built.has(map)) return built.get(map);
  let pvs = null;
  try { pvs = map.vis?.rows && map.tree ? new ServerPvs(map.vis, map.tree) : null; } catch { pvs = null; }
  built.set(map, pvs);
  return pvs;
}

// The players `viewer` is sent, as [{ id, q, pri }] in `out` (q: the
// player's quantized state from shared/netcodec.js, taken from qs by id).
// players: every player in the room sorted by id; ctx: { pvs, all (no
// culling this snapshot), teams (team mode), t }. pri is higher for what
// matters more: nearer, in sight, a teammate or flag carrier.
export function interestFor(viewer, players, qs, ctx, out) {
  let n = 0; // (out's objects are reused from call to call)
  const seen = viewer.netSeen || (viewer.netSeen = new Map()); // id -> last time of interest
  const vo = viewer.o;
  const all = ctx.all || viewer.team === 'spectator';
  const row = !all && ctx.pvs ? ctx.pvs.rowAt([vo[0], vo[1], vo[2] + EYE]) : null;
  for (const q of players) {
    if (q.id === viewer.id) continue;
    const dx = q.o[0] - vo[0], dy = q.o[1] - vo[1], dz = q.o[2] - vo[2];
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const mate = ctx.teams && q.team === viewer.team && q.team !== 'spectator';
    const must = all || mate || !!q.carrying;
    const visible = !ctx.pvs || ServerPvs.sees(ctx.pvs, row, q.o);
    const want = must || visible || dist < (viewer.voice && q.voice ? VOICE_DIST : HEAR_DIST);
    if (want) seen.set(q.id, ctx.t);
    else {
      const last = seen.get(q.id);
      if (last == null || ctx.t - last > KEEP_MS) { seen.delete(q.id); continue; }
    }
    const pri = 2000 / (dist + 200) + (visible ? 4 : 0) + (must ? 8 : 0);
    const e = out[n] || (out[n] = { id: 0, q: null, pri: 0 });
    e.id = q.id; e.q = qs.get(q.id); e.pri = pri;
    n++;
  }
  out.length = n;
  return out;
}
