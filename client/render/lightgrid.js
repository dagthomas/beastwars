// Quake 3's baked light grid (the BSP's lightgrid lump, converted by
// server/bsp.js convertLightGrid): ambient and directed light, and where the
// directed light comes from, every `size` units over the map. Sampled like
// ioquake3's R_SetupEntityLightingGrid: the 8 cells around a point blend
// trilinearly, cells inside walls (all-zero light) are skipped and the rest
// renormalised. No three.js here (the solo-play worker loads maps too);
// render/gridlight.js turns samples into lighting.
//
// Ported from the Quake III Arena source code, Copyright (C) 1999-2005 Id
// Software, Inc., and changed for Beastwars. GPL-2.0-or-later: see LICENSE
// and NOTICE.md.

// ioq3 R_ColorShiftLightingBytes with r_mapOverBrightBits 2 and no hardware
// gamma (overbrightBits 0, a windowed game): the bytes are shifted up two
// bits, then scaled back so the brightest channel is at most 255. So values
// are 0..1 where 1 is the texture's own colour.
const SHIFT = 4 / 255;

export class LightGrid {
  // info: { origin, size, dims } (the BWM header's lightGrid);
  // data: Uint8Array, 8 bytes per cell (x fastest, then y, then z)
  constructor(info, data) {
    this.origin = info.origin;
    this.size = info.size;
    this.dims = info.dims;
    const n = this.dims[0] * this.dims[1] * this.dims[2];
    this.n = n;
    // light per cell, shifted and normalised once: ambient rgb, directed rgb
    this.amb = new Float32Array(n * 3);
    this.dirl = new Float32Array(n * 3);
    this.vec = new Float32Array(n * 3); // unit vector towards the light
    this.empty = new Uint8Array(n); // in a wall: skipped when blending
    const TAU = Math.PI * 2;
    const a = [0, 0, 0], d = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const o = i * 8;
      a[0] = data[o]; a[1] = data[o + 1]; a[2] = data[o + 2];
      d[0] = data[o + 3]; d[1] = data[o + 4]; d[2] = data[o + 5];
      this.empty[i] = a[0] + a[1] + a[2] === 0 ? 1 : 0; // ioq3 tests the ambient only
      shift(a, this.amb, i * 3);
      shift(d, this.dirl, i * 3);
      // byte 6: angle from +z (ioq3's "lng"), byte 7: around z ("lat")
      const lng = data[o + 6] / 256 * TAU, lat = data[o + 7] / 256 * TAU;
      this.vec[i * 3] = Math.cos(lat) * Math.sin(lng);
      this.vec[i * 3 + 1] = Math.sin(lat) * Math.sin(lng);
      this.vec[i * 3 + 2] = Math.cos(lng);
    }
  }

  // Light at a point (Q3 world units). Writes into out ({ambient: [r,g,b],
  // directed: [r,g,b], dir: [x,y,z]}, made if not given) and returns it, or
  // null when every surrounding cell is inside a wall.
  sample(pos, out = { ambient: [0, 0, 0], directed: [0, 0, 0], dir: [0, 0, 1] }) {
    const { origin, size, dims } = this;
    const p = [0, 0, 0], f = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const v = (pos[k] - origin[k]) / size[k];
      let c = Math.floor(v);
      f[k] = v - c;
      // off the grid: its edge cell (ioq3 keeps the fraction, which blends
      // in the next cell's light at some random amount)
      if (c < 0) { c = 0; f[k] = 0; } else if (c > dims[k] - 1) { c = dims[k] - 1; f[k] = 0; }
      p[k] = c;
    }
    const step = [1, dims[0], dims[0] * dims[1]];
    const base = p[0] + p[1] * step[1] + p[2] * step[2];
    const A = out.ambient, D = out.directed, V = out.dir;
    A[0] = A[1] = A[2] = D[0] = D[1] = D[2] = V[0] = V[1] = V[2] = 0;
    let total = 0;
    for (let i = 0; i < 8; i++) {
      let w = 1, cell = base, j = 0;
      for (; j < 3; j++) {
        if (i & (1 << j)) {
          if (p[j] + 1 > dims[j] - 1) break; // off the grid's edge
          w *= f[j];
          cell += step[j];
        } else w *= 1 - f[j];
      }
      if (j !== 3 || this.empty[cell]) continue;
      total += w;
      const o = cell * 3;
      for (let k = 0; k < 3; k++) {
        A[k] += w * this.amb[o + k];
        D[k] += w * this.dirl[o + k];
        // (unlike ioq3, directions also weigh by their light, so a dim
        // cell's arbitrary direction can't swing a bright neighbour's)
        V[k] += w * this.vec[o + k] * (this.dirl[o] + this.dirl[o + 1] + this.dirl[o + 2] + 1e-3);
      }
    }
    if (total <= 0) return null;
    // ioq3 only rescales when some weight was lost (0 < total < 0.99)
    if (total < 0.99) for (let k = 0; k < 3; k++) { A[k] /= total; D[k] /= total; }
    const l = Math.hypot(V[0], V[1], V[2]);
    if (l > 1e-6) { V[0] /= l; V[1] /= l; V[2] /= l; } else { V[0] = 0; V[1] = 0; V[2] = 1; }
    return out;
  }
}

function shift(c, out, o) {
  let r = c[0] * SHIFT, g = c[1] * SHIFT, b = c[2] * SHIFT;
  const m = Math.max(r, g, b);
  if (m > 1) { r /= m; g /= m; b /= m; }
  out[o] = r; out[o + 1] = g; out[o + 2] = b;
}
