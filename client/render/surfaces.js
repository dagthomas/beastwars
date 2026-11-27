// What's underfoot: the material of the floor below a point, for footstep
// sounds. Converted Q3 maps carry a material id per triangle (server/bsp.js
// MAT); the floor-facing ones go into a 2D grid so a lookup only tests the
// few triangles around the point.
import { MAT } from './materials.js';

const CELL = 128;
const FEET = 24; // origin to the soles (PLAYER_MINS z)

// material id -> footstep sound (audio.js s_step)
const STEP = {
  [MAT.grate]: 'grate', [MAT.metal]: 'metal', [MAT.support]: 'metal', [MAT.brushed]: 'metal', [MAT.plate]: 'metal', [MAT.team]: 'metal',
  [MAT.wood]: 'wood', [MAT.crate]: 'wood',
  [MAT.sand]: 'sand', [MAT.snow]: 'snow', [MAT.ice]: 'ice', [MAT.tile]: 'tile', [MAT.skin]: 'flesh',
  [MAT.water]: 'splash', [MAT.slime]: 'splash',
};

export class SurfaceLookup {
  constructor(map) {
    this.map = map;
    this.grid = null;
    const m = map.mesh;
    if (!m?.positions || !m.mats) return;
    const p = m.positions, mats = m.mats;
    this.tris = [];
    this.grid = new Map();
    for (let v = 0; v + 8 < p.length; v += 9) {
      const ax = p[v], ay = p[v + 1], az = p[v + 2], bx = p[v + 3], by = p[v + 4], bz = p[v + 5], cx = p[v + 6], cy = p[v + 7], cz = p[v + 8];
      // floor-facing only (normal z > 0.6)
      const ux = bx - ax, uy = by - ay, uz = bz - az, wx = cx - ax, wy = cy - ay, wz = cz - az;
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const len = Math.hypot(nx, ny, nz);
      if (!len || Math.abs(nz) / len < 0.6) continue;
      const i = this.tris.length;
      this.tris.push([ax, ay, az, bx, by, bz, cx, cy, cz, mats[v / 3] & 127]); // (without the curved-patch flag)
      const x0 = Math.floor(Math.min(ax, bx, cx) / CELL), x1 = Math.floor(Math.max(ax, bx, cx) / CELL);
      const y0 = Math.floor(Math.min(ay, by, cy) / CELL), y1 = Math.floor(Math.max(ay, by, cy) / CELL);
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
        const k = x * 73856093 ^ y * 19349663;
        const list = this.grid.get(k);
        if (list) list.push(i); else this.grid.set(k, [i]);
      }
    }
  }

  // the material id of the floor just under an origin (null: none found)
  materialAt(o) {
    const feet = o[2] - FEET;
    if (!this.grid) return null;
    const list = this.grid.get(Math.floor(o[0] / CELL) * 73856093 ^ Math.floor(o[1] / CELL) * 19349663);
    if (!list) return null;
    let best = null, bz = -Infinity;
    for (const i of list) {
      const t = this.tris[i];
      // barycentric in xy, then the height of the triangle there
      const d = (t[4] - t[7]) * (t[0] - t[6]) + (t[6] - t[3]) * (t[1] - t[7]);
      if (!d) continue;
      const l1 = ((t[4] - t[7]) * (o[0] - t[6]) + (t[6] - t[3]) * (o[1] - t[7])) / d;
      const l2 = ((t[7] - t[1]) * (o[0] - t[6]) + (t[0] - t[6]) * (o[1] - t[7])) / d;
      const l3 = 1 - l1 - l2;
      if (l1 < -0.01 || l2 < -0.01 || l3 < -0.01) continue;
      const z = l1 * t[2] + l2 * t[5] + l3 * t[8];
      if (z <= feet + 6 && z >= feet - 40 && z > bz) { bz = z; best = t[9]; }
    }
    return best;
  }

  // the footstep sound for an origin
  stepAt(o) {
    const m = this.materialAt(o);
    return m == null ? 'stone' : STEP[m] || 'stone';
  }
}
