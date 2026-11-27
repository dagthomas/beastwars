// Per-vertex data derived from a converted Q3 map's mesh: smoothed baked
// light, vertex normals and the surface-pattern layout. Pure functions with
// no imports, so they also run in a Web Worker (bspderive.worker.js): the
// menu's warm-up (warmup.js) derives the likely next map off the main
// thread, and the WorldView (world.js) picks the result up from
// derivedFor(mesh) instead of computing it (~120 ms on the biggest maps).

// a material id at or above this is a curved patch triangle (materials.js
// MAT_CURVED: the family id + 128), smooth-shaded like `smooth`
const CURVED = 128;

// The cross product of the edges of the triangle whose first corner is at
// P[a], into out: its normal, as long as twice its area
export function faceCross(P, a, out) {
  const b = a + 3, c = a + 6;
  const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
  const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
  out[0] = uy * vz - uz * vy; out[1] = uz * vx - ux * vz; out[2] = ux * vy - uy * vx;
  return out;
}

// that triangle's unit normal, into out
const FN = [0, 0, 0];
function faceNormal(P, a, out) {
  faceCross(P, a, out);
  const l = Math.hypot(out[0], out[1], out[2]) || 1;
  out[0] /= l; out[1] /= l; out[2] /= l;
  return out;
}

// that triangle's plane, rounded: triangles of one flat surface share it
const planeKey = (P, a, nx, ny, nz) => `${Math.round(nx * 20)},${Math.round(ny * 20)},${Math.round(nz * 20)},${Math.round((nx * P[a] + ny * P[a + 1] + nz * P[a + 2]) / 2)}`;

// Baked lighting comes one colour per triangle; neighbouring triangles on
// the same wall differ a little, which shows the triangulation. Every corner
// shared by triangles of one flat surface (same plane) gets their average,
// so light flows across the surface; edges between surfaces stay crisp.
// Works on a copy (the parsed map is cached and shared). Smooth-material
// corners (curved patches, see smoothNormals) average across the whole
// curve instead of one flat facet. SMOOTH: the `smooth` material id (MAT.smooth).
export function smoothColors(P, C, M = null, N = null, SMOOTH = 15) {
  const n = P.length / 3;
  const out = new C.constructor(C.length);
  const keys = new Array(n);
  const acc = new Map();
  for (let v = 0; v + 2 < n; v += 3) {
    const a = v * 3;
    const [nx, ny, nz] = faceNormal(P, a, FN);
    const plane = planeKey(P, a, nx, ny, nz);
    for (let k = 0; k < 3; k++) {
      const i = v + k, o = i * 3;
      const surf = M && N && (M[i] === SMOOTH || M[i] >= CURVED) ? `s${Math.round(N[o] * 10)},${Math.round(N[o + 1] * 10)},${Math.round(N[o + 2] * 10)}` : plane;
      const key = `${Math.round(P[o] * 2)},${Math.round(P[o + 1] * 2)},${Math.round(P[o + 2] * 2)}|${surf}`;
      keys[i] = key;
      let s = acc.get(key);
      if (!s) acc.set(key, (s = [0, 0, 0, 0]));
      s[0] += C[o]; s[1] += C[o + 1]; s[2] += C[o + 2]; s[3]++;
    }
  }
  for (let i = 0; i < n; i++) {
    const s = acc.get(keys[i]), o = i * 3;
    if (!s) { out[o] = C[o]; out[o + 1] = C[o + 1]; out[o + 2] = C[o + 2]; continue; }
    out[o] = s[0] / s[3]; out[o + 1] = s[1] / s[3]; out[o + 2] = s[2] / s[3];
  }
  return out;
}

// Vertex normals for the (non-indexed) world mesh: every triangle keeps its
// flat face normal, except `smooth` ones (curved patches, arches), whose
// corners average the face normals of the smooth triangles meeting there
// that bend less than ~40 degrees away, so a tessellated curve shades as
// one smooth surface while real corners (a box brush) stay crisp.
export function smoothNormals(P, M, SMOOTH = 15) {
  const n = P.length / 3;
  const out = new Float32Array(n * 3);
  const at = new Map(); // corner position -> smooth triangle indices
  const pk = (o) => `${Math.round(P[o] * 2)},${Math.round(P[o + 1] * 2)},${Math.round(P[o + 2] * 2)}`;
  for (let v = 0; v + 2 < n; v += 3) {
    const a = v * 3;
    const [nx, ny, nz] = faceNormal(P, a, FN);
    for (let k = 0; k < 3; k++) { out[a + k * 3] = nx; out[a + k * 3 + 1] = ny; out[a + k * 3 + 2] = nz; }
    if (M[v] !== SMOOTH && M[v] < CURVED) continue;
    for (let k = 0; k < 3; k++) {
      const key = pk(a + k * 3);
      let list = at.get(key);
      if (!list) at.set(key, (list = []));
      list.push(v + k); // the vertex (its triangle's face normal is stored on it)
    }
  }
  if (!at.size) return out;
  const face = out.slice(); // face normals, read while out is rewritten
  const COS = Math.cos((40 * Math.PI) / 180);
  for (const list of at.values()) {
    if (list.length < 2) continue;
    for (const i of list) {
      const fo = i * 3;
      let sx = 0, sy = 0, sz = 0;
      for (const j of list) {
        const wo = j * 3;
        if (face[fo] * face[wo] + face[fo + 1] * face[wo + 1] + face[fo + 2] * face[wo + 2] < COS) continue;
        sx += face[wo]; sy += face[wo + 1]; sz += face[wo + 2];
      }
      const l = Math.hypot(sx, sy, sz);
      if (l) { out[fo] = sx / l; out[fo + 1] = sy / l; out[fo + 2] = sz / l; }
    }
  }
  return out;
}

// Surface patterns (materials.js) are laid out per flat surface: each group
// of coplanar triangles with one material gets the pattern's origin at its
// corner and a scale that fits whole 64-unit modules across it, so brick
// courses and tiles meet the edges instead of breaking there. Returns the
// aFace attribute: (u0, v0, scaleU, scaleV) per vertex, in the same
// projection the shader uses (floors in xy, walls along the wall and up).
// Curved patch triangles get none (zeros): the shader projects them in
// plain world space, continuous from facet to facet.
export function faceLayout(P, M) {
  const n = P.length / 3;
  const out = new Float32Array(n * 4);
  const groups = new Map();
  const tri = new Array(n / 3);
  for (let v = 0; v + 2 < n; v += 3) {
    if (M[v] >= CURVED) continue;
    const a = v * 3;
    const [nx, ny, nz] = faceNormal(P, a, FN);
    const floor = Math.abs(nz) >= 0.7;
    let tx = -ny, ty = nx;
    const tl = Math.hypot(tx, ty) || 1;
    tx /= tl; ty /= tl;
    const key = `${M[v]}|${planeKey(P, a, nx, ny, nz)}`;
    let gr = groups.get(key);
    if (!gr) groups.set(key, (gr = { u0: Infinity, v0: Infinity, u1: -Infinity, v1: -Infinity }));
    for (let k = 0; k < 3; k++) {
      const o = (v + k) * 3;
      const u = floor ? P[o] : P[o] * tx + P[o + 1] * ty, w = floor ? P[o + 1] : P[o + 2];
      if (u < gr.u0) gr.u0 = u; if (u > gr.u1) gr.u1 = u;
      if (w < gr.v0) gr.v0 = w; if (w > gr.v1) gr.v1 = w;
    }
    tri[v / 3] = gr;
  }
  const fit = (len) => {
    if (len < 24) return 1;
    const modules = Math.max(1, Math.round(len / 64));
    return Math.max(0.8, Math.min(1.25, (modules * 64) / len));
  };
  for (const gr of groups.values()) { gr.su = fit(gr.u1 - gr.u0); gr.sv = fit(gr.v1 - gr.v0); }
  for (let v = 0; v + 2 < n; v += 3) {
    const gr = tri[v / 3];
    if (!gr) continue;
    for (let k = 0, o = v * 4; k < 3; k++, o += 4) { out[o] = gr.u0; out[o + 1] = gr.v0; out[o + 2] = gr.su; out[o + 3] = gr.sv; }
  }
  return out;
}

// All three for a mesh ({positions, colors, mats}); colors is the smoothed
// copy (used when the smooth-lighting setting is on)
export function deriveBsp(positions, colors, mats, SMOOTH = 15) {
  const M = mats || new Uint8Array(positions.length / 3);
  const normals = smoothNormals(positions, M, SMOOTH);
  return { normals, colors: smoothColors(positions, colors, M, normals, SMOOTH), faces: faceLayout(positions, M) };
}

// ---- results per parsed mesh, filled by the warm-up's worker (or the
// first WorldView to need them), so the same map is only derived once
const derived = new WeakMap(); // map.mesh -> { normals, colors, faces }
export function derivedFor(mesh) { return (mesh && derived.get(mesh)) || null; }
export function setDerived(mesh, d) { if (mesh && d) derived.set(mesh, d); }

// Derive a mesh in a module worker (bspderive.worker.js). The mesh's own
// arrays stay here: the worker gets copies. Resolves with the result (also
// stored for derivedFor) or null if workers are unavailable / it failed.
let worker = null, seq = 0;
const waiting = new Map();
export function deriveInWorker(mesh, SMOOTH = 15) {
  if (!mesh?.positions) return Promise.resolve(null);
  const have = derived.get(mesh);
  if (have) return Promise.resolve(have);
  if (mesh.deriving) return mesh.deriving;
  const p = new Promise((resolve) => {
    try {
      if (!worker) {
        worker = new Worker(new URL('./bspderive.worker.js', import.meta.url), { type: 'module' });
        worker.onmessage = (e) => { const w = waiting.get(e.data.id); waiting.delete(e.data.id); w?.(e.data.out || null); };
        worker.onerror = () => { for (const w of waiting.values()) w(null); waiting.clear(); worker = null; };
      }
      const id = ++seq;
      waiting.set(id, (out) => {
        if (out) derived.set(mesh, out);
        resolve(out);
      });
      const P = mesh.positions.slice(), C = mesh.colors.slice(), M = mesh.mats ? mesh.mats.slice() : null;
      worker.postMessage({ id, P, C, M, SMOOTH }, [P.buffer, C.buffer, ...(M ? [M.buffer] : [])]);
    } catch {
      resolve(null);
    }
  });
  mesh.deriving = p;
  p.finally(() => { if (mesh.deriving === p) mesh.deriving = null; });
  return p;
}
