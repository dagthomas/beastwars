// Procedural low-poly anthropomorphic animals and weapons.
//
// A beast is assembled from interchangeable parts (head, ears, body, legs,
// tail) with three colors and canvas-painted textures (fur pattern, eyes,
// face paint). Models are authored in a local Y-up frame (x forward, y up,
// z right) and wrapped in a container rotated into the game's Z-up world,
// where yaw 0 faces +x like Quake 3.

import * as THREE from 'three';
import './matrices.js'; // (the frame's matrix update skips what's hidden)
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeWeapon, makeGunLod, animateWeapon, mergeStatic, bakeRigid, sharedGeometry, bakeHeld, addHeldGlow } from './weapons.js';
import { GridLight } from './gridlight.js';
import { sanitizeAppearance, beastSize, headTallK } from '/shared/appearance.js';
import { fullSculpt } from '/shared/sculpt.js';
import { addAccessories, updateAccessories } from './accessories.js';
import { PERF } from '../perf.js';
import { patchFur, furUniforms, scaleMaterial } from './coats.js';
import { CardSet, speciesCards } from './cards.js';
import { beastPart, beastHeadRig } from './beastmesh.js';
import { patchSkin, detailMap, skinOf } from './beastskin.js';
import { boxGeo, bevelMaterial, bevelOf, tagAll, BOX_ATTRS } from './bevel.js';

const matCache = new Map();
export function flatMat(color, opts = {}) {
  const key = color + JSON.stringify(opts, (k, v) => (v && v.isTexture ? v.uuid : v));
  if (!matCache.has(key)) {
    matCache.set(key, bevelMaterial(new THREE.MeshLambertMaterial({ color, flatShading: true, ...opts }), 'soft'));
  }
  return matCache.get(key);
}

function mesh(geo, color, opts) {
  const m = new THREE.Mesh(geo, color && color.isMaterial ? color : flatMat(color, opts));
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}
// Sculpted lathes for the trunk and limbs, and crisp plain blocks for the
// detail: stepped snouts and brows, jaws in pieces, blocky teeth, layered
// ears, knuckles and claws. The blocks' edges look rounded in the shader
// (render/bevel.js), not in the geometry. The Fast graphics preset keeps
// the same blocks with the fewest sides on the round parts (PERF.fast is
// read when a model is built).
const boxG = (x, y, z) => boxGeo(x, y, z);
const ico = (r, d = 0) => new THREE.IcosahedronGeometry(r, PERF.fast ? 0 : r >= 2 ? Math.max(1, d) : d);
const cone = (r, h, s = 4) => new THREE.ConeGeometry(r, h, PERF.fast ? Math.min(s, 5) : Math.max(s, s <= 4 ? 7 : Math.round(s * 1.5)));
const cyl = (rt, rb, h, s = 6) => new THREE.CylinderGeometry(rt, rb, h, PERF.fast ? Math.max(4, s) : Math.round(s * 1.6));
function at(obj, x, y, z) { obj.position.set(x, y, z); return obj; }

// Skeleton.update for buildSkin's skeletons: the vertices are stored in the
// bind pose (the beast as built), so each bone's matrix is its world matrix
// times its inverse there (three.js's own, without its per-bone copies)
const _bm = new THREE.Matrix4();
function rigidSkeletonUpdate() {
  const bones = this.bones, inv = this.boneInverses, out = this.boneMatrices;
  for (let i = 0; i < bones.length; i++) out.set(_bm.multiplyMatrices(bones[i].matrixWorld, inv[i]).elements, i * 16);
  if (this.boneTexture) this.boneTexture.needsUpdate = true;
}

// ---- sculpted parts
// A body segment hanging down its local -Y from the joint: a lathe profile
// (radius along the length, t: 0 top .. 1 bottom), squashed to an oval
// (sx front-back, sz side to side), with the belly of the muscle pushed
// forward (push > 0: quads, biceps) or back (push < 0: calves).
function sculptGeo(len, prof, { sx = 1, sz = 1, push = 0, seg = 10 } = {}) {
  // closed at both ends, and ordered bottom -> top so the faces point out
  const full = [[-0.001, 0], ...prof, [1.001, 0]];
  const pts = full.map(([t, r]) => new THREE.Vector2(Math.max(0.02, r), -t * len)).reverse();
  const g = new THREE.LatheGeometry(pts, PERF.fast ? Math.min(seg, 6) : seg);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const t = Math.min(1, Math.max(0, -y / len));
    const r = Math.hypot(pos.getX(i), pos.getZ(i));
    pos.setXYZ(i, pos.getX(i) * sx + push * Math.sin(Math.PI * t) * Math.min(1, r), y, pos.getZ(i) * sz);
  }
  g.computeVertexNormals();
  return g;
}
// the same, running upward from y0 to y1 (torso pieces): prof(y) -> radius
function trunkGeo(y0, y1, radius, { sx = 1, sz = 1, push = null, rings = 9, seg = 12 } = {}) {
  const pts = [new THREE.Vector2(0.02, y0 - 0.01)]; // closed ends
  for (let i = 0; i <= rings; i++) {
    const y = y0 + (y1 - y0) * (i / rings);
    pts.push(new THREE.Vector2(Math.max(0.02, radius(y)), y));
  }
  pts.push(new THREE.Vector2(0.02, y1 + 0.01));
  const g = new THREE.LatheGeometry(pts, PERF.fast ? Math.min(seg, 6) : seg);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i), x = pos.getX(i);
    // pecs / belly: the front pushed out where `push(y)` says
    const fwd = push && x > 0 ? push(y) * (x / Math.max(0.01, radius(y))) : 0;
    pos.setXYZ(i, x * sx + fwd, y, pos.getZ(i) * sz);
  }
  g.computeVertexNormals();
  return g;
}
// a finger / toe block lying along the direction (dx, dy, dz) from its base
function digit(len, r, color, dir) {
  const m = mesh(boxG(r * 1.7, len, r * 1.7), color);
  const d = new THREE.Vector3(...dir).normalize();
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
  m.position.copy(d).multiplyScalar(len / 2);
  return m;
}
// a tube along a path in the XY plane, its radius tapering point by point
// and squashed across (zs): beaks, hooks
function taperTube(pts, radii, zs = 1, sides = 7) {
  const pos = [], idx = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    const tx = b[0] - a[0], ty = b[1] - a[1], tl = Math.hypot(tx, ty) || 1;
    const nx = -ty / tl, ny = tx / tl;
    const s = PERF.fast ? 5 : sides;
    for (let k = 0; k < s; k++) {
      const th = (k / s) * Math.PI * 2;
      const r = radii[i];
      pos.push(pts[i][0] + nx * Math.cos(th) * r, pts[i][1] + ny * Math.cos(th) * r, Math.sin(th) * r * zs);
    }
    if (i < n - 1) for (let k = 0; k < s; k++) {
      const p = i * s + k, q = i * s + (k + 1) % s;
      idx.push(p, q, q + s, p, q + s, p + s);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
const hex = (c) => '#' + c.toString(16).padStart(6, '0');

// Fur shells over blocks: the shells push out along the normals, and a
// block's faces have flat ones, so its shells would split open at every
// edge. Where a block's faces meet, their vertices take the average of the
// face normals (the corner's diagonal): the shells close up round it like
// a rounded box. Small blocks get shorter fur (k, scaled in place), so a
// brow or an ear tip isn't buried in it. Returns the push directions.
function blockFur(geo, k) {
  const pos = geo.attributes.position, nrm = geo.attributes.normal, h = geo.getAttribute('aBoxH'), bi = geo.getAttribute('skinIndex');
  const out = new THREE.Float32BufferAttribute(new Float32Array(nrm.array), 3);
  if (!h) return out;
  const sums = new Map(), keys = new Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const hx = h.getX(i), hy = h.getY(i), hz = h.getZ(i);
    if (!(Math.min(hx, hy, hz) > 0)) continue;
    const mid = hx + hy + hz - Math.min(hx, hy, hz) - Math.max(hx, hy, hz);
    k[i] *= Math.min(1, Math.max(0.15, (mid - 0.3) / 1.2));
    const key = `${bi ? bi.getX(i) : 0}|${pos.getX(i).toFixed(3)}|${pos.getY(i).toFixed(3)}|${pos.getZ(i).toFixed(3)}|${hx}|${hy}|${hz}`;
    keys[i] = key;
    const s = sums.get(key) || [0, 0, 0];
    s[0] += nrm.getX(i); s[1] += nrm.getY(i); s[2] += nrm.getZ(i);
    sums.set(key, s);
  }
  for (let i = 0; i < pos.count; i++) {
    if (!keys[i]) continue;
    const [x, y, z] = sums.get(keys[i]);
    const l = Math.hypot(x, y, z) || 1;
    out.setXYZ(i, x / l, y / l, z / l);
  }
  return out;
}

// ------------------------------------------------------------ textures

// a texture's pixels, read back once (the far body samples them: setBodyLod)
const pixelCache = new WeakMap();
function texPixels(tex) {
  let px = pixelCache.get(tex);
  if (px) return px;
  const img = tex.image, w = img?.width || 1, h = img?.height || 1;
  let g = img?.getContext?.('2d');
  if (!g) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    g = c.getContext('2d');
    if (img) g.drawImage(img, 0, 0);
  }
  px = { w, h, d: g.getImageData(0, 0, w, h).data, srgb: tex.colorSpace === THREE.SRGBColorSpace };
  pixelCache.set(tex, px);
  return px;
}
const CARD_HZ = 120; // feather and tuft sway updates a second (AnimalModel.update)
const _lodC = new THREE.Color(), _lodT = new THREE.Color();

// a texel byte -> the working colour space, as Color.setRGB(..., space) would
let texLut = null;
function texelLut(srgb) {
  if (!texLut) {
    texLut = { srgb: new Float32Array(256), linear: new Float32Array(256) };
    for (let i = 0; i < 256; i++) {
      texLut.srgb[i] = _lodT.setRGB(i / 255, i / 255, i / 255, THREE.SRGBColorSpace).r;
      texLut.linear[i] = _lodT.setRGB(i / 255, i / 255, i / 255, THREE.LinearSRGBColorSpace).r;
    }
  }
  return srgb ? texLut.srgb : texLut.linear;
}

// Per-vertex colours baked from a part's look: base (a Color) times its
// vertex colours (vc) times its texture's pixels (px: texPixels) at the uvs.
// (buildBodyLod, bakeGib: a beast's worth of vertices, so plain arrays)
function bakeVertexColors(n, base, vc, uv, px) {
  const c = new Float32Array(n * 3), r = base.r, g = base.g, b = base.b;
  const vcs = vc && vc.itemSize >= 3 && !vc.normalized && !vc.isInterleavedBufferAttribute ? vc : null;
  const uvs = px && uv && uv.itemSize === 2 && !uv.normalized && !uv.isInterleavedBufferAttribute ? uv : null;
  const va = vcs?.array, vk = vcs?.itemSize, ua = uvs?.array, lut = px ? texelLut(px.srgb) : null;
  for (let i = 0; i < n; i++) {
    let cr = r, cg = g, cb = b;
    if (va) { cr *= va[i * vk]; cg *= va[i * vk + 1]; cb *= va[i * vk + 2]; }
    else if (vc) { cr *= vc.getX(i); cg *= vc.getY(i); cb *= vc.getZ(i); }
    if (px && uv) {
      const x = ua ? ua[i * 2] : uv.getX(i), y = ua ? ua[i * 2 + 1] : uv.getY(i);
      const u = x - Math.floor(x), v = y - Math.floor(y);
      const q = (Math.min(px.h - 1, Math.floor((1 - v) * px.h)) * px.w + Math.min(px.w - 1, Math.floor(u * px.w))) * 4;
      cr *= lut[px.d[q]]; cg *= lut[px.d[q + 1]]; cb *= lut[px.d[q + 2]];
    }
    c[i * 3] = cr; c[i * 3 + 1] = cg; c[i * 3 + 2] = cb;
  }
  return c;
}

// A flying body part: its plain lit meshes (no texture, opaque) become one
// mesh in their materials' colours (textures sampled at the uvs, as
// buildBodyLod; glowing ones brighter), lit as the beast was by `light`
// (GridLight.freeze). One draw instead of one per material; see-through
// parts (the face) are left for bakeRigid.
let gibBase = null;
const gibMats = new WeakMap(); // frozen light -> its copy of gibBase
function bakeGib(piece, light) {
  const plain = [];
  for (const o of piece.children) {
    const m = o.material;
    if (o.isMesh && !o.isSkinnedMesh && !Array.isArray(m) && (m.isMeshLambertMaterial || m.isMeshPhongMaterial || m.isMeshStandardMaterial)
      && !m.transparent && m.visible) plain.push(o);
  }
  if (plain.length < 2) return piece;
  const geos = plain.map((o) => {
    const src = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', src.getAttribute('position').clone());
    if (src.getAttribute('normal')) g.setAttribute('normal', src.getAttribute('normal').clone());
    else g.computeVertexNormals(); // (cards carry none)
    const m = o.material, n = g.attributes.position.count, vc = m.vertexColors && src.getAttribute('color');
    _lodC.copy(m.color);
    // (a gun's glowing parts as bright as they idle: animateWeapon)
    if (m.emissive) _lodC.add(_lodT.copy(m.emissive).multiplyScalar(o.userData.glow ? o.userData.glow * 0.75 : m.emissiveIntensity ?? 1));
    const uv = src.getAttribute('uv'), px = m.map && uv ? texPixels(m.map) : null;
    g.setAttribute('color', new THREE.BufferAttribute(addHeldGlow(bakeVertexColors(n, _lodC, vc || null, uv, px), src), 3)); // (a held gun's merged glows: their own)
    o.updateMatrix();
    return g.applyMatrix4(o.matrix);
  });
  gibBase ??= new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  let mat = light ? gibMats.get(light) : gibBase;
  if (!mat) { mat = light.copy(gibBase, new Map()); gibMats.set(light, mat); }
  const mesh = new THREE.Mesh(mergeGeometries(geos), mat);
  for (const o of plain) o.removeFromParent(); // (their geometry is the model's own)
  piece.add(mesh);
  return piece;
}

const texCache = new Map();
function canvasTex(key, size, draw) {
  if (texCache.has(key)) return texCache.get(key);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d', { willReadFrequently: true }); // (CPU-side: the far body reads it back, texPixels)
  draw(g, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.NearestFilter;
  t.anisotropy = 4;
  texCache.set(key, t);
  return t;
}

// deterministic pseudo random for patterns
function prng(seed) {
  let s = seed;
  return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
}

// the fur patterns, painted in the accent colour over the base fur (r:
// the texture's pseudo random, shared with the noise after it)
const FUR_PATTERNS = {
  stripes(g, n) {
    for (let i = 0; i < 7; i++) {
      const x = (i + 0.5) * n / 7;
      g.beginPath();
      g.moveTo(x - 5, 0); g.lineTo(x + 6, n * 0.35); g.lineTo(x - 2, n * 0.7); g.lineTo(x + 3, n);
      g.lineTo(x - 3, n); g.lineTo(x - 8, n * 0.7); g.lineTo(x, n * 0.35); g.lineTo(x - 10, 0);
      g.fill();
    }
  },
  spots(g, n, r) {
    for (let i = 0; i < 16; i++) {
      g.beginPath();
      g.arc(r() * n, r() * n, 4 + r() * 6, 0, Math.PI * 2);
      g.fill();
    }
  },
  patches(g, n, r) {
    for (let i = 0; i < 4; i++) {
      g.beginPath();
      const cx = r() * n, cy = r() * n;
      for (let k = 0; k < 7; k++) {
        const a = k / 7 * Math.PI * 2, rr = 16 + r() * 14;
        g.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
      }
      g.fill();
    }
  },
  belly(g, n, r, accent, belly) {
    g.fillStyle = hex(belly);
    g.beginPath();
    g.ellipse(n * 0.75, n * 0.55, n * 0.16, n * 0.4, 0, 0, Math.PI * 2);
    g.fill();
  },
  chevrons(g, n, r, accent) {
    g.lineWidth = 5; g.strokeStyle = hex(accent);
    for (let y = 8; y < n; y += 18) {
      g.beginPath();
      for (let x = 0; x <= n; x += 16) g.lineTo(x, y + ((x / 16) % 2 ? 7 : 0));
      g.stroke();
    }
  },
};

// the sculpt's mottling: blotches of lighter and darker fur
function furMottle(g, n, vary) {
  const rv = prng(4321);
  for (let i = 0; i < 40; i++) {
    g.fillStyle = `rgba(${rv() < 0.5 ? '0,0,0' : '255,255,255'},${(0.05 + rv() * 0.12) * vary})`;
    g.beginPath(); g.arc(rv() * n, rv() * n, 4 + rv() * 14, 0, Math.PI * 2); g.fill();
  }
}

// subtle fur noise
function furNoise(g, n, r) {
  for (let i = 0; i < 300; i++) {
    g.fillStyle = `rgba(${r() < 0.5 ? '0,0,0' : '255,255,255'},0.06)`;
    g.fillRect(r() * n, r() * n, 2, 2);
  }
}

// (vary: the sculpt's mottling, 0..1: blotches of lighter and darker fur)
function furTexture(pattern, fur, accent, belly, vary = 0) {
  return canvasTex(`fur:${pattern}:${fur}:${accent}:${belly}${vary ? ':' + vary : ''}`, 128, (g, n) => {
    g.fillStyle = hex(fur);
    g.fillRect(0, 0, n, n);
    const r = prng(1234);
    g.fillStyle = hex(accent);
    if (Object.hasOwn(FUR_PATTERNS, pattern)) FUR_PATTERNS[pattern](g, n, r, accent, belly);
    if (vary > 0) furMottle(g, n, vary);
    furNoise(g, n, r);
  });
}

/// ---- eyes: a face decal (markings, the whites), the pupils on their own
// little planes over it (so they can look around, dilate and wobble), and a
// lid layer over those (lids, brows, lashes). All laid out in the decal's
// canvas (128 px) by eyeLayout, from the eye style and the sculpt.

// per eye style: the whites' radii, the pupil's radius (canvas px), its
// default shape, the whites' colour (-1: none), a resting lid, a brow
const EYE_STYLE = {
  normal: { rx: 10, ry: 12, pr: 7, pupil: 'round', sclera: 0xffffff, dy: 0 },
  angry: { rx: 10, ry: 9, pr: 7.5, pupil: 'slit', sclera: 0xffe14a, dy: 2, brow: true },
  sleepy: { rx: 10, ry: 7, pr: 5.2, pupil: 'round', sclera: 0xffffff, dy: 3, lid: 0.5 },
  big: { rx: 15, ry: 17, pr: 11.5, pupil: 'round', sclera: 0xffffff, dy: 0 },
  dots: { rx: 0, ry: 0, pr: 6, pupil: 'dot', sclera: -1, dy: 2 },
};
function eyeLayout(eyes, K, n = 128) {
  const st = EYE_STYLE[eyes];
  if (!st) return null; // the visor
  let rx = st.rx, ry = st.ry, pr = st.pr;
  if (K.googly) { const r = Math.max(13, rx, ry) * 1.12; rx = ry = r; pr = Math.max(pr, r * 0.48); }
  const out = [];
  for (const side of [-1, 1]) {
    const k = (1 + 0.45 * K.eyeSize) * (1 + 0.32 * K.eyeAsym * side);
    const ex = rx * k, ey = ry * k;
    let x = n / 2 + side * (0.2 * n + K.eyeGap * 0.085 * n);
    let y = 0.42 * n + st.dy - K.eyeY * 0.12 * n + side * K.eyeAsymY * 0.07 * n;
    const m = Math.max(ex, ey, pr * k) + 2;
    x = Math.min(n - m, Math.max(m, x));
    y = Math.min(n - m, Math.max(m, y));
    let p = pr * k * (1 + 0.5 * K.pupilSize);
    if (st.sclera >= 0 || K.googly) p = Math.min(p, Math.min(ex, ey) * (K.googly ? 0.7 : 0.95));
    out.push({ x, y, rx: ex, ry: ey, rot: side * K.eyeTilt * 0.45, pr: Math.max(1.5, p), side });
  }
  return { eyes: out, st };
}
// what the decal's look depends on (the texture cache's key)
const layoutKey = (L) => L ? L.eyes.map((e) => [e.x, e.y, e.rx, e.ry, e.rot].map((v) => Math.round(v * 10)).join(',')).join(';') : 'visor';

// small LRU for the sculpt-dependent textures: dragging a slider makes a new
// one per step, the old ones go (disposed; a model still using one simply
// uploads it again)
const SCULPT_TEX_MAX = 96;
const sculptTex = new Map();
function sculptCanvasTex(key, size, draw) {
  const hit = sculptTex.get(key);
  if (hit) { sculptTex.delete(key); sculptTex.set(key, hit); return hit; }
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d', { willReadFrequently: true }), size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = THREE.NearestFilter;
  t.anisotropy = 4;
  sculptTex.set(key, t);
  if (sculptTex.size > SCULPT_TEX_MAX) {
    const [old, tex] = sculptTex.entries().next().value;
    sculptTex.delete(old);
    tex.dispose();
  }
  return t;
}

// Face decal: transparent texture with the eyes' whites and face paint. A
// mood (the victory stage's) swaps the eyes for cartoon ones: 'happy' ^ ^,
// 'ouch' squeezed shut > <, 'sad' huge wet eyes under worried brows.
function faceTexture(a, K, mood = null) {
  const { eyes, face, fur, accent, belly } = a;
  const L = eyeLayout(eyes, K);
  const key = `face:${eyes}:${face}:${fur}:${accent}:${belly}:${layoutKey(L)}:${K.sclera}:${K.freckles}:${K.patch}:${K.googly}${mood ? ':' + mood : ''}`;
  return sculptCanvasTex(key, 128, (g, n) => {
    g.clearRect(0, 0, n, n);
    const E = L ? L.eyes : [{ x: n * 0.3, y: n * 0.42, rx: 10, ry: 12, rot: 0, side: -1 }, { x: n * 0.7, y: n * 0.42, rx: 10, ry: 12, rot: 0, side: 1 }];
    const ey = (E[0].y + E[1].y) / 2;
    // markings under the eyes
    g.fillStyle = hex(accent);
    FACE_MARKS[face]?.(g, n, E, ey, K);
    if (K.freckles > 0) paintFreckles(g, E, K);
    if (mood && eyes !== 'visor') for (const e of E) paintMoodEye(g, e, mood);
    else if (L) paintWhites(g, E, L, K);
    if (eyes === 'visor') {
      g.fillStyle = '#1b1f26'; g.fillRect(n * 0.12, ey - 11, n * 0.76, 22);
      g.fillStyle = '#ff3b3b'; g.fillRect(n * 0.16, ey - 3, n * 0.68, 6);
      g.fillStyle = 'rgba(255,120,120,0.6)'; g.fillRect(n * 0.16, ey - 6, n * 0.68, 2);
    }
    if (face === 'scar') paintScar(g, E[1].x, ey);
  });
}
// the face paints' markings round the eyes (E), drawn in the accent colour
// unless they bring their own; ey: the eyes' height
const FACE_MARKS = {
  mask: (g, n, E, ey) => g.fillRect(0, ey - 16, n, 30),
  patches: (g, n, E, ey, K) => {
    const pk = 1 + 0.4 * K.patch;
    for (const e of E) { g.beginPath(); g.ellipse(e.x, e.y + 3, 20 * pk, 25 * pk, e.side < 0 ? 0.5 : -0.5, 0, Math.PI * 2); g.fill(); }
  },
  warpaint: (g, n, E, ey) => {
    g.fillStyle = '#d42a2a';
    for (const e of E) for (let k = 0; k < 2; k++) g.fillRect(e.x - 12, e.y + 18 + k * 12, 24, 5);
    g.fillRect(n / 2 - 3, 0, 6, Math.max(4, ey - 10));
  },
  blush: (g, n, E) => {
    g.fillStyle = 'rgba(255,110,140,0.7)';
    for (const e of E) { g.beginPath(); g.ellipse(e.x + e.side * 8, e.y + 26, 12, 7, 0, 0, Math.PI * 2); g.fill(); }
  },
  skull: (g, n, E) => {
    g.fillStyle = 'rgba(245,245,235,0.95)';
    g.beginPath(); g.ellipse(n / 2, n * 0.5, n * 0.42, n * 0.42, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#111';
    for (const e of E) { g.beginPath(); g.ellipse(e.x, e.y + 2, 17, 19, 0, 0, Math.PI * 2); g.fill(); }
    for (let i = -2; i <= 2; i++) g.fillRect(n / 2 + i * 9 - 2, n * 0.78, 4, 12);
  },
};
function paintFreckles(g, E, K) {
  const r = prng(77), cnt = Math.round(4 + K.freckles * 10);
  g.fillStyle = 'rgba(120,60,30,0.75)';
  for (const e of E) for (let i = 0; i < cnt; i++) {
    g.beginPath(); g.arc(e.x - e.side * (2 + r() * 14), e.y + e.ry + 6 + r() * 12, 1 + r() * 1.4, 0, Math.PI * 2); g.fill();
  }
}
// a mood's cartoon eye (faceTexture): ^ ^, > < or big and wet
function paintMoodEye(g, e, mood) {
  const white = '#ffffff', pupil = '#111111';
  const x = e.x, y = e.y, s = e.side;
  g.strokeStyle = pupil; g.lineCap = 'round'; g.lineJoin = 'round';
  if (mood === 'happy') {
    g.lineWidth = 6;
    g.beginPath(); g.arc(x, y + 6, 11, Math.PI * 1.1, Math.PI * 1.9); g.stroke();
  } else if (mood === 'ouch') {
    // > <, and a brow knotted over each
    g.lineWidth = 6;
    g.beginPath(); g.moveTo(x + 10 * s, y - 10); g.lineTo(x - 9 * s, y); g.lineTo(x + 10 * s, y + 10); g.stroke();
    g.lineWidth = 4;
    g.beginPath(); g.moveTo(x + 12 * s, y - 24); g.lineTo(x - 12 * s, y - 17); g.stroke();
  } else {
    // sad: big glossy eyes brimming with water, brows up in the middle
    g.fillStyle = white; g.beginPath(); g.ellipse(x, y, 14, 16, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = pupil; g.beginPath(); g.ellipse(x, y + 3, 10, 12, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = white; g.beginPath(); g.arc(x + 4, y - 2, 4, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(x - 4, y + 8, 2, 0, Math.PI * 2); g.fill();
    g.fillStyle = 'rgba(90,170,255,0.85)'; g.beginPath(); g.ellipse(x, y + 13, 13, 5, 0, 0, Math.PI * 2); g.fill();
    g.lineWidth = 4;
    g.beginPath(); g.moveTo(x + 14 * s, y - 19); g.lineTo(x - 12 * s, y - 28); g.stroke();
  }
}
// the whites (the pupils are their own planes over these)
function paintWhites(g, E, L, K) {
  const col = K.googly ? 0xffffff : K.sclera >= 0 ? K.sclera : L.st.sclera;
  if (col < 0) return;
  for (const e of E) {
    if (K.googly) { g.fillStyle = '#1a1a1a'; g.beginPath(); g.ellipse(e.x, e.y, e.rx + 1.5, e.ry + 1.5, 0, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = hex(col); g.beginPath(); g.ellipse(e.x, e.y, e.rx, e.ry, e.rot, 0, Math.PI * 2); g.fill();
    // a soft shade along the top
    g.fillStyle = 'rgba(0,0,0,0.12)'; g.beginPath(); g.ellipse(e.x, e.y - e.ry * 0.55, e.rx * 0.85, e.ry * 0.4, e.rot, Math.PI, Math.PI * 2); g.fill();
  }
}
// a slash down through the right eye (x0), stitched across
function paintScar(g, x0, ey) {
  g.strokeStyle = '#7a1d1d'; g.lineWidth = 4;
  g.beginPath(); g.moveTo(x0 - 12, ey - 24); g.lineTo(x0 + 10, ey + 26); g.stroke();
  g.lineWidth = 2;
  for (let k = 0; k < 4; k++) { const y = ey - 16 + k * 12; const x = x0 - 8 + k * 5; g.beginPath(); g.moveTo(x - 5, y); g.lineTo(x + 5, y + 2); g.stroke(); }
}

// The lid layer over the pupils: lids (fur coloured, cut at an angle),
// brows, a unibrow, lashes. null when there is nothing to draw.
function lidTexture(a, K) {
  const L = eyeLayout(a.eyes, K);
  if (!L) return null;
  const lid = K.googly ? 0 : Math.min(0.9, Math.max(0, (L.st.lid || 0) + K.lids * 0.45));
  const brow = K.brow > 0 ? K.brow : L.st.brow ? 0.55 : 0;
  if (lid < 0.02 && brow <= 0 && !K.lashes && !K.unibrow) return null;
  const key = `lid:${a.eyes}:${a.fur}:${a.accent}:${layoutKey(L)}:${lid}:${K.lidTilt}:${brow}:${K.browY}:${K.browTilt}:${K.unibrow}:${K.lashes}`;
  return sculptCanvasTex(key, 128, (g, n) => {
    g.clearRect(0, 0, n, n);
    const dark = '#141010';
    for (const e of L.eyes) {
      const inner = -e.side; // towards the middle (canvas x)
      if (lid >= 0.02 && e.rx > 0) {
        // the lid: everything of the eye above a line, tilted by lidTilt
        g.save();
        g.beginPath(); g.ellipse(e.x, e.y, e.rx + 0.8, e.ry + 0.8, e.rot, 0, Math.PI * 2); g.clip();
        const y0 = e.y - e.ry + 2 * e.ry * lid;
        const sl = K.lidTilt * 0.7 * inner; // > 0: the inner corner lower (cross)
        const yAt = (x) => y0 + (x - e.x) * sl;
        g.fillStyle = hex(a.fur);
        g.beginPath();
        g.moveTo(e.x - e.rx - 2, e.y - e.ry - 30); g.lineTo(e.x + e.rx + 2, e.y - e.ry - 30);
        g.lineTo(e.x + e.rx + 2, yAt(e.x + e.rx + 2)); g.lineTo(e.x - e.rx - 2, yAt(e.x - e.rx - 2));
        g.fill();
        g.strokeStyle = dark; g.lineWidth = 2.2;
        g.beginPath(); g.moveTo(e.x - e.rx - 2, yAt(e.x - e.rx - 2)); g.lineTo(e.x + e.rx + 2, yAt(e.x + e.rx + 2)); g.stroke();
        g.restore();
      }
      if (K.lashes) {
        g.strokeStyle = dark; g.lineWidth = 2; g.lineCap = 'round';
        const outer = e.side;
        for (let i = 0; i < 3; i++) {
          const t = 0.35 + i * 0.25;
          const ang = -Math.PI / 2 + outer * t * 1.3;
          const rx = Math.max(e.rx, 6), ry = Math.max(e.ry, 6);
          const x = e.x + Math.cos(ang) * rx, y = e.y + Math.sin(ang) * ry;
          g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(ang) * 6 + outer * 2, y + Math.sin(ang) * 6 - 2); g.stroke();
        }
      }
    }
    const browCol = hex(a.accent === a.fur ? 0x111111 : a.accent);
    const by = (e, th) => e.y - Math.max(e.ry, 6) - 6 - th / 2 - K.browY * 9;
    if (brow > 0 && !K.unibrow) {
      const th = 3 + brow * 6;
      g.fillStyle = browCol;
      for (const e of L.eyes) {
        const w = Math.max(10, e.rx) + 5;
        const tilt = (L.st.brow && K.brow <= 0 ? 0.42 : K.browTilt * 0.5) * -e.side; // > 0: the inner end lower
        g.save();
        g.translate(e.x, by(e, th)); g.rotate(tilt);
        g.beginPath(); g.moveTo(-w, -th / 2 + 1); g.lineTo(w, -th / 2); g.lineTo(w, th / 2); g.lineTo(-w, th / 2 - 1); g.fill();
        g.restore();
      }
    } else if (K.unibrow) {
      const th = 3 + Math.max(0.5, brow) * 6;
      const [l, r] = L.eyes;
      const yl = by(l, th), yr = by(r, th), mid = (yl + yr) / 2 + K.browTilt * 6;
      const xl = l.x - Math.max(10, l.rx) - 4, xr = r.x + Math.max(10, r.rx) + 4;
      g.fillStyle = browCol;
      g.beginPath();
      g.moveTo(xl, yl - th / 2 - K.browTilt * 3); g.lineTo(n / 2, mid - th / 2); g.lineTo(xr, yr - th / 2 - K.browTilt * 3);
      g.lineTo(xr, yr + th / 2 - K.browTilt * 3); g.lineTo(n / 2, mid + th / 2); g.lineTo(xl, yl + th / 2 - K.browTilt * 3);
      g.fill();
    }
  });
}

// A pupil (and iris), drawn into a square: shape, iris colour (-1: none),
// glowing (the material adds it as emissive), glossy highlights
export function pupilTexture(shape, iris, glow) {
  return sculptCanvasTex(`pupil:${shape}:${iris}:${glow}`, 64, (g, n) => {
    g.clearRect(0, 0, n, n);
    const c = n / 2;
    let R = n / 2 - 1;
    if (iris >= 0) {
      const ic = new THREE.Color(iris);
      const grad = g.createRadialGradient(c, c, R * 0.3, c, c, R);
      grad.addColorStop(0, '#' + ic.clone().lerp(new THREE.Color(0xffffff), 0.35).getHexString());
      grad.addColorStop(0.75, '#' + ic.getHexString());
      grad.addColorStop(1, '#' + ic.clone().multiplyScalar(0.45).getHexString());
      g.fillStyle = grad;
      g.beginPath(); g.arc(c, c, R, 0, Math.PI * 2); g.fill();
      R *= 0.56;
    }
    const ink = glow && iris < 0 ? '#ff2a1a' : '#0b0b0d';
    g.fillStyle = ink; g.strokeStyle = ink; g.lineCap = 'round'; g.lineJoin = 'round';
    const star = (pts, r0, r1) => {
      g.beginPath();
      for (let i = 0; i < pts * 2; i++) { const r = i % 2 ? r1 : r0, a = -Math.PI / 2 + (i * Math.PI) / pts; g.lineTo(c + Math.cos(a) * r, c + Math.sin(a) * r); }
      g.closePath(); g.fill();
    };
    switch (shape) {
      case 'slit': g.beginPath(); g.ellipse(c, c, R * 0.26, R, 0, 0, Math.PI * 2); g.fill(); break;
      case 'goat': g.beginPath(); g.ellipse(c, c, R, R * 0.36, 0, 0, Math.PI * 2); g.fill(); g.fillRect(c - R * 0.8, c - R * 0.36, R * 1.6, R * 0.72); break;
      case 'star': star(5, R, R * 0.45); break;
      case 'heart': {
        g.beginPath();
        g.moveTo(c, c + R * 0.9);
        g.bezierCurveTo(c - R * 1.3, c + R * 0.05, c - R * 0.7, c - R * 1.05, c, c - R * 0.35);
        g.bezierCurveTo(c + R * 0.7, c - R * 1.05, c + R * 1.3, c + R * 0.05, c, c + R * 0.9);
        g.fill(); break;
      }
      case 'spiral': {
        g.lineWidth = Math.max(2, R * 0.2);
        g.beginPath();
        for (let t = 0; t < 1; t += 0.02) { const a = t * Math.PI * 6, r = R * (0.08 + 0.9 * t); g.lineTo(c + Math.cos(a) * r, c + Math.sin(a) * r); }
        g.stroke(); break;
      }
      case 'x': {
        g.lineWidth = Math.max(3, R * 0.42);
        const d = R * 0.66;
        g.beginPath(); g.moveTo(c - d, c - d); g.lineTo(c + d, c + d); g.moveTo(c + d, c - d); g.lineTo(c - d, c + d); g.stroke(); break;
      }
      case 'dot': g.beginPath(); g.arc(c, c, R * 0.95, 0, Math.PI * 2); g.fill(); break;
      case 'ring': g.lineWidth = Math.max(3, R * 0.34); g.beginPath(); g.arc(c, c, R * 0.78, 0, Math.PI * 2); g.stroke(); break;
      case 'pinpoint': g.beginPath(); g.arc(c, c, R * 0.24, 0, Math.PI * 2); g.fill(); break;
      default: g.beginPath(); g.arc(c, c, R * 0.98, 0, Math.PI * 2); g.fill();
    }
    // glossy highlights: a big glint up front, a small one below
    if (shape !== 'x' && shape !== 'spiral') {
      const gr = n / 2 - 1;
      g.fillStyle = 'rgba(255,255,255,0.95)';
      g.beginPath(); g.ellipse(c + gr * 0.3, c - gr * 0.32, gr * 0.2, gr * 0.16, -0.5, 0, Math.PI * 2); g.fill();
      g.fillStyle = 'rgba(255,255,255,0.7)';
      g.beginPath(); g.arc(c - gr * 0.28, c + gr * 0.3, gr * 0.08, 0, Math.PI * 2); g.fill();
    }
  });
}

// ------------------------------------------------------------ weapons

// weapons live in weapons.js (makeWeapon, animateWeapon, makeAmmo)
export { makeWeapon, animateWeapon, makeAmmo } from './weapons.js';

// ------------------------------------------------------------ animals

const TALON_SKIN = 0xe2b43a, TALON_CLAW = 0x1e1814, BEAK = 0xe8b030;

// ---- authored parts (render/beastmesh.js, built by tools/beastparts)
// The reference proportions they were sculpted for (shared/appearance.js
// BODY / LEGS, both at the default sliders): each piece is stretched from
// those to the beast's own.
const REF_BODY = {
  slim: { r: 6, rb: 7, h: 20 }, normal: { r: 7, rb: 8, h: 20 }, bulky: { r: 9.5, rb: 9, h: 21 }, round: { r: 8, rb: 8, h: 19 },
};
const REF_LEGS = {
  normal: { thigh: 11, shin: 10, w: 5.5 }, stubby: { thigh: 7, shin: 7, w: 6 }, long: { thigh: 13.5, shin: 12.5, w: 4.8 },
  hooves: { thigh: 11, shin: 10, w: 5 }, talons: { thigh: 11, shin: 10.5, w: 4.8 },
};
const REF_TAIL_LEN = { bushy: 5, long: 5, thin: 3.2, lizard: 6, fishtail: 4.2 };
const SIDE = { '-1': 'L', 1: 'R' };

// An authored piece as one mesh per region (mat(region): a material or a
// colour), its own copy of the geometry (the merges and tags write into
// it) stretched by scale [x, y, z] after warp(x, y, z) -> new x (the
// sculpt's pecs and belly push the front out). Null: no such piece.
function authored(name, mat, { scale = null, warp = null } = {}) {
  const list = beastPart(name);
  if (!list) return null;
  return list.map(({ region, geo }) => {
    const g = geo.clone();
    if (scale || warp) reshapePart(g, scale, warp);
    const mt = mat(region === 'cap' ? 'fur' : region); // (a cut's cap is coat)
    const m = mesh(g, typeof mt === 'number' ? skinFlat(mt, FIXED[region] != null ? null : coatSkin) : mt);
    m.userData.region = region;
    return m;
  });
}
// an authored piece's copy warped then stretched (authored)
function reshapePart(g, scale, warp) {
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i);
    const y = p.getY(i), z = p.getZ(i);
    if (warp) x = warp(x, y, z);
    if (scale) p.setXYZ(i, x * scale[0], y * scale[1], z * scale[2]);
    else p.setX(i, x);
  }
  // the sculpt's own normals, through the stretch (recomputing them
  // would split them at every seam of the unwrap: facets)
  if (scale) stretchNormals(g.attributes.normal, scale);
  g.computeBoundingBox();
  g.computeBoundingSphere();
}
function stretchNormals(n, scale) {
  for (let i = 0; i < n.count; i++) {
    const x = n.getX(i) / scale[0], y = n.getY(i) / scale[1], z = n.getZ(i) / scale[2];
    const l = Math.hypot(x, y, z) || 1;
    n.setXYZ(i, x / l, y / l, z / l);
  }
}
const SMOOTH = { flatShading: false };
export const RIGID_JOINTS = { on: false }; // (a debug switch: the sculpted parts' joints unblended)
const SKIN_UVS = ['uv1', 'aDetailUv']; // (the skin maps' uv sets: render/beastskin.js)
// the coat's detail map for the beast being built (set by the AnimalModel
// constructor): { detail, k }
let coatSkin = null;
// distance from (x, y, z) to the segment a-b
function segDist(x, y, z, ax, ay, az, bx, by, bz) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy + (z - az) * dz) / (dx * dx + dy * dy + dz * dz)));
  return Math.hypot(x - ax - dx * t, y - ay - dy * t, z - az - dz * t);
}
// (x, y, z) within rad of (cx, cy, cz), either side (z mirrored)
function nearSide(x, y, z, cx, cy, cz, rad) { return Math.hypot(x - cx, y - cy, Math.abs(z) - cz) < rad; }
// the face paints: [colour, inside(x, y, z)] layers around the eye
// (ex, ey, ez, r: facePaint's E; acc: the accent colour)
const FACE_PAINTS = {
  mask: (ex, ey, ez, r, acc) => [[acc, (x, y) => Math.abs(y - ey) < r * 1.35 && x > ex - 5 * r]],
  patches: (ex, ey, ez, r, acc) => [[acc, (x, y, z) => nearSide(x, y, z, ex - 0.3 * r, ey - 0.3 * r, ez, r * 2.1)]],
  // two bars under each eye, a stripe down the brow
  warpaint: (ex, ey, ez, r) => [[0xd42a2a, (x, y, z) => (Math.abs(z) > ez * 0.55 && x > ex - 3 * r && y < ey - r * 1.1 && y > ey - r * 4
    && ((y - ey + 40) % (r * 1.5)) < r * 0.6) || (Math.abs(z) < 0.5 && y > ey + r * 0.5 && x > ex - 4 * r)]],
  blush: (ex, ey, ez, r) => [[0xf28aa0, (x, y, z) => nearSide(x, y, z, ex + 0.3 * r, ey - 2.1 * r, ez + 0.2, r * 1.15)]],
  // a slash down through the right eye
  scar: (ex, ey, ez, r) => [[0x9a1818, (x, y, z) => z > 0 && x > ex - 2.5 * r && segDist(x, y, z, ex - 0.4 * r, ey + 2.4 * r, ez - 0.9 * r, ex - 0.1 * r, ey - 2.3 * r, ez + 0.8 * r) < r * 0.6]],
  skull: (ex, ey, ez, r) => {
    const sockets = (x, y, z) => nearSide(x, y, z, ex, ey, ez, r * 1.6);
    return [[0xf0ece0, (x, y, z) => x > ex - 1.5 * r && !sockets(x, y, z)], [0x111111, sockets]];
  },
};
// Face paint on a sculpted head (its eyes are real: there is no painted
// face plane): the head's triangles inside the paint's shape, lifted a
// little off the skin, in the paint's colour. E: the eye [x, y, z, r].
function facePaint(face, meshes, E, acc) {
  if (!Object.hasOwn(FACE_PAINTS, face)) return [];
  const [ex, ey, ez, r] = E, out = [];
  for (const [color, inside] of FACE_PAINTS[face](ex, ey, ez, r, acc)) {
    const pos = [], nrm = [];
    for (const src of meshes) paintTriangles(src.geometry, inside, pos, nrm);
    if (!pos.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
    out.push(mesh(g, flatMat(color, SMOOTH)));
  }
  return out;
}
// a geometry's triangles whose centre is inside, lifted 0.1 along their
// normals, onto pos / nrm
function paintTriangles(geo, inside, pos, nrm) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const p = g.attributes.position, n = g.attributes.normal;
  for (let i = 0; i < p.count; i += 3) {
    const cx = (p.getX(i) + p.getX(i + 1) + p.getX(i + 2)) / 3, cy = (p.getY(i) + p.getY(i + 1) + p.getY(i + 2)) / 3, cz = (p.getZ(i) + p.getZ(i + 1) + p.getZ(i + 2)) / 3;
    if (!inside(cx, cy, cz)) continue;
    for (let k = i; k < i + 3; k++) {
      pos.push(p.getX(k) + n.getX(k) * 0.1, p.getY(k) + n.getY(k) * 0.1, p.getZ(k) + n.getZ(k) * 0.1);
      nrm.push(n.getX(k), n.getY(k), n.getZ(k));
    }
  }
}
// a plain colour on the sculpted parts: smooth, with the skin maps
// (render/beastskin.js), the coat's detail on coat regions
const skinCache = new Map();
function skinFlat(color, coat) {
  const key = `${color}:${coat ? `${coat.detail?.uuid}:${coat.k}` : '-'}`;
  let mt = skinCache.get(key);
  if (!mt) skinCache.set(key, (mt = patchSkin(flatMat(color, { ...SMOOTH, name: `skin:${key}` }), coat?.detail, coat?.k)));
  return mt;
}
// which detail normal map a head kind's coat takes, and how strong
const DETAIL = { frog: ['skin', 0.6], croc: ['plates', 0.9], fish: ['scales', 0.7], owl: ['feathers', 0.8], hawk: ['feathers', 0.8] };
// claws, hooves, pads and other fixed-colour regions every slot shares
const FIXED = { claw: 0xe8e0cc, nail: 0x2a2420, claw_dark: TALON_CLAW, scaly: TALON_SKIN, hoof: 0x2a2420, nose: 0x1a1210, dark: 0x3a0e14, white: 0xf4f0e6 };

// Two-bone IK (thigh/shin, upper arm/forearm). `upper` hangs along its local
// -Y with `lower` (its child, at (0, -a, 0)) bending about local Z. root,
// target and pole are points in upper's parent space; the pole picks the
// side the middle joint bends towards (knees forward, elbows back and out).
const _n = new THREE.Vector3(), _m = new THREE.Vector3(), _e = new THREE.Vector3();
const _f = new THREE.Vector3(), _bx = new THREE.Vector3(), _by = new THREE.Vector3(), _bz = new THREE.Vector3();
const _mat = new THREE.Matrix4();
function twoBoneIK(upper, lower, a, b, root, target, pole) {
  _n.subVectors(target, root);
  let dist = _n.length();
  if (dist < 1e-4) _n.set(0, -1, 0); else _n.divideScalar(dist);
  dist = Math.min((a + b) * 0.999, Math.max(Math.abs(a - b) + 0.01, dist));
  const cosA = Math.min(1, Math.max(-1, (a * a + dist * dist - b * b) / (2 * a * dist)));
  const sinA = Math.sqrt(1 - cosA * cosA);
  // pole direction, perpendicular to the root->target line
  _m.subVectors(pole, root);
  _m.addScaledVector(_n, -_m.dot(_n));
  if (_m.lengthSq() < 1e-6) _m.set(1, 0, 0).addScaledVector(_n, -_n.x);
  _m.normalize();
  _e.copy(_n).multiplyScalar(cosA).addScaledVector(_m, sinA);              // root -> middle joint
  _f.copy(_n).multiplyScalar(dist).addScaledVector(_e, -a).normalize();   // middle joint -> end
  // upper basis: y back up the bone, z the bend axis
  _by.copy(_e).negate();
  _bz.crossVectors(_n, _m).normalize();
  _bx.crossVectors(_by, _bz);
  _mat.makeBasis(_bx, _by, _bz);
  upper.quaternion.setFromRotationMatrix(_mat);
  lower.rotation.set(0, 0, Math.atan2(_f.dot(_bx), -_f.dot(_by)));
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const wrapPi = (a) => a - Math.round(a / (Math.PI * 2)) * Math.PI * 2;
// Damped spring, state {a, v}, pulled towards `target` with angular
// frequency w (rad/s) and damping ratio z (below 1 it overshoots and
// settles, 1 is critically damped). Integrated exactly over the step (the
// target held), so it stays stable for any dt: throttled off-screen players
// hand in the time they missed.
function dspring(st, target, w, z, dt) {
  const x0 = st.a - target, v0 = st.v;
  if (z >= 0.999) {
    const e = Math.exp(-w * dt), b = v0 + w * x0;
    st.a = target + (x0 + b * dt) * e;
    st.v = (v0 - w * b * dt) * e;
  } else {
    const zw = z * w, wd = w * Math.sqrt(1 - z * z);
    const e = Math.exp(-zw * dt), c = Math.cos(wd * dt), s = Math.sin(wd * dt);
    const b = (v0 + zw * x0) / wd;
    st.a = target + e * (x0 * c + b * s);
    st.v = e * (v0 * c - (zw * b + wd * x0) * s);
  }
  return st.a;
}
// keep a spring inside [lo, hi], killing the velocity that pushes out
function bound(st, lo, hi) {
  if (st.a < lo) { st.a = lo; if (st.v < 0) st.v = 0; } else if (st.a > hi) { st.a = hi; if (st.v > 0) st.v = 0; }
  return st.a;
}
// damped spring on one angle (stiffness k, damping c), clamped to +-1.2
function spring(st, target, k, c, dt) {
  const w = Math.sqrt(k);
  dspring(st, target, w, Math.min(1, c / (2 * w)), dt);
  return bound(st, -1.2, 1.2);
}
const S0 = () => ({ a: 0, v: 0 });
// The body's springs (see update): comp = pelvis sinking into the legs
// (landings, take-offs), spine / neck / head = the chain flexing after it
// with more lag the further out, lean / bank = pitch into acceleration and
// roll into turns, turn = head trailing body turns, air = the legs' airborne
// pose (-1 stretched, 0 reaching down, 1 tucked), gun = the gun's dip.
const SPRINGS = ['comp', 'lean', 'bank', 'spine', 'neck', 'head', 'turn', 'gun', 'air', 'duck', 'gw', 'glance', 'lyN', 'lyH', 'lp'];
const newSprings = () => Object.fromEntries(SPRINGS.map((k) => [k, S0()]));
const ANKLE = 1.5;   // ankle height over the sole
const ARM_UPPER = 10, ARM_FORE = 9.6;
const FUR_SHELLS = 5;
// What covers each species: clumped shell fur (see render/coats.js: strand
// length, lock size, how pointed the locks are, how far they lean, strands
// per lock, sheen, droop), feathers (the same shells in broad, flat-ended,
// strongly leaning clumps) or bare skin (wet and glossy, hard scales with
// back plates, or a fish's overlapping scales).
const COATS = {
  fox: { len: 2.1, clump: 1.7, taper: 1.2, lean: 1.6, fine: 5, sheen: 0.35, droop: 1 },
  wolf: { len: 2.6, clump: 2.1, taper: 1.0, lean: 1.8, fine: 4.5, sheen: 0.3, droop: 1.2 },
  bear: { len: 2.4, clump: 2.3, taper: 0.9, lean: 1.4, fine: 4, sheen: 0.25, droop: 1.3 },
  panda: { len: 2.0, clump: 2.0, taper: 0.9, lean: 1.2, fine: 4.5, sheen: 0.25, droop: 1.1 },
  rabbit: { len: 1.3, clump: 1.2, taper: 1.4, lean: 0.8, fine: 7, sheen: 0.18, droop: 0.6, stretch: 2.2 },
  cat: { len: 1.0, clump: 1.0, taper: 1.3, lean: 1.8, fine: 7, sheen: 0.25, droop: 0.5, stretch: 3 },
  boar: { len: 1.8, clump: 1.3, taper: 1.8, lean: 1.4, fine: 6, sheen: 0.15, droop: 0.4, stretch: 3 },
  owl: { len: 1.4, clump: 1.6, taper: 0.35, tip: 0.25, lean: 2.4, fine: 3, sheen: 0.12, droop: 2.0, stretch: 1.5 },
  hawk: { len: 1.15, clump: 1.4, taper: 0.3, tip: 0.3, lean: 2.6, fine: 3, sheen: 0.12, droop: 1.6, stretch: 1.4 },
  frog: { skin: 'wet' },
  croc: { skin: 'scales' },
  fish: { skin: 'fish' },
};
// enabled: fur at all (off in the Fast preset); detail: 2 all shells and
// every card, 1 fewer shells and only the cards that make the species
// (feathers, fins). The graphics test steps it down (gfxtest.js).
export const FUR = { enabled: true, detail: 2 };
export function furFromSettings(settings, fast) {
  FUR.enabled = settings.fur !== false && !fast;
  FUR.detail = settings.fur === 'low' ? 1 : 2;
  FACE.eyes = settings.eyes !== false;
  FACE.talk = settings.mouths !== false;
}
// Settings: eyes that look around (updateEyes) and mouths that move with
// voice chat and voice lines (setTalk); off, they hold still
const FACE = { eyes: true, talk: true };
// the sculpt's fur sliders on a species' coat
function sculptCoat(c, K) {
  if (c.skin || !(K.furLen || K.furClump || K.furMess)) return c;
  return {
    ...c,
    len: (c.len ?? 1.6) * (1 + 0.55 * K.furLen),
    clump: (c.clump ?? 1.8) * (1 + 0.45 * K.furClump),
    lean: (c.lean ?? 0.7) * (1 + 0.7 * K.furMess),
    taper: (c.taper ?? 1.1) * (1 - 0.35 * K.furMess),
    droop: (c.droop ?? 1) * (1 + 0.6 * Math.max(0, K.furLen)),
  };
}
const HELD_GUN = 1.2; // the gun in a beast's hands, bigger than its first-person model
// and a little smaller for the long ones, round their grip (the railgun ran
// out past the beast's back)
const HELD_SCALE = { rg: 0.8 };
const STANCE = -0.3; // chest turned, left shoulder forward, when holding a gun
const REST_DROP = 1.6; // pelvis sits a little low so the knees never lock
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _pole = new THREE.Vector3();
const _aim = new THREE.Vector3(), _gp = new THREE.Vector3();

// Where a paw closes round a handle, in the hand's own space (its origin is
// the wrist, x forward, y down the forearm's line): inside the curl of the
// fingers, under the palm (the paw built below: palm at (0, -0.6), knuckles
// at (1.3, -1.6), the fingers curling down and back)
const GRASP = new THREE.Vector3(0.8, -2.2, 0);

// Arm IK that puts the paw's grasp, not its wrist, on the target: solve,
// see where the grasp landed, move the aim by the miss and solve again
// (the hand rides the forearm rigidly, so two passes close the gap)
function graspIK(arm, a, b, target, pole) {
  _aim.copy(target);
  const grasp = GRASP;
  for (let k = 0; k < 3; k++) {
    twoBoneIK(arm.sh, arm.elbow, a, b, arm.sh.position, _aim, pole);
    if (k === 2) break;
    arm.sh.updateMatrix(); arm.elbow.updateMatrix(); arm.hand.updateMatrix();
    _gp.copy(grasp).applyMatrix4(arm.hand.matrix).applyMatrix4(arm.elbow.matrix).applyMatrix4(arm.sh.matrix);
    _aim.add(_gp.subVectors(target, _gp));
  }
}
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _inv = new THREE.Matrix4();
const _pwA = new THREE.Color(), _pwB = new THREE.Color();
// several powerups at once: each one's colour in turn (out), blending
// into the next over the last 0.3 of its turn
function cyclePowColor(out, mains, time) {
  const f = (time * 0.8) % mains.length, i = Math.floor(f);
  return out.set(POWERUP_COLORS[mains[i]]).lerp(_pwB.set(POWERUP_COLORS[mains[(i + 1) % mains.length]]), Math.max(0, (f - i - 0.7) / 0.3));
}
const Z_AXIS = new THREE.Vector3(0, 0, 1), Y_AXIS = new THREE.Vector3(0, 1, 0);
const _q3 = new THREE.Quaternion();

// ---- heads (AnimalModel.buildHead): built through a kit `c` (headKit)
// holding the head group, the sculpt, the colours, the parts the sculpt
// reaches later (nose, teeth, tusks, cheeks) and the head's layout, which
// each kind's builder sets: where the painted face goes (faceW 0: modelled
// eyes), the ears' place and the top of the head, and where the snout
// starts (pivot, head x: everything in front of it under the brow line
// stretches with the snout sliders)

// a block at (x, y, z), turned about y (teeth: DIAG, diamond-on)
function blk(w, ht, d, x, y, z, color, turn = 0) { const o = at(mesh(boxG(w, ht, d), color), x, y, z); o.rotation.y = turn; return o; }
const DIAG = Math.PI / 4;
const IVORY = 0xf4f0e6;

// colours of an authored head's regions
function headRegion(r, kind, furMat, belly, acc) {
  switch (r) {
    case 'fur': return furMat;
    case 'muzzle': return panda(kind) ? 0xffffff : belly;
    case 'patch': case 'accent': return acc;
    case 'pink': return kind === 'boar' ? 0xd89a8a : 0xe07a8a;
    case 'beak': return BEAK;
    case 'beak_lo': return 0xc88e22;
    default: return FIXED[r] ?? furMat;
  }
}

function headKit(model, a, fur, belly, acc, furMat) {
  const h = model.head, kind = a.head, teeth = [];
  return {
    model, h, K: model.sculpt, a, kind, fur, belly, acc, furMat,
    region: (r) => headRegion(r, kind, furMat, belly, acc),
    // a jaw piece in its own group (extra: more pieces of the jaw, placed
    // relative to it); how it moves: 'drop', 'hinge' or 'gape' (applyMouth)
    jaw: (m, x, y, z, how, extra = []) => {
      const g = at(new THREE.Group(), x, y, z);
      m.position.set(0, 0, 0);
      g.add(m, ...extra);
      h.add(g);
      model.jaws.push({ g, how, y });
      return m;
    },
    tooth: (o) => { teeth.push(o); return o; },
    // parts the sculpt reaches: the nose, teeth (incl. a jaw's), tusks
    nose: [], teeth, tusks: [], cheeks: [],
    faceX: 5.9, faceY: 7.5, faceW: 10, topY: 12, earX: -1, earZ: 3.8, pivot: 4,
    sculpted: false, // (the sculpted head: sculptedHead)
  };
}
function addNose(c, o) { c.h.add(o); c.nose.push(o); return o; }

// the sculpted head (tools/beastparts): skull, snout, nose / beak and jaw,
// real eyes in its sockets; teeth and tusks stay blocks
function sculptedHead(c, rig, skullParts) {
  const { h, kind, a } = c;
  for (const m of skullParts) h.add(m);
  for (const m of authored(`head.${kind}.snout`, c.region) || []) h.add(m);
  for (const m of authored(`head.${kind}.nose`, c.region) || []) addNose(c, m);
  sculptedJaw(c, rig);
  if (rig.eye) sculptedEyes(c, rig, a);
  [c.earX, c.earZ, c.topY] = rig.ear;
  c.faceW = 0; c.pivot = rig.pivot; c.sculpted = true;
}
// a sculpted head's teeth, and its jaw (with the lower teeth) if it moves
function sculptedJaw(c, rig) {
  const kind = c.kind;
  const lower = []; // (in the jaw's frame)
  const [jx, jy, how] = rig.jaw || [0, 0, null];
  SCULPTED_TEETH[kind]?.(c, lower, jx, jy);
  const jawParts = how && authored(`head.${kind}.jaw`, c.region);
  if (!jawParts) return;
  for (const m of jawParts) m.geometry.translate(-jx, -jy, 0); // (into the jaw's frame)
  c.jaw(jawParts[0], jx, jy, 0, how, [...jawParts.slice(1), ...lower]);
}
// real eyes in a sculpted head's sockets, and its face paint
function sculptedEyes(c, rig, a) {
  const h = c.h, [x, y, z, er] = rig.eye;
  c.model.ballEyes(a, c.furMat, { x, y, z, r: er, yaw: rig.eyeYaw ?? 1 });
  // face paint: on the skin itself (a panda's patches are its coat already)
  const skin = h.children.filter((o) => o.isMesh && o.userData.region && o.userData.region !== 'nose');
  if (a.face !== 'none' && !(a.face === 'patches' && c.kind === 'panda')) for (const p of facePaint(a.face, skin, rig.eye, c.acc)) h.add(p);
}
// the blocky teeth in a sculpted head (lower: the jaw's, in its frame at
// jx, jy)
const SCULPTED_TEETH = {
  fox: dogFangs, wolf: dogFangs,
  cat: catFangs,
  rabbit: rabbitIncisors,
  croc: (c, lower) => {
    for (let i = 0; i < 4; i++) for (const s of [-1, 1]) c.h.add(c.tooth(blk(0.7, 1.6, 0.7, 6 + i * 3, 2.1, s * 3.0, 0xffffff, DIAG)));
    for (let i = 0; i < 3; i++) for (const s of [-1, 1]) lower.push(c.tooth(blk(0.6, 1.2, 0.6, -1 + i * 2.5, 1.3, s * 2.7, 0xffffff, DIAG)));
  },
  boar: (c) => {
    boarNostrils(c, 9.95, 3.9);
    boarTusks(c);
  },
};
function dogFangs(c, lower, jx, jy) {
  const k = c.kind === 'wolf' ? 10 / 9 : 1, r = c.kind === 'wolf' ? 1.15 : 1;
  for (const s of [-1, 1]) c.h.add(c.tooth(blk(0.5, 1.1, 0.5, 3.8 + 5.9 * k, 1.5 + 0.15 * r, s * 1.3 * r, IVORY, DIAG)));
  for (const s of [-1, 1]) lower.push(c.tooth(blk(0.45, 0.8, 0.45, 7.6 * k + 1.5 - jx, 2.2 - jy, s * 1.0 * r, IVORY, DIAG)));
}
function catFangs(c) {
  for (const s of [-1, 1]) c.h.add(c.tooth(blk(0.4, 1.0, 0.4, 7.5, 1.35, s * 0.9, 0xffffff, DIAG)));
}
function rabbitIncisors(c) {
  for (const s of [-1, 1]) c.h.add(c.tooth(blk(0.6, 2, 1.1, 6.6, 1.6, s * 0.6, 0xffffff))); // incisors
}
function boarNostrils(c, x, y) {
  for (const d of [-1, 1]) addNose(c, at(mesh(boxG(0.6, 1, 0.8), 0x3a2020), x, y, d * 1.2));
}
// stepped tusks curving up out of the jaw
function boarTusks(c) {
  for (const d of [-1, 1]) {
    const tg = at(new THREE.Group(), 7, 1.3, d * 2.8);
    tg.add(blk(1.0, 2.2, 1.0, 0, 0, 0, 0xf4ecd8));
    const t2 = blk(0.75, 1.6, 0.75, 0.25, 1.65, d * 0.05, 0xf4ecd8); t2.rotation.z = -0.25; tg.add(t2);
    const t3 = blk(0.5, 1.0, 0.5, 0.7, 2.7, d * 0.1, 0xf4ecd8); t3.rotation.z = -0.5; tg.add(t3);
    c.h.add(tg);
    c.tusks.push(tg);
  }
}

// a wide block head with a stepped back, cheek plates and nostrils; the
// lower jaw and chin in two pieces
function frogHead(c) {
  const { h, K, fur, belly, acc } = c;
  h.add(at(mesh(boxG(12, 8, 15), fur), 1, 4, 0));
  h.add(blk(5, 1.2, 12, -2.6, 8.4, 0, fur));
  for (const s of [-1, 1]) {
    const cheek = blk(5.4, 3.2, 1, 2.6, 3.4, s * 7.8, fur);
    h.add(cheek);
    c.cheeks.push(cheek);
    addNose(c, blk(0.5, 0.45, 0.9, 7.15, 5.6, s * 1.7, acc));
  }
  c.jaw(mesh(boxG(10, 3, 13), belly), 3, 0.5, 0, 'drop', [blk(6.5, 1.2, 9, 0.6, -1.9, 0, belly)]);
  for (const s of [-1, 1]) h.add(at(mesh(ico(3.2), fur), 2, 8.4, s * 4.6));
  if (K.puff > 0) {
    // a throat sac that swells and sags (update: puffSac)
    const sac = at(mesh(ico(3.6, 1), belly), 3.2, -1.6, 0);
    sac.scale.set(1, 0.7, 1.2).multiplyScalar(0.6 + K.puff * 0.9);
    h.add(sac);
    c.model.animMeshes.push(sac);
    c.model.puffSac = { m: sac, base: sac.scale.clone() };
  }
  Object.assign(c, { faceX: 7.05, faceY: 6.6, faceW: 14, topY: 10, pivot: 5 });
}

// skull, brows over the eye bumps; a long stepped snout with nostrils and
// a ridge of scutes; the jaw in two pieces; blocky teeth
function crocHead(c) {
  const { h, K, fur, belly, acc } = c;
  h.add(at(mesh(boxG(10, 8, 11), fur), 0, 5, 0));
  h.add(at(mesh(boxG(7, 3.2, 8), fur), 8.5, 3.5, 0));
  h.add(at(mesh(boxG(4.6, 2.6, 6.8), fur), 14.2, 3.2, 0));
  for (const s of [-1, 1]) {
    addNose(c, blk(1.4, 0.7, 1.2, 15.6, 4.8, s * 1.3, fur)); // nostrils
    h.add(blk(2.2, 0.9, 3, 2.8, 11.2, s * 3, fur));      // brows
  }
  const sk = 1 + 0.6 * K.scutes;
  for (let i = 0; i < 3; i++) h.add(blk(1.2 * sk, 0.5 * sk * sk, 1.4 * sk, 6.6 + i * 2.2, 5.3 + 0.25 * (sk * sk - 1), 0, acc)); // scutes
  const lower = [blk(5.2, 1.6, 6.4, 3.0, 0.2, 0, belly)];
  for (let i = 0; i < 3; i++) for (const s of [-1, 1]) lower.push(c.tooth(blk(0.6, 1.2, 0.6, -1 + i * 2.5, 1.3, s * 2.9, 0xffffff, DIAG)));
  c.jaw(mesh(boxG(6, 2, 7.4), belly), 7.5, 1, 0, 'drop', lower);
  for (let i = 0; i < 4; i++) for (const s of [-1, 1]) h.add(c.tooth(blk(0.7, 1.6, 0.7, 6 + i * 3, 1.3, s * 3.3, 0xffffff, DIAG)));
  for (const s of [-1, 1]) h.add(at(mesh(ico(2.2), fur), 1, 9.6, s * 3));
  Object.assign(c, { faceX: 5.05, faceY: 7.4, faceW: 10, topY: 10, pivot: 4.5 });
}

// a fish's head: a long, flattened bullet with wide pouting lips, big
// round eyes on the sides and gill slits behind them
function fishHead(c) {
  const { h, K, fur, belly, acc, furMat } = c;
  const sculpted = authored('head.fish.skull', c.region);
  if (sculpted) for (const m of sculpted) h.add(m);
  else {
    const skull = at(mesh(ico(6.8, 2), furMat), 1.8, 6, 0);
    skull.scale.set(1.4, 1, 0.82);
    h.add(skull);
    const throat = at(mesh(ico(4.2, 1), belly), 5.2, 2.7, 0);
    throat.scale.set(1.35, 0.6, 0.95);
    h.add(throat);
  }
  const lk = 1 + 0.55 * K.lips;
  for (const [x, y, r, w] of [[10.5, 4.6, 1.25, 5.2], [10.1, 2.5, 1.4, 5.6]]) {
    const lip = at(mesh(new THREE.CapsuleGeometry(r, w, 3, 8), acc), x, y + (y > 3.5 ? 1 : -1) * (lk - 1) * 0.8, 0);
    lip.rotation.x = Math.PI / 2;
    lip.scale.set(lk, 1, lk);
    h.add(lip);
  }
  const mouth = c.jaw(mesh(ico(1.3, 1), 0x2a0e10), 11, 3.55, 0, 'gape');
  mouth.scale.set(0.5, 0.65, 2.1);
  c.model.ballEyes(c.a, furMat, { x: 6.9, y: 7.8, z: 4.2, r: 2.4, yaw: 0.8 });
  for (const s of [-1, 1]) {
    // three gill slits curving behind the eye
    const gill = new THREE.Color(fur).multiplyScalar(0.4).getHex();
    for (let k = 0; k < 3; k++) {
      const g = at(mesh(new THREE.TorusGeometry(3.2, 0.26, 3, 8, 1.4), gill), -3.6 - k * 1.25, 5.1, s * 4.85);
      g.rotation.z = -0.7;
      h.add(g);
    }
  }
  Object.assign(c, { faceW: 0, topY: 12.2, earX: -3.8, earZ: 4, pivot: 7 });
}

// the procedural skull: a stepped brow ridge over the eyes and full cheeks
// give it structure; then the kind's snout or beak, and the jaw / chin
function blockHead(c) {
  const { h, kind, furMat } = c;
  const skull = at(mesh(ico(6.5, 2), furMat), 0, 6, 0);
  skull.scale.set(kind === 'owl' ? 1 : 0.95, kind === 'owl' ? 1.1 : 1, kind === 'owl' ? 1.1 : 1.02);
  h.add(skull);
  for (const s of [-1, 1]) { const b = blk(3, 1.2, 2.8, 4.3, 9.2, s * 1.9, furMat); b.rotation.x = s * 0.12; h.add(b); }
  h.add(blk(2.2, 0.9, 1.4, 4.5, 8.95, 0, furMat));
  for (const s of [-1, 1]) {
    const cheek = at(mesh(ico(2.4, 1), furMat), 3.2, 3.8, s * 4.3);
    cheek.scale.set(1, 0.85, 0.9);
    h.add(cheek);
    c.cheeks.push(cheek);
  }
  // the jaw / chin (dog, bear and cat kinds: a lower jaw block, fangs)
  const lower = [];
  SNOUTS[kind]?.(c, lower);
  c.jaw(mesh(ico(3.4, 1), furMat), 1.5, 1.2, 0, 'drop', lower); // jaw / chin
}
// each kind's snout or beak on the procedural skull (lower: pieces for the
// jaw); sets where the snout starts
const SNOUTS = {
  fox: dogSnout, wolf: dogSnout,
  bear: bearSnout, panda: bearSnout,
  // whisker pads under a bridge, a pink nose, fangs, a small chin
  cat: (c, lower) => {
    const { h, belly } = c;
    for (const s of [-1, 1]) h.add(blk(3.4, 2.4, 3.3, 6.3, 3.0, s * 1.6, belly));
    h.add(blk(3.6, 1.4, 3.4, 5.6, 4.7, 0, belly));
    addNose(c, blk(1.2, 1.0, 1.8, 7.9, 4.8, 0, 0xe07a8a));
    catFangs(c);
    lower.push(blk(2.8, 1.1, 3.2, 5, -0.1, 0, belly));
    c.pivot = 4.2;
  },
  boar: (c) => {
    const s = at(mesh(cyl(3, 3.3, 4, 6), 0xd89a8a), 7.5, 3.6, 0); s.rotation.z = Math.PI / 2; c.h.add(s);
    boarNostrils(c, 9.6, 3.6);
    boarTusks(c);
    c.pivot = 5;
  },
  rabbit: (c) => {
    c.h.add(at(mesh(ico(2.4), c.belly), 5.6, 3.6, 0));
    addNose(c, at(mesh(ico(1), 0xf2a0b0), 7.6, 4.4, 0));
    rabbitIncisors(c);
    c.pivot = 4;
  },
  owl: (c) => {
    const bk = 1 + 0.5 * c.K.beak;
    const beak = at(mesh(cone(1.5, 4 * bk, 4), 0xe0a020), 7.2, 4.2 - (bk - 1) * 1.2, 0); beak.rotation.z = Math.PI * (0.62 + 0.1 * c.K.beak);
    addNose(c, beak);
    // a small lower beak that opens when it calls
    const lb = c.jaw(mesh(cone(0.9, 2.2, 4), 0xc88e22), 5.9, 3.0, 0, 'hinge');
    lb.rotation.z = -Math.PI / 2; lb.position.x = 1.1;
    c.faceW = 12; c.pivot = 5.4;
  },
  hawk: hawkBeak,
};
// a stepped snout narrowing to a blocky nose, fangs under it
function dogSnout(c, lower) {
  const { h, kind, belly } = c;
  const k = kind === 'wolf' ? 10 / 9 : 1, r = kind === 'wolf' ? 1.15 : 1;
  h.add(blk(3.6 * k, 4.2 * r, 5.4 * r, 3.8 + 1.8 * k, 3.4, 0, belly));
  h.add(blk(2.8 * k, 3.2 * r, 4.0 * r, 3.8 + 5 * k, 3.5, 0, belly));
  h.add(blk(2.0 * k, 2.2 * r, 2.8 * r, 3.8 + 7.4 * k, 3.6, 0, belly));
  addNose(c, blk(1.4, 1.2, 1.8, 3.9 + 8.4 * k, 4.3, 0, 0x1a1210));
  for (const s of [-1, 1]) h.add(c.tooth(blk(0.5, 1.1, 0.5, 3.8 + 5.9 * k, 1.5 + 0.15 * r, s * 1.3 * r, belly, DIAG)));
  lower.push(blk(6 * k, 1.4, 3.4 * r, 5.2 * k, 0.1, 0, belly));
  for (const s of [-1, 1]) lower.push(c.tooth(blk(0.45, 0.8, 0.45, 7.6 * k, 1.0, s * 1.0 * r, belly, DIAG)));
  c.pivot = 3.8;
}
// a stepped muzzle and a blocky nose; a lower jaw under it
function bearSnout(c, lower) {
  const mc = panda(c.kind) ? 0xffffff : c.belly;
  c.h.add(blk(4.2, 4, 6, 5.6, 3.5, 0, mc));
  c.h.add(blk(1.6, 3, 4.6, 8.4, 3.4, 0, mc));
  addNose(c, blk(1.4, 1.4, 2.6, 9.4, 4.4, 0, 0x1a1210));
  lower.push(blk(3.4, 1.2, 4.4, 4.4, 0.2, 0, mc));
  c.pivot = 3.6;
}
// a hooked beak (a tapering tube curling down into the hook) over a small
// lower mandible, a waxy cere at its base, a hard brow
function hawkBeak(c) {
  const { h, furMat } = c;
  const hk = c.K.beak; // -1 a short straight bill .. 1 a deep hook
  h.add(at(mesh(ico(1.9, 1), 0xf2c448), 4.9, 4.9, 0));
  addNose(c, mesh(taperTube([[4.6, 4.9], [6.8, 5.1 + hk * 0.2], [8.6, 4.7 + hk * 0.3], [9.8 - hk * 0.2, 3.7 - hk * 0.1], [10.3 - hk * 0.5, 2.5 - hk * 0.9], [9.9 - hk * 1.1, 1.5 - hk * 1.4]],
    [2, 1.75, 1.35, 0.95, 0.55, 0.08], 0.78), BEAK));
  // (the lower mandible hinges at its base)
  c.jaw(mesh(taperTube([[0, 0], [2, -0.3], [3.6, -0.2]], [1.5, 0.9, 0.2], 0.8), 0xc88e22), 4.8, 3.3, 0, 'hinge');
  for (const s of [-1, 1]) {
    const ridge = at(mesh(boxG(3.6, 1.1, 2.6), furMat), 5.3, 9.3, s * 2.5);
    ridge.rotation.set(-s * 0.3, s * 0.2, -0.25);
    h.add(ridge);
    const ridge2 = at(mesh(boxG(2.2, 0.8, 2.0), furMat), 6.6, 8.9, s * 2.3);
    ridge2.rotation.set(-s * 0.3, s * 0.2, -0.45);
    h.add(ridge2);
  }
  c.faceW = 11; c.pivot = 4.4;
}

// ---- the mouth: a dark inside, a tongue on the jaw, teeth along the top
// (hidden while it's shut: a voice line or voice chat opens it), and the
// sculpt's fangs, snaggletooth and a tongue sticking out
// [front of the mouth's back, its front, the gap's height, half width]
// (a sculpted head's rig says its own)
const MOUTHS = {
  fox: [5, 11.2, 1.05, 1.25], wolf: [5, 12.2, 1.05, 1.45], bear: [4.2, 8.6, 1.25, 1.9], panda: [4.2, 8.6, 1.25, 1.9], cat: [4.6, 7.6, 1.5, 1.15],
  boar: [4.4, 8.6, 0.95, 1.7], rabbit: [4.2, 6.8, 1.4, 0.95], croc: [4, 15.4, 1.95, 2.5], frog: [-1, 7, 1.95, 5.2], hawk: [5.2, 8, 3.15, 0.75], owl: [5.6, 7.4, 3.2, 0.7],
};
function addMouth(c, spec) {
  if (!spec) return;
  const { h, K, kind } = c;
  const [x0, x1, y, w0] = spec, w = w0 * (1 + 0.35 * K.mouthW), len = x1 - x0;
  const beak = kind === 'hawk' || kind === 'owl';
  h.add(blk(len, 0.9, w * 2, (x0 + x1) / 2, y + 0.1, 0, 0x3a0e14));
  if (!beak && kind !== 'frog' && kind !== 'croc') {
    for (const s of [-1, 1]) for (let i = 0; i < 3; i++) h.add(c.tooth(blk(0.45, 0.7, 0.45, x0 + len * (0.3 + 0.24 * i), y - 0.05, s * w * 0.72, IVORY, DIAG)));
  }
  const main = (beak ? c.model.jaws.find((j) => j.how === 'hinge') : null) || c.model.jaws.find((j) => j.how === 'drop');
  if (main) tongue(c, main.g, x0, x1, y, w, len);
  if (K.fangs > 0 && !beak) {
    const fl = 1.2 + K.fangs * 2.4;
    for (const s of [-1, 1]) h.add(c.tooth(blk(0.55, fl, 0.55, x1 - 1.6, y - fl / 2 + 0.5, s * w * 0.55, IVORY, DIAG)));
  }
}
// on the moving jaw (g): the tongue, one hanging out (sculpt), a snaggletooth
function tongue(c, g, x0, x1, y, w, len) {
  const K = c.K, gx = g.position.x, gy = g.position.y;
  g.add(blk(len * 0.7, 0.45, w * 1.15, (x0 + x1) / 2 - 0.4 - gx, y - 0.3 - gy, 0, 0xe0607a)); // the tongue
  if (K.tongue > 0) {
    // hanging out of the side of the mouth
    const tl = 1.5 + K.tongue * 4.5;
    const t = blk(tl, 0.35, Math.min(2.2, w * 1.1), x1 - 0.6 + tl / 2 - gx, y - 0.45 - gy - K.tongue * 0.6, w * 0.35, 0xe0607a);
    t.rotation.z = -0.25 - K.tongue * 0.35; t.rotation.y = -0.25;
    g.add(t);
  }
  if (K.snaggle) g.add(c.tooth(blk(0.6, 2.2, 0.6, x1 - 1.3 - gx, y + 0.7 - gy, w * 0.55, IVORY)));
}

// ---- the sculpt: teeth, tusks and cheeks sized, an under / overbite
function sculptMouth(c) {
  const K = c.K;
  const tk = K.teeth <= -0.95 ? 0.001 : 1 + 0.75 * K.teeth;
  for (const t of c.teeth) t.scale.multiplyScalar(tk);
  const uk = K.tusks <= -0.95 ? 0.001 : 1 + 0.8 * K.tusks;
  for (const t of c.tusks) t.scale.multiplyScalar(uk);
  for (const ch of c.cheeks) ch.scale.multiplyScalar(1 + 0.45 * K.cheeks);
  for (const j of c.model.jaws) {
    // under / overbite: the jaw slides forward or back and drops a little
    if (j.how === 'drop') { j.g.position.x += K.jaw * 1.2; j.g.position.y -= Math.abs(K.jaw) * 0.35; j.y = j.g.position.y; }
  }
}

// The whole snout stretched (the sculpt's length, width and slope): every
// part in front of the pivot and under the brow, a jaw's pieces too.
// Returns the tip of the snout ({x, y}, head space) or null.
function stretchSnout(c) {
  const K = c.K;
  if (!(K.snoutLen || K.snoutW || K.snoutH || K.noseSize || K.nose !== 'auto' || K.whiskLen > -1)) return null;
  const st = {
    kL: 1 + 0.5 * K.snoutLen, kW: 1 + 0.35 * K.snoutW, slope: -K.snoutH * 0.22,
    brow: c.kind === 'croc' ? 9 : 7.6, pivot: c.pivot, bb: new THREE.Box3(), maxX: -Infinity, tipY: 0,
  };
  const jawGroups = new Set(c.model.jaws.map((j) => j.g));
  for (const o of [...c.h.children]) {
    if (c.model.fishEyes?.some((e) => e.g === o)) continue;
    if (jawGroups.has(o)) {
      for (const p of o.children) stretchPart(st, p, o.position.x, o.position.y);
      // the jaw group itself follows its front
      continue;
    }
    stretchPart(st, o, 0, 0);
  }
  return Number.isFinite(st.maxX) ? { x: st.maxX, y: st.tipY } : null;
}
// (px, py: the parent's offset in the head, for a jaw's pieces)
function stretchPart(st, o, px, py) {
  const { kL, kW, slope, brow, pivot, bb } = st;
  if (o.isMesh) { o.geometry.computeBoundingBox(); bb.copy(o.geometry.boundingBox); } else bb.makeEmpty().expandByPoint(new THREE.Vector3());
  const cx = px + o.position.x + (o.isMesh ? (bb.min.x + bb.max.x) / 2 * o.scale.x : 0);
  const cy = py + o.position.y;
  if (cx <= pivot || cy > brow) return;
  const t = cx - pivot;
  o.position.x = pivot + (o.position.x + px - pivot) * kL - px;
  o.position.y += t * kL * slope;
  o.position.z *= kW;
  o.scale.x *= kL; o.scale.z *= kW;
  if (o.isMesh && cy + t * kL * slope < brow) {
    const fx = px + o.position.x + bb.max.x * o.scale.x;
    if (fx > st.maxX) { st.maxX = fx; st.tipY = cy + t * kL * slope; }
  }
}

// the nose: bigger or smaller, or swapped for another kind (at the snout's
// tip when the head's own is a beak or there is none)
function swapNose(c, tip) {
  const { K, kind, nose } = c;
  const nk = 1 + 0.6 * K.noseSize;
  for (const n of nose) n.scale.multiplyScalar(nk);
  if (K.nose === 'auto' || kind === 'fish') return;
  const p = new THREE.Vector3();
  for (const n of nose) p.add(n.position);
  if (nose.length) p.divideScalar(nose.length);
  if (kind === 'hawk' || kind === 'owl' || kind === 'croc' || !nose.length) { p.set(tip ? tip.x - 0.6 : 8, tip ? tip.y + 0.6 : 4.5, 0); }
  const nx = Math.max(p.x, tip ? tip.x - 0.4 : p.x) + 0.3;
  for (const n of nose) if (kind !== 'hawk' && kind !== 'owl') n.scale.multiplyScalar(0.001);
  NOSES[K.nose]?.(c.h, nx, p.y, 0.9 * nk);
}
// the swapped-in noses at (x, y) on the head, ns: their size
const NOSES = {
  clown: (h, x, y, ns) => h.add(at(mesh(ico(1.7 * ns, 1), 0xe8241c), x + 0.6, y, 0)),
  button: (h, x, y, ns) => { const b = at(mesh(ico(0.95 * ns, 1), 0x1a1210), x + 0.2, y, 0); b.scale.set(0.8, 0.8, 1.15); h.add(b); },
  pig: (h, x, y, ns) => {
    const p = at(mesh(cyl(1.5 * ns, 1.6 * ns, 1.2, 8), 0xe89aa0), x + 0.4, y - 0.2, 0); p.rotation.z = Math.PI / 2; h.add(p);
    for (const d of [-1, 1]) h.add(at(mesh(boxG(0.4, 0.8 * ns, 0.5 * ns), 0x5a2a2a), x + 1, y - 0.2, d * 0.55 * ns));
  },
  heart: (h, x, y, ns) => {
    for (const d of [-1, 1]) h.add(at(mesh(ico(0.8 * ns, 1), 0xe0507a), x + 0.2, y + 0.25 * ns, d * 0.55 * ns));
    const v = at(mesh(cone(1.05 * ns, 1.3 * ns, 4), 0xe0507a), x + 0.2, y - 0.6 * ns, 0); v.rotation.z = Math.PI; v.rotation.y = DIAG; h.add(v);
  },
};

// whiskers: a cat's, or grown by anyone (sculpt); sprung, so they sway
// (W: a sculpted head's whisker pads [x, y, z])
function addWhiskers(c, tip, W) {
  const { h, K, kind } = c;
  const cat = kind === 'cat';
  const wl = cat ? 5 * (1 + 0.6 * K.whiskLen) : Math.max(0, K.whiskLen) * 7;
  if (!(wl > 0.3 && kind !== 'fish' && kind !== 'hawk' && kind !== 'owl')) return;
  const n = 1 + Math.round(K.whiskN * 3);
  const [wx, wy, wz] = whiskerPads(c, tip, W);
  const thin = c.sculpted; // (a sculpted head's are finer)
  for (const s of [-1, 1]) {
    const root = at(new THREE.Group(), wx, wy, s * wz);
    root.rotation.y = -s * 0.28; // (swept a little back, out from the muzzle)
    const piv = new THREE.Group();
    root.add(piv);
    for (let i = 0; i < n; i++) {
      const dy = n === 1 ? 0 : (i / (n - 1) - 0.5) * 1.3;
      const wsk = at(mesh(boxG(thin ? 0.12 : 0.22, thin ? 0.12 : 0.22, wl), cat ? 0xffffff : 0xf0ece4), 0, dy, s * wl / 2);
      // fanned out: the upper ones up, the lower ones down (never crossing)
      wsk.rotation.x = s * (-dy * 0.45 + K.whiskDroop * 0.45);
      piv.add(wsk);
    }
    h.add(root);
    c.model.ears.push({ g: piv, side: s, flop: 0.35, x: { a: 0, v: 0 }, z: { a: 0, v: 0 }, whisker: true });
  }
}
// where the whiskers grow: the sculpted head's pads, else back from the
// snout's tip, else the kind's muzzle
function whiskerPads(c, tip, W) {
  const k = 1 + 0.35 * c.K.snoutW;
  if (W) return [W[0], W[1], W[2] * k];
  const { kind, pivot } = c, wz = (WHISKER_Z[kind] ?? 2.2) * k;
  if (tip) return [pivot + (tip.x - pivot) * 0.72, tip.y - 0.6, wz];
  return [WHISKER_X[kind] ?? pivot + 3.5, kind === 'cat' ? 3.4 : 3.6, wz];
}
// the kinds' whisker pads: how far forward, how far out
const WHISKER_X = { cat: 7.4, croc: 12, frog: 6.4 };
const WHISKER_Z = { cat: 3, frog: 3.2, croc: 2.6, bear: 2.8, panda: 2.8 };

// ears / horns (pointy and long ears hang on sprung pivots at their base);
// ear tufts, head fins and crests are cards (render/cards.js). Everything
// added from here on is ear, sized by the ears slider. Returns the sculpt's
// length factor.
function addEars(c) {
  const { h, K, a } = c;
  const earFrom = h.children.length;
  const ears = a.ears;
  const flopK = Math.max(0.1, 1 + 0.9 * K.earDroop);
  const sprung = (piv, s, flop) => { h.add(piv); c.model.ears.push({ g: piv, side: s, flop: flop * flopK, x: { a: 0, v: 0 }, z: { a: 0, v: 0 } }); };
  // the sculpted ears / horns / antlers (tools/beastparts), in the same
  // places and on the same springs as the blocks
  const earCol = ears === 'round' && a.head === 'panda' ? c.acc : c.fur;
  for (const s of [-1, 1]) {
    const sculptedEar = authored(`ears.${ears}.${SIDE[s]}`, (r) => (r === 'inner' ? c.acc : r === 'horn' ? 0xece2c8 : r === 'antler' ? 0xd8c6a0 : FIXED[r] ?? earCol));
    if (sculptedEar) placeSculptedEar(c, s, sculptedEar, sprung);
    else BLOCK_EARS[ears]?.(c, s, sprung);
  }
  return sculptEars(c, earFrom);
}
function placeSculptedEar(c, s, parts, sprung) {
  const { earX, earZ, topY } = c, hung = HUNG_EARS[c.a.ears];
  if (hung) {
    const [dx, dy, z, tilt, flop] = hung;
    const piv = at(new THREE.Group(), earX + dx, topY - dy, s * (z ?? earZ));
    const e = new THREE.Group(); e.rotation.x = s * tilt; piv.add(e);
    for (const m of parts) e.add(m);
    sprung(piv, s, flop);
    return;
  }
  // round, small: set into the skull; horns and antlers grow from it
  const [dx, dy, dz, tilt] = SET_EARS[c.a.ears] || [0, 0, 0.4, 0];
  const g = at(new THREE.Group(), earX - dx, topY - dy, s * (earZ + dz));
  g.rotation.x = s * tilt;
  for (const m of parts) g.add(m);
  c.h.add(g);
}
// the sculpted ears on springs: [x, down, z (null: the head's), tilt, flop]
const HUNG_EARS = { pointy: [0.5, 1.5, null, 0.25, 0.45], long: [-0.5, 1, 2.6, 0.18, 1.5] };
// and set into the skull: [back, down, out, tilt]
const SET_EARS = { small: [0.5, 0, 0.4, 0.6], antlers: [0, 0, 0.4, 0.35], round: [0, 0.6, 0.8, 0.35] };
// the procedural ears, one side (s)
const BLOCK_EARS = {
  // layered blocks stepping in to the tip, the inner ear in front
  pointy: (c, s, sprung) => {
    const { fur, acc } = c;
    const piv = at(new THREE.Group(), c.earX + 0.5, c.topY - 1.5, s * c.earZ);
    const e = new THREE.Group(); e.rotation.x = s * 0.25; piv.add(e);
    e.add(blk(1.6, 2.6, 3.8, 0, 1.1, 0, fur), blk(1.3, 2.2, 2.7, 0, 3.4, 0, fur), blk(1.0, 1.8, 1.5, 0, 5.3, 0, fur));
    e.add(blk(0.4, 3.0, 2.3, 0.8, 1.8, 0, acc), blk(0.4, 1.6, 1.3, 0.62, 3.9, 0, acc));
    sprung(piv, s, 0.45);
  },
  round: (c, s) => c.h.add(at(mesh(ico(2.4), c.a.head === 'panda' ? c.acc : c.fur), c.earX, c.topY, s * (c.earZ + 1))),
  long: (c, s, sprung) => {
    const { fur, acc } = c;
    const piv = at(new THREE.Group(), c.earX - 0.5, c.topY - 1, s * 2.6);
    const e = new THREE.Group(); e.rotation.x = s * 0.18; piv.add(e);
    e.add(blk(2.6, 7.4, 3.4, 0, 3.7, 0, fur), blk(2.4, 5.6, 3.8, 0, 10.2, 0, fur), blk(2.0, 1.4, 2.8, 0, 13.7, 0, fur));
    e.add(blk(0.6, 6.4, 1.8, 1.3, 4.2, 0, acc), blk(0.6, 4.4, 2.2, 1.2, 9.9, 0, acc));
    sprung(piv, s, 1.5);
  },
  small: (c, s) => {
    const ear = at(new THREE.Group(), c.earX - 0.5, c.topY, s * (c.earZ + 0.4)); ear.rotation.x = s * 0.6; c.h.add(ear);
    ear.add(blk(1.4, 2.2, 3.2, 0, -0.7, 0, c.fur), blk(1.1, 1.8, 1.8, 0, 1.2, 0, c.fur));
  },
  horns: (c, s) => {
    const horn = at(mesh(cone(1.6, 8, 5), 0xece2c8), c.earX, c.topY + 2, s * (c.earZ + 1)); horn.rotation.x = s * 0.7; horn.rotation.z = 0.3; c.h.add(horn);
  },
  antlers: (c, s) => {
    const g = at(new THREE.Group(), c.earX, c.topY, s * c.earZ);
    g.rotation.x = s * 0.45;
    const col = 0xd8c6a0;
    g.add(at(mesh(cyl(0.6, 0.8, 10, 4), col), 0, 5, 0));
    for (const [y, ang] of [[4, 0.9], [7, -0.9], [9.5, 0.7]]) {
      const tine = at(mesh(cyl(0.4, 0.55, 5, 4), col), 0, y, 0); tine.rotation.z = ang; tine.position.x = ang > 0 ? -1.6 : 1.6; g.add(tine);
    }
    c.h.add(g);
  },
};
// the ears slider sizes them; the sculpt stretches, widens, tilts and
// spreads each (a pivot at its base, so the springs keep working)
function sculptEars(c, earFrom) {
  const { h, K, a } = c;
  const earLen = 1 + 0.45 * K.earLen, earWid = 1 + 0.4 * K.earW;
  for (const o of h.children.slice(earFrom)) {
    o.scale.multiplyScalar(a.shape.ears);
    if (!(K.earLen || K.earW || K.earTilt || K.earSpread || K.earAsym || K.earDroop)) continue;
    const s = Math.sign(o.position.z) || 1;
    const base = at(new THREE.Group(), o.position.x, o.position.y, o.position.z);
    h.remove(o);
    o.position.set(0, 0, 0);
    o.scale.multiply(new THREE.Vector3(earWid, earLen, earWid));
    const asym = K.earAsym * s;
    base.rotation.set(s * (K.earSpread * 0.5 + Math.max(0, K.earDroop) * 0.35 + Math.max(0, asym) * 0.6), 0, -K.earTilt * 0.45 + asym * 0.25);
    base.add(o);
    h.add(base);
  }
  return earLen;
}

// ---- the procedural limbs (no sculpted piece for the slot)
// shoulder cap, upper arm with the biceps forward and triceps back; a
// forearm meaty below the elbow, narrow at the wrist (armU, armF: lengths)
function blockArm(sh, elbow, armU, armF, limb) {
  const delt = at(mesh(ico(2.7, 1), limb), 0, -0.4, 0);
  delt.scale.set(1.05, 0.95, 1);
  sh.add(delt);
  sh.add(mesh(sculptGeo(armU + 0.4, [[0, 0.3], [0.04, 2.1], [0.3, 2.2], [0.55, 2], [0.85, 1.6], [1, 1.1]], { sx: 1, sz: 0.92, push: 0.45 }), limb));
  elbow.add(mesh(ico(1.55, 1), limb));
  elbow.add(mesh(sculptGeo(armF - 0.3, [[0, 1.3], [0.12, 1.85], [0.35, 1.95], [0.8, 1.3], [1, 1.05]], { sx: 1.05, sz: 0.9, push: 0.2 }), limb));
}
// paw: a padded palm, four curled fingers and a thumb around the grip
// (a raptor's hands are scaly, with talons): the sculpted hand, or blocks
function armPaw(a, side, hand, pawCol) {
  const paw = authored(`hand.std.${SIDE[side]}`, (r) => (r === 'paw' ? pawCol : r === 'nail' && a.head === 'hawk' ? TALON_CLAW : FIXED[r] ?? pawCol));
  if (paw) for (const m of paw) hand.add(m);
  else blockPaw(hand, side, pawCol, a.head === 'hawk');
}
// a padded palm, four curled fingers (knuckle, tip, claw) and a thumb
// round the grip; talons: a raptor's long claws
function blockPaw(hand, side, pawCol, talons) {
  const palm = at(mesh(ico(1.9, 1), pawCol), 0, -0.6, 0);
  palm.scale.set(1.15, 1, 0.8);
  hand.add(palm);
  for (let f = 0; f < 4; f++) {
    const fz = (f - 1.5) * 0.85;
    const knuckle = at(new THREE.Group(), 1.3, -1.6, fz);
    knuckle.add(digit(1.8, 0.55, pawCol, [0.9, -0.3, 0]));
    knuckle.add(at(mesh(boxG(0.9, 0.7, 0.75), pawCol), 0.1, 0.25, 0)); // knuckle
    const tip = at(new THREE.Group(), 1.6, -0.55, 0);
    tip.add(digit(1.3, 0.48, pawCol, [0.1, -1, 0]));
    const claw = at(mesh(boxG(0.36, talons ? 1.3 : 0.8, 0.36), 0x2a2420), 0.4, -1.4, 0); // claw
    claw.rotation.z = -0.35;
    tip.add(claw);
    knuckle.add(tip);
    hand.add(knuckle);
  }
  const thumb = at(new THREE.Group(), 0.6, -0.4, -side * 1.3);
  thumb.add(digit(1.9, 0.55, pawCol, [0.7, -0.4, -side * 0.5]));
  hand.add(thumb);
}
// hip ball into the pelvis, a thigh with the quads forward, a kneecap, the
// shin and the foot (L: the leg's measures)
function blockLeg(hip, knee, ankle, L, limb, acc) {
  const w = L.w / 2;
  hip.add(at(mesh(ico(w * 1.15, 1), limb), 0, -0.4, 0));
  hip.add(mesh(sculptGeo(L.thigh + 0.6, [[0, w * 0.5], [0.05, w * 1.12], [0.3, w * 1.2], [0.6, w * 1.02], [0.88, w * 0.78], [1, w * 0.6]],
    { sx: 1.05, sz: 0.95, push: w * 0.28 }), limb));
  knee.add(at(mesh(ico(w * 0.62, 1), limb), w * 0.35, 0, 0)); // kneecap
  // shin: calf muscle bulging at the back, slim above the ankle
  if (L.talon) {
    // a bare scaly shank under the feathered thigh
    knee.add(at(mesh(ico(w * 0.55, 1), TALON_SKIN), 0, -0.4, 0));
    knee.add(mesh(sculptGeo(L.shin, [[0, w * 0.5], [0.15, w * 0.48], [0.7, w * 0.36], [1, w * 0.34]], { sx: 1, sz: 0.9 }), TALON_SKIN));
  } else {
    knee.add(mesh(sculptGeo(L.shin, [[0, w * 0.62], [0.12, w * 0.85], [0.35, w * 0.95], [0.72, w * 0.58], [1, w * 0.48]],
      { sx: 1.08, sz: 0.9, push: -w * 0.32 }), limb));
  }
  if (L.talon) talonFoot(ankle);
  else if (L.hoof) hoofFoot(ankle, limb);
  else padFoot(ankle, acc);
}
// three long scaly toes forward, one back, black hooked talons
function talonFoot(ankle) {
  ankle.add(at(mesh(ico(1.5, 1), TALON_SKIN), 0.2, 0, 0));
  for (const [ang, len] of [[-0.45, 5.2], [0, 6], [0.45, 5.2], [Math.PI, 3.2]]) {
    const toe = at(new THREE.Group(), 0, -0.7, 0);
    toe.rotation.y = -ang;
    toe.add(digit(len, 0.75, TALON_SKIN, [1, -0.12, 0]));
    const claw = at(mesh(boxG(0.5, 2.1, 0.55), TALON_CLAW), len - 0.1, -0.9, 0); // a hooked claw in two blocks
    claw.rotation.z = -Math.PI / 2 - 0.9;
    toe.add(claw);
    const hook = at(mesh(boxG(0.4, 1.1, 0.45), TALON_CLAW), len + 0.3, -1.9, 0);
    hook.rotation.z = 0.3;
    toe.add(hook);
    ankle.add(toe);
  }
}
// cloven hoof: two toes with a groove, a fetlock tuft above
function hoofFoot(ankle, limb) {
  for (const z of [-0.95, 0.95]) {
    const toe = at(mesh(cyl(1.15, 1.45, 3, 6), 0x2a2420), 0.7, -0.1, z);
    toe.scale.set(1.35, 1, 0.85);
    ankle.add(toe);
  }
  ankle.add(at(mesh(ico(1.7, 1), limb), 0, 1.6, 0));
}
// padded foot with three toes and claws
function padFoot(ankle, acc) {
  const sole = at(mesh(ico(2.4, 1), acc), 1.5, -0.3, 0);
  sole.scale.set(1.6, 0.62, 1.05);
  ankle.add(sole);
  ankle.add(at(mesh(ico(1.4, 1), acc), -0.6, 0.2, 0)); // heel
  // three blocky toes: a toe, a knuckle on top, a claw
  for (let f = 0; f < 3; f++) {
    const z = (f - 1) * 1.5;
    ankle.add(at(mesh(boxG(2.2, 1.2, 1.3), acc), 4.3, -0.6, z));
    ankle.add(at(mesh(boxG(1.1, 0.5, 1.1), acc), 3.9, 0.15, z));
    const claw = at(mesh(boxG(1.3, 0.45, 0.55), 0xe8e0cc), 5.8, -0.85, z);
    claw.rotation.z = -0.35;
    ankle.add(claw);
  }
}

// ---- update's per-frame scratch (one beast at a time: no per-frame objects)
// FR: the frame's motion, handed between update's phases (frameMotion)
// ---- ball eyes (AnimalModel.ballEyes): the pupil's shape, an eyeball,
// its painted pupil, a heavy lid, a visor across both
function ballPupilShape(a, K) {
  return K.pupil !== 'auto' ? K.pupil : a.eyes === 'dots' ? 'dot' : a.eyes === 'angry' ? 'slit' : 'round';
}

// one eye (s: -1 / 1 for the sides; ub: its size, the head's scale and the
// eye style's), looking out and forward, with its golden eyeball (or the
// iris colour; white googly)
function eyeball(a, K, spec, s, ub) {
  const { x, y, z, r, yaw } = spec;
  const u = r / 2.4;
  const ek = ub * (1 + 0.4 * K.eyeSize) * (1 + 0.3 * K.eyeAsym * s) * (K.googly ? 1.2 : 1);
  const eye = at(new THREE.Group(), x, y + (K.eyeY * 1.6 + s * K.eyeAsymY * 0.9) * u, s * (z + K.eyeGap * 1.2 * u));
  eye.rotation.set(s * K.eyeTilt * 0.3, s * yaw, 0); // looking out and forward
  eye.scale.setScalar(ek);
  eye.add(mesh(ico(2.4, 1), K.googly ? 0xffffff : K.iris >= 0 ? K.iris : a.eyes === 'angry' ? 0xffc21a : 0xe8a838));
  return eye;
}

// the painted pupil on the eyeball's front (and its radius)
function ballPupil(a, K, s, pmat) {
  const pr = (a.eyes === 'dots' ? 1.0 : 1.55) * (1 + 0.5 * K.pupilSize) * (K.googly ? 1.05 : 1);
  const pupil = new THREE.Mesh(new THREE.PlaneGeometry(pr * 2, pr * 2), pmat);
  pupil.position.set(0, 0, s * 2.3);
  if (s < 0) pupil.rotation.y = Math.PI;
  return { pupil, pr };
}

// a heavy lid when cross or sleepy: half closed, slanting down at the
// front when cross (null: none)
function heavyLid(a, K, lidMat) {
  const lidK = a.eyes === 'sleepy' ? 1 : a.eyes === 'angry' ? 0.6 : 0;
  const lidAmt = K.googly ? 0 : Math.min(1.2, Math.max(0, lidK + K.lids * 0.6));
  if (!(lidAmt > 0.05)) return null;
  const lid = at(mesh(ico(2.8, 1), lidMat), 0, 2.2 - lidAmt * 1.0, 0);
  lid.scale.set(1.05, 0.55, 1.05);
  lid.rotation.z = -0.45 * (a.eyes === 'angry' ? 1 : 0) - K.lidTilt * 0.45;
  return lid;
}

function eyeVisor(h, x, y, z, u) {
  const w = 2 * z + 2.8 * u;
  h.add(at(mesh(boxG(4 * u, 2.8 * u, w), 0x1b1f26), x - 0.7 * u, y - 0.1, 0));
  h.add(at(mesh(new THREE.BoxGeometry(4.2 * u, 0.8 * u, w + 0.2), 0xff3b3b), x - 0.7 * u, y - 0.1, 0));
}

// ---- tails (AnimalModel.buildTail)
// A tail's segments: the joint radii, colours, the first segment's angle
// off the rump and how much each joint curls. (The tail slider stretches
// the segments; a fan's feathers and a fish tail's fin are cards,
// render/cards.js)
function tailSpec(t, fur, belly, acc) {
  const SPEC = {
    bushy: { len: 5, r: [1.6, 3.2, 4, 3.4, 0.3], col: [fur, fur, fur, belly], base: -1.9, curl: -0.1, sides: 5 },
    long: { len: 5, r: [1.8, 1.6, 1.45, 1.3, 1.2], col: [fur, fur, fur, acc], base: -2.2, curl: -0.08, sides: 5 },
    thin: { len: 3.2, r: [0.9, 0.8, 0.65, 0.5], col: [fur, fur, fur], base: -2.4, curl: -0.15, sides: 4 },
    lizard: { len: 6, r: [4, 3, 2, 1.1, 0.15], col: [fur, fur, fur, fur], base: -1.35, curl: 0.04, sides: 5, spikes: true },
    feathers: { len: 11, r: [0, 0], col: [fur], base: -2.3, curl: 0, fan: true },
    fishtail: { len: 4.2, r: [3.4, 2.6, 1.6, 0.9], col: [fur, fur, fur], base: -1.75, curl: 0.1, sides: 7 },
  };
  return SPEC[t] || SPEC.long;
}

// what segment i of a tail is made of, hung on its joint (seg): a fan's
// rump, a sculpted part, or a tapered tube (with a spike on a lizard's)
function tailPiece(seg, sp, t, i, len, thick, fur, belly, acc) {
  if (sp.fan) {
    seg.add(at(mesh(ico(2.2, 1), fur), 0, -0.6, 0)); // the rump the fan grows from
    return;
  }
  if (beastPart(`tail.${t}.${i}`)) {
    const col = sp.col[i];
    for (const m of authored(`tail.${t}.${i}`, (r) => (r === 'tip' ? belly : r === 'accent' ? acc : FIXED[r] ?? col),
      { scale: [thick, len / REF_TAIL_LEN[t], thick] })) seg.add(m);
    return;
  }
  const piece = at(mesh(cyl(sp.r[i] * thick, sp.r[i + 1] * thick, len + 0.6, sp.sides), sp.col[i]), 0, -len / 2, 0);
  if (t === 'fishtail') piece.scale.set(1.25, 1, 0.7); // flat side to side, deep in the tail's plane
  seg.add(piece);
  if (sp.spikes) {
    const o = at(mesh(cone(0.9, 2.4, 3), acc), -sp.r[i] * thick * 0.75, -len / 2, 0);
    o.rotation.z = Math.PI / 2;
    seg.add(o);
  }
}

// ---- deaths (AnimalModel.updateDeath): how the body falls, per variant
const unit = (v) => Math.min(1, v);
const DEATHS = {
  blown(m, d, s, dt, t) {
    if (!s.onGround && t < 2.5) {
      // airborne: tumble end over end
      m.pose.rotation.x += d.spin.x * dt;
      m.pose.rotation.y += d.spin.y * dt;
      m.pose.rotation.z += d.spin.z * dt;
    } else {
      // landed: settle flat, keeping the heading we tumbled to
      const target = d.dir * 1.5; // on the back (or front)
      m.pose.rotation.x *= 1 - unit(dt * 6);
      m.pose.rotation.z += (nearestTurn(m.pose.rotation.z, target) - m.pose.rotation.z) * unit(dt * 7);
    }
    m.torso.rotation.z = d.dir * 0.3;
  },
  // knees buckle, then fall forward onto the face
  crumple(m, d, s, dt, t) {
    const a = unit(t / 0.35), b = unit(Math.max(0, t - 0.3) / 0.45);
    for (const leg of m.legs) { leg.hip.rotation.z = 1.4 * a; leg.knee.rotation.z = -2.2 * a; }
    m.torso.rotation.z = -0.5 * a;
    m.pose.rotation.z = -1.45 * b * b;
    m.pose.rotation.x = 0;
  },
  // twist around and topple backwards
  spin(m, d, s, dt, t) {
    const a = unit(t / 0.7);
    m.pose.rotation.y = a * 2.6 * (d.spin.y > 0 ? 1 : -1);
    m.pose.rotation.z = 1.45 * a * a;
    m.pose.rotation.x = 0;
  },
};

// ---- the skinned body (AnimalModel.buildSkin)
const _sko = new THREE.Vector3(), _skp = new THREE.Vector3(), _sky = new THREE.Vector3();

// plain parts that can share a material: all but the colour alike
function plainSig(mt) {
  return [mt.type, mt.flatShading, mt.side, mt.emissive?.getHex(), mt.emissiveIntensity, mt.shininess, mt.specular?.getHex(), bevelOf(mt)?.join(','), mt.normalMap?.uuid, skinOf(mt)?.detail?.uuid, skinOf(mt)?.k].join('|');
}

// the attributes a material's skinned mesh keeps: those all its parts have
// (a tinted one makes its own colours), and the skin maps' uv sets if any
// part has them (zeros added to the parts without)
function skinAttrs(list, tinted) {
  const attrs = ['position', 'normal', 'uv', ...[...(tinted ? [] : ['color']), 'aCard', ...BOX_ATTRS].filter((k) => list.every(([m]) => m.geometry.getAttribute(k)))];
  for (const k of SKIN_UVS) {
    if (!list.some(([m]) => m.geometry.getAttribute(k))) continue;
    attrs.push(k);
    for (const [m] of list) if (!m.geometry.getAttribute(k)) m.geometry.setAttribute(k, new THREE.BufferAttribute(new Float32Array(m.geometry.attributes.position.count * 2), 2));
  }
  return attrs;
}

// the joints a bone's part blends across: [where, radius, axis, the other
// bone] for its own (to the bone above) and its children's
function skinJoints(bone, { parentBone, kids, blendR, jointOf }) {
  const joints = [];
  const up = parentBone.get(bone);
  if (up && blendR(bone)) joints.push([...jointOf(bone, blendR(bone)), up]);
  for (const c of kids.get(bone) || []) if (blendR(c)) joints.push([...jointOf(c, blendR(c)), c]);
  return joints;
}

// a sculpted part's vertices near its joint (to the bone above) or its
// children's follow both bones, the nearer joint's (AnimalModel.skinBlend)
function blendSkinJoints(pos, idx, w, bone, boneIndex, blend) {
  const joints = skinJoints(bone, blend);
  if (!joints.length) return;
  for (let i = 0; i < pos.count; i++) {
    _skp.fromBufferAttribute(pos, i);
    let best = 0, other = null;
    for (const [at, r, ax, b] of joints) {
      const d = ax ? Math.abs(_sko.copy(_skp).sub(at).dot(ax)) : _skp.distanceTo(at);
      const k = 0.5 * (1 - THREE.MathUtils.smoothstep(d, 0, r));
      if (k > best) { best = k; other = b; }
    }
    if (other) { idx[i * 4 + 1] = boneIndex.get(other); w[i * 4] = 1 - best; w[i * 4 + 1] = best; }
  }
}

const FR = {
  dt: 0, T: 0, idt: 0, sc: 1, air: false, vz: 0, fs: 0, ss: 0, move: 0, run: 0,
  yaw: 0, yawRate: 0, prevVz: 0, dFs: 0, dVb: 0, comp: 0, squash: 0,
  legRel: 0, legRate: 0, lc: 1, ls: 0, duty: 0, stride: 0, dx: 1, dz: 0, sw: 0, side: 0, back: 1, duck: 0, still: 1,
  groundDrop: 0, breath: 0, shift: 0, stepTwist: 0, pitch: 0, fl: 0, fside: 1, curl: 0, ak: 0, gun: 0, fore: 0,
};
// the staged poses' paws (AnimalModel.armTarget): each puts the paw's
// target in _v (chest space) and says whether it holds something there
const ARM_POSES = {
  // both hands up on the trophy's handles
  trophy: (m, arm, T) => { _v.set(4, arm.sh.position.y + 15 + Math.sin(T * 2.2) * 0.8, arm.side * 4.6); return true; },
  // the trophy in the left paw; the right fist up by the face, the middle
  // finger raised, jabbed out
  flip: (m, arm, T) => {
    if (arm.side <= 0) return ARM_POSES.trophy(m, arm, T);
    const jab = Math.max(0, Math.sin(T * 5)) ** 3;
    _v.set(arm.sh.position.x + 11 + jab * 3, arm.sh.position.y + 6 + jab, arm.sh.position.z * 0.8);
    return false;
  },
  // right arm straight up and out; left forearm across the face
  dab: (m, arm) => {
    if (arm.side > 0) _v.set(arm.sh.position.x + 5, arm.sh.position.y + 13, arm.sh.position.z + 12);
    else _v.set(arm.sh.position.x + 8, arm.sh.position.y + 7, -arm.sh.position.z * 0.6);
    return false;
  },
  // right arm straight out at the victim, left paw holding the belly
  point: (m, arm, T) => {
    if (arm.side > 0) _v.set(arm.sh.position.x + 30, arm.sh.position.y + 1 + Math.sin(T * 13) * 0.6, arm.sh.position.z * 0.5);
    else _v.set(m.B.r + 3, -m.chestY + 7 + Math.sin(T * 13) * 0.6, arm.side * 2);
    return false;
  },
  // paws on the hips
  bag: (m, arm) => { _v.set(0.5, -m.chestY + 4, arm.side * (m.B.rb + 2.2)); return false; },
  // fists pumping over the head, out of step with each other
  cheer: (m, arm, T) => { _v.set(arm.sh.position.x + 3, arm.sh.position.y + 13 + Math.sin(T * 9 + arm.side * 1.7) * 3, arm.sh.position.z + arm.side * 3.5); return false; },
  // paws up in front of the face, clapping
  clap: (m, arm, T) => {
    const open = Math.abs(Math.sin(T * 7.5));
    _v.set(arm.sh.position.x + 8, arm.sh.position.y + 8, arm.side * (0.9 + open * 4.5));
    return false;
  },
  // both paws clutching the bum
  ouch: (m, arm, T) => { _v.set(-m.B.rb - 1.5, -m.chestY + 3 + Math.sin(T * 7 + arm.side) * 0.8, arm.side * (m.B.hip + 2.5)); return false; },
  // hugging the knees
  sob: (m, arm) => { _v.set(m.B.r + 5, -m.chestY + 1 + (m.sobK || 0) * 0.8, arm.side * 2.5); return false; },
};

// EYE: updateEyes' spot to look at (tu, tv) and a googly disc's pull and
// jolt (gu, gv, au, av), in the eye's frame
const EYE = { tu: 0, tv: 0, gu: 0, gv: 0, au: 0, av: 0 };
// the gaze target g (world) in the head's frame (me: its matrix, ix..iz:
// the inverse squared axis lengths) -> the spot to look at, relative to
// the eyes' centre
function gazeSpot(E, g, me, ix, iy, iz) {
  const dx = g.x - me[12], dy = g.y - me[13], dz = g.z - me[14];
  const lx = (dx * me[0] + dy * me[1] + dz * me[2]) * ix - E.center.x;
  const ly = (dx * me[4] + dy * me[5] + dz * me[6]) * iy - E.center.y;
  const lz = (dx * me[8] + dy * me[9] + dz * me[10]) * iz - E.center.z;
  EYE.tu = lx > 0.5 ? Math.atan2(lz, lx) / 0.75 : (lz < 0 ? -1.3 : 1.3);
  EYE.tv = Math.atan2(ly, Math.hypot(lx, lz)) / 0.6;
}
// idle saccades (small darts around a target being watched); now and then
// a crazy pair splits up
function saccade(E, has, crazy, dt) {
  E.sac -= dt;
  if (E.sac <= 0) {
    const busy = has ? 0.18 : 1;
    E.sac = (0.25 + Math.random() * (has ? 1.2 : 2.4)) * (1 - crazy * 0.7);
    E.iu = (Math.random() * 2 - 1) * (0.45 + crazy * 0.7) * busy;
    E.iv = (Math.random() * 2 - 1) * (0.3 + crazy * 0.5) * busy;
    for (const e of E.eyes) { e.wu = Math.random() * 2 - 1; e.wv = Math.random() * 2 - 1; }
    E.split = !has && Math.random() < crazy * 0.3 ? 0.3 + Math.random() * 0.9 : 0;
  }
  if (E.split > 0) E.split -= dt;
}
// googly: gravity and the head's jolts, in the head's frame
function googlyJolt(E, me, iy, iz, dt) {
  EYE.gu = -me[10] * Math.sqrt(iz); EYE.gv = -me[6] * Math.sqrt(iy);
  if (!E.hp) E.hp = new THREE.Vector3(me[12], me[13], me[14]);
  const k = 1 / Math.max(dt, 1e-3);
  const vx = (me[12] - E.hp.x) * k, vy = (me[13] - E.hp.y) * k, vz = (me[14] - E.hp.z) * k;
  const ax = clamp(vx - E.hv.x, -600, 600), ay = clamp(vy - E.hv.y, -600, 600), az = clamp(vz - E.hv.z, -600, 600);
  E.hv.set(vx, vy, vz);
  E.hp.set(me[12], me[13], me[14]);
  EYE.au = (ax * me[8] + ay * me[9] + az * me[10]) * Math.sqrt(iz);
  EYE.av = (ax * me[4] + ay * me[5] + az * me[6]) * Math.sqrt(iy);
}
// a loose disc in a plastic dome, pulled towards (wu, wv)
function googlyEye(e, wu, wv, dt) {
  e.vu += (EYE.gu * 24 + (wu * 0.35 - e.u) * 3) * dt - EYE.au * 0.02;
  e.vv += (EYE.gv * 24 + (wv * 0.35 - e.v) * 3) * dt - EYE.av * 0.02;
  const damp = Math.exp(-dt * 2.2);
  e.vu *= damp; e.vv *= damp;
  e.u += e.vu * dt; e.v += e.vv * dt;
  const r = Math.hypot(e.u, e.v);
  if (r > 1) {
    const nx = e.u / r, ny = e.v / r;
    e.u = nx; e.v = ny;
    const vn = e.vu * nx + e.vv * ny;
    if (vn > 0) { e.vu -= 1.6 * vn * nx; e.vv -= 1.6 * vn * ny; }
  }
}
// snap saccades: quick darts to (wu, wv), then still
function snapEye(e, wu, wv, crazy, dt) {
  const k = Math.min(1, dt * (16 + crazy * 30));
  e.u += (clamp(wu, -1.2, 1.2) - e.u) * k; e.v += (clamp(wv, -1.2, 1.2) - e.v) * k;
  const r = Math.hypot(e.u, e.v);
  if (r > 1) { e.u /= r; e.v /= r; }
}
// how wide the pupils open (kind: what the eyes are on, null: nothing)
function pupilDilation(T, kind, flinch, crazy) {
  let dil = 1 + 0.1 * Math.sin(T * 0.6);
  if (kind === 'threat') dil = 0.4;
  else if (kind === 'camera') dil = 1.2;
  if (flinch > 0.05) dil = Math.min(dil, 0.45);
  return dil * (1 + Math.sin(T * 8.7) * 0.12 * crazy);
}
// one eye towards the spot (EYE), its own way when lazy or split, a crazy
// twitch; then its pupil slid or its eyeball turned
function aimEye(E, e, K, dt) {
  const crazy = K.crazy;
  let wu = EYE.tu + E.iu, wv = EYE.tv + E.iv;
  const own = Math.max(e.lazy ? K.lazy : 0, E.split > 0 ? 1 : 0);
  if (own > 0) { wu += (e.wu - wu) * own; wv += (e.wv - wv) * own; }
  if (crazy > 0 && Math.random() < dt * crazy * 5) { e.u += (Math.random() - 0.5) * 0.7 * crazy; e.v += (Math.random() - 0.5) * 0.7 * crazy; }
  if (K.googly) googlyEye(e, wu, wv, dt);
  else snapEye(e, wu, wv, crazy, dt);
  if (E.pupils) {
    e.m.position.set(e.base.x, e.base.y + e.v * e.rv, e.base.z + e.u * e.ru);
    e.m.scale.setScalar(E.dil);
  } else {
    // a fish's eyeballs turn
    e.g.rotation.y = e.rest - e.u * 0.55;
    e.g.rotation.x = e.restX - e.s * e.v * 0.45;
    e.pupil.scale.setScalar(E.dil);
  }
}

// Skeleton: pose (whole-body pivot) > hips (pelvis) > spine > chest > neck >
// head. The shoulders hang off the chest (upper arm > forearm > hand, both
// hands reaching for the gun by IK), the legs off the pelvis (thigh > shin >
// foot, feet planted by a procedural gait and IK against the ground under
// them), the tail is a chain of sprung segments and long ears flop on
// springs. The ragdoll (render/ragdoll.js) is built on the same bones.
export class AnimalModel {
  constructor(appearance) {
    const a = sanitizeAppearance(appearance);
    this.appearance = a;
    const K = this.sculpt = fullSculpt(a.sculpt); // the fine sculpt (shared/sculpt.js)
    this.animMeshes = []; // meshes moved every frame (kept out of the static merge)
    this.phase = 0;
    this.time = Math.random() * 10;
    this.weaponId = null;

    const panda = a.pattern === 'patches' && a.head === 'panda';
    const limb = panda ? a.accent : a.fur;
    const mats = this.buildCoat(a, K, limb);
    this.buildFrame(a, K);
    this.initMotion();
    this.buildTrunk(a, K, mats.furMat);
    const hd = this.buildNeck(a, K, mats.headMat);
    this.buildArms(a, panda, limb);
    this.mountGun();
    this.buildLegs(a, limb);

    this.buildTail(a, a.fur, a.belly, a.accent, this.B, a.shape.tail);
    if (this.coat.skin) this.applySkin(this.coat.skin, [...new Set([mats.furMat, mats.headMat, mats.limbMat, mats.bellyMat])], this.B);
    // tufts, feathers and fins on the bones (render/cards.js)
    speciesCards(this, a, this.cards, hd);
    // gear: hats, glasses, neckwear, capes, armour (render/accessories.js)
    this.authored = authored; // (armour: sculpted pieces, like the body's)
    this.gear = addAccessories(this, a, hd);
    tagAll(this.root); // every part carries a box frame (render/bevel.js), blocks their own
    const sculptedParts = [];
    this.root.traverse((o) => { if (o.isMesh && o.userData.region) sculptedParts.push(o); });
    if (sculptedParts.length && !RIGID_JOINTS.on) this.setBlendRadii();
    mergeStatic(this.root, new Set([this.chestMesh, ...this.cards.meshes, ...this.animMeshes, ...sculptedParts]));
    this.buildSkin();
    if (!this.coat.skin) this.buildFur();
    // lit by the map's light grid (setLight): own copies of the materials
    this.gridLight = new GridLight().apply(this.root);
  }

  // The coat's materials: the fur (its pattern painted on), the head's (no
  // belly blotch), the limbs' and the pale front's; and what grows fur
  buildCoat(a, K, limb) {
    const fur = a.fur, belly = a.belly, acc = a.accent;
    // the sculpted parts (tools/beastparts) shade smooth; the procedural
    // blocks keep their facets
    const sculpted = this.sculpted = !!beastPart(`body.${a.body}.spine`);
    const flat = !sculpted;
    // (sculpted: the skin maps, and the coat's detail normals)
    const [dk, ds] = DETAIL[a.head] || ['fur', 0.75];
    const detail = sculpted ? detailMap(dk) : null;
    coatSkin = sculpted ? { detail, k: ds } : null;
    const furMat = bevelMaterial(new THREE.MeshLambertMaterial({ map: furTexture(a.pattern, fur, acc, belly, K.furVar), flatShading: flat }), 'soft');
    // the belly blotch belongs on the trunk only: head and neck get the
    // coat without it (the belly colour stays on the muzzle)
    const headMat = a.pattern === 'belly'
      ? bevelMaterial(new THREE.MeshLambertMaterial({ map: furTexture('plain', fur, acc, belly, K.furVar), flatShading: flat }), 'soft')
      : furMat;
    if (sculpted) for (const mt of new Set([furMat, headMat])) patchSkin(mt, detail, ds);
    // the limbs' and the pale front's materials (the sculpted parts': skinned)
    const limbMat = sculpted ? skinFlat(limb, coatSkin) : flatMat(limb);
    const bellyMat = sculpted ? skinFlat(belly, coatSkin) : flatMat(belly);
    this.furMats = new Set([furMat, headMat, limbMat]); // what grows fur
    this.coat = sculptCoat(COATS[a.head] || COATS.fox, K);
    return { furMat, headMat, limbMat, bellyMat };
  }

  // The frame the beast is built in (root > inner, Y-up), its proportions,
  // and the whole-body pivot and pelvis
  buildFrame(a, K) {
    const S = a.shape; // proportions (the hitbox only follows the height: shared/hitbox.js)
    this.root = new THREE.Group();
    const inner = new THREE.Group(); // Y-up authoring frame
    inner.rotation.x = Math.PI / 2;
    inner.position.z = -24; // feet at the bottom of the player box
    this.root.add(inner);
    this.inner = inner;

    // proportions and the overall scale (shared/appearance.js: the server
    // sizes the hitbox's top from the same numbers)
    const Z = beastSize(a);
    const B = Z.B;
    B.shoulder *= 1 + 0.22 * K.shoulders;
    this.B = B;
    this.L = Z.L;
    this.armU = ARM_UPPER * S.arms;
    this.armF = ARM_FORE * S.arms;
    this.ankleH = ANKLE * S.feet;
    this.neckLen = Z.neckLen;
    this.hipHeight = Z.hipHeight;
    this.duckHip = Z.duckHip; // how far the pelvis sinks crouched (the hitbox follows it down)
    inner.scale.setScalar(Z.sc);
    // the top of the head over the player origin (badges float above it)
    this.topZ = Z.topZ;

    // `pose` pivots the whole body around the hips (tumbling, falling over)
    this.pose = at(new THREE.Group(), 0, this.hipHeight, 0);
    inner.add(this.pose);
    this.hips = new THREE.Group();
    this.pose.add(this.hips);
  }

  // the animation's state (update)
  initMotion() {
    this.flinch = 0;
    this.fallVz = 0;
    this.airT = 0;
    this.jumped = false;
    this.wasGround = true;
    this.death = null;
    this.gait = { phase: 0, w: 0 };
    this.gOff = [0, 0];
    this.sp = newSprings();
    this.exertion = 0;
    this.glance = { t: 2 + Math.random() * 3, yaw: 0, cur: 0 };
  }

  // spine (belly half) and chest (upper half) split the torso so it bends
  buildTrunk(a, K, furMat) {
    const chestY = this.B.h * 0.45;
    this.chestY = chestY;
    this.spine = new THREE.Group();
    this.hips.add(this.spine);
    this.torso = this.spine;
    this.chest = at(new THREE.Group(), 0, chestY, 0);
    this.spine.add(this.chest);
    // its pale front takes the belly colour on the patterns that have one
    const pale = a.pattern === 'belly' || a.pattern === 'plain' || a.pattern === 'patches';
    if (!this.sculptedTrunk(a, K, furMat, pale)) this.blockTrunk(K, furMat, pale ? a.belly : null);
  }

  // the sculpted trunk (tools/beastparts) when there is one: stretched to
  // the beast's width and height, the sculpt's chest and belly pushing its
  // front out. False: there is none.
  sculptedTrunk(a, K, furMat, pale) {
    const B = this.B, tr = REF_BODY[a.body];
    const trunkMat = (r) => (r === 'front' ? (pale ? a.belly : furMat) : FIXED[r] ?? furMat);
    const push = (off) => (!K.chest && !K.belly ? null : (x, y) => {
      if (x <= 0) return x;
      const yy = y + off, hr = tr.h;
      const p = Math.max(0, 1 - Math.abs(yy - hr * 0.74) / (hr * 0.16)) * tr.r * 0.16 * K.chest
        + Math.max(0, 1 - Math.abs(yy - hr * 0.3) / (hr * 0.25)) * tr.rb * 0.3 * K.belly;
      return x + p * Math.min(1, x / tr.r);
    });
    const spineParts = authored(`body.${a.body}.spine`, trunkMat, { scale: [B.rb / tr.rb, B.h / tr.h, B.rb / tr.rb], warp: push(0) });
    const chestParts = spineParts && authored(`body.${a.body}.chest`, trunkMat, { scale: [B.r / tr.r, B.h / tr.h, B.r / tr.r], warp: push(tr.h * 0.45) });
    if (!chestParts) return false;
    for (const m of spineParts) this.spine.add(m);
    // the chest breathes (update): its coat is the moving mesh, the rest
    // of the chest rides on it
    this.chestMesh = chestParts.find((m) => m.userData.region === 'fur') || chestParts[0];
    this.chest.add(this.chestMesh);
    for (const m of chestParts) if (m !== this.chestMesh) this.chestMesh.add(m);
    return true;
  }

  // the procedural trunk: rounded hips, a waist, a deep rib cage widest
  // across the chest, shoulders sloping in to the neck; wider than it is
  // deep. paleCol: the pale front's colour (null: none)
  blockTrunk(K, furMat, paleCol) {
    const B = this.B, H = B.h, chestY = this.chestY;
    const waist = Math.min(B.r, B.rb) * 0.86;
    const R = (y) => {
      const k = [[-1.6, B.rb * 0.55], [-0.4, B.rb * 0.92], [H * 0.12, B.rb], [H * 0.4, waist], [H * 0.68, B.r * 1.06],
        [H * 0.86, B.r * 0.98], [H * 0.97, B.r * 0.72], [H + 0.9, B.r * 0.42]];
      if (y <= k[0][0]) return k[0][1];
      for (let i = 1; i < k.length; i++) {
        if (y <= k[i][0]) {
          const f = (y - k[i - 1][0]) / (k[i][0] - k[i - 1][0]);
          const e = f * f * (3 - 2 * f);
          return k[i - 1][1] + (k[i][1] - k[i - 1][1]) * e;
        }
      }
      return k[k.length - 1][1];
    };
    const pecs = (y) => Math.max(0, 1 - Math.abs(y - H * 0.74) / (H * 0.16)) * B.r * (0.14 + 0.16 * K.chest);
    const gut = (y) => Math.max(0, 1 - Math.abs(y - H * 0.3) / (H * 0.25)) * B.rb * (0.08 + 0.3 * K.belly);
    const shape = { sx: 0.88, sz: 1.14 };
    if (B.round) {
      // a round belly under a smaller chest
      const body = at(mesh(ico(B.r + 3, 2), furMat), 0, H * 0.45, 0);
      body.scale.set(1 + 0.18 * K.belly, 1.02, 1.1);
      this.spine.add(body);
      this.chestMesh = at(mesh(trunkGeo(H * 0.55 - chestY, H + 0.9 - chestY, (y) => R(y + chestY) * 0.92, { ...shape, push: (y) => pecs(y + chestY) }), furMat), 0, 0, 0);
      this.chest.add(this.chestMesh);
    } else {
      this.spine.add(mesh(trunkGeo(-1.6, chestY + 1, R, { ...shape, push: gut }), furMat));
      this.chestMesh = mesh(trunkGeo(-0.6, H + 0.9 - chestY, (y) => R(y + chestY), { ...shape, push: (y) => pecs(y + chestY) }), furMat);
      this.chest.add(this.chestMesh);
    }
    if (paleCol !== null) {
      // the pale front: a shaped plate following the trunk
      const bp = mesh(trunkGeo(H * 0.08, H * 0.82, (y) => R(y) * 0.72, { sx: 0.7, sz: 0.95, seg: 10 }), paleCol);
      bp.position.x = B.r * 0.3;
      this.spine.add(bp);
    }
  }

  // neck and head; returns the head's measures (buildHead)
  buildNeck(a, K, headMat) {
    const B = this.B, S = a.shape, tr = REF_BODY[a.body];
    this.neck = at(new THREE.Group(), 0, B.h - this.chestY, 0);
    this.chest.add(this.neck);
    const nl = this.neckLen, thick = a.head === 'fish' ? 1.35 : 1;
    const nk = B.r / tr.r * thick;
    const neckParts = authored(`body.${a.body}.neck`, (r) => FIXED[r] ?? headMat, { scale: [nk, nl / 3.4, nk] });
    if (neckParts) for (const m of neckParts) this.neck.add(m);
    else this.neck.add(at(mesh(cyl(B.r * 0.4 * thick, B.r * 0.5 * thick, nl, 8), headMat), 0.3, 0.6 + (nl - 3.4) / 2, 0));
    this.head = at(new THREE.Group(), 0, 1 + (nl - 3.4), 0);
    // (the sculpt's tall / wide head: beastSize counts the height)
    const wide = 1 - 0.1 * K.headTall;
    this.head.scale.set(S.head * wide, S.head * headTallK(a.sculpt), S.head * wide);
    // a cocked / nodding head and a hunch, on top of the animation
    this.headOff = { x: K.headTilt * 0.38, z: -K.headLean * 0.3 + K.hunch * 0.3 };
    this.hunch = K.hunch * 0.32;
    this.tailSway = Math.max(0, 1 + 1.3 * K.tailSway);
    this.neck.add(this.head);
    this.ears = [];
    this.cards = new CardSet();
    return this.buildHead(a, a.fur, a.belly, a.accent, headMat);
  }

  // arms: shoulder > elbow > hand, reaching for the gun by IK
  buildArms(a, panda, limb) {
    this.arms = [];
    for (const side of [-1, 1]) {
      const B = this.B;
      const sh = at(new THREE.Group(), 1, B.h - 3 - this.chestY, side * B.shoulder);
      const elbow = at(new THREE.Group(), 0, -this.armU, 0);
      sh.add(elbow);
      const hand = at(new THREE.Group(), 0, -this.armF, 0);
      elbow.add(hand);
      const pawCol = this.pawCol = a.head === 'hawk' ? TALON_SKIN : panda ? a.accent : a.belly;
      this.armLimbs(a, SIDE[side], sh, elbow, limb);
      armPaw(a, side, hand, pawCol);
      this.chest.add(sh);
      this.arms.push({ sh, elbow, hand, side, t: null });
    }
  }
  // an arm's upper arm and forearm: the sculpted pieces stretched to the
  // arm's length, or blocks (S_: 'L' / 'R')
  armLimbs(a, S_, sh, elbow, limb) {
    const limbMat = (r) => FIXED[r] ?? limb;
    const upper = authored(`arm.${a.body}.upper.${S_}`, limbMat, { scale: [1, this.armU / ARM_UPPER, 1] });
    const fore = upper && authored(`arm.${a.body}.fore.${S_}`, limbMat, { scale: [1, this.armF / ARM_FORE, 1] });
    if (fore) {
      for (const m of upper) sh.add(m);
      for (const m of fore) elbow.add(m);
    } else blockArm(sh, elbow, this.armU, this.armF, limb);
  }

  // the gun sits in front of the chest, pulled in (and up) until short
  // arms still reach its grip
  mountGun() {
    const B = this.B, chestY = this.chestY;
    const mnt = [B.r * 1.12 + 3.5 + Math.max(0, this.armU + this.armF - ARM_UPPER - ARM_FORE) * 0.4, B.h - 9 - chestY, 2.5];
    const shR = [1, B.h - 3 - chestY, B.shoulder];
    for (let i = 0; i < 24 && Math.hypot(mnt[0] - 0.5 - shR[0], mnt[1] - 1.4 - shR[1], mnt[2] + 0.4 - shR[2]) > (this.armU + this.armF) * 0.9; i++) {
      mnt[0] = Math.max(B.r * 0.8, mnt[0] - 0.6); mnt[1] += 0.35; mnt[2] += 0.25;
    }
    this.weaponMount = at(new THREE.Group(), ...mnt);
    this.weaponMount.scale.setScalar(HELD_GUN); // (the paws grip it where it is, scaled with it)
    this.mountY = this.weaponMount.position.y;
    this.chest.add(this.weaponMount);
  }

  // legs: hip > knee > ankle, feet placed by IK
  buildLegs(a, limb) {
    const B = this.B, L = this.L, S = a.shape, acc = a.accent;
    this.legs = [];
    for (const side of [-1, 1]) {
      const hip = at(new THREE.Group(), 0, 0, side * B.hip);
      const knee = at(new THREE.Group(), 0, -L.thigh, 0);
      hip.add(knee);
      const ankle = at(new THREE.Group(), 0, -L.shin, 0);
      ankle.scale.setScalar(S.feet);
      knee.add(ankle);
      const lr = REF_LEGS[a.legs], lw = L.w / lr.w, S_ = SIDE[side];
      const limbMat = (r) => FIXED[r] ?? limb;
      const thigh = authored(`leg.${a.legs}.thigh.${S_}`, limbMat, { scale: [lw, L.thigh / lr.thigh, lw] });
      const shin = thigh && authored(`leg.${a.legs}.shin.${S_}`, limbMat, { scale: [lw, L.shin / lr.shin, lw] });
      const foot = shin && authored(`foot.${a.legs}`, (r) => (r === 'sole' ? acc : FIXED[r] ?? limb));
      if (foot) {
        for (const m of thigh) hip.add(m);
        for (const m of shin) knee.add(m);
        for (const m of foot) ankle.add(m);
      } else blockLeg(hip, knee, ankle, L, limb, acc);
      this.hips.add(hip);
      this.legs.push({ hip, knee, ankle, side, t: null, roll: 0 });
    }
  }

  // the sculpted parts blend smoothly across these joints (buildSkin):
  // each joint group -> how far from it (world units) a vertex still
  // follows both sides
  setBlendRadii() {
    const sc = this.inner.scale.x, B = this.B, L = this.L;
    const ka = (B.r / 7) ** 0.6, j = (g, r) => this.blendR.set(g, r * sc);
    this.blendR = new Map();
    // (the chest and neck cuts are planes across the trunk)
    j(this.chest, 2.2); j(this.neck, 1.6); j(this.head, 4.6); // (the head's throat runs down into the neck: wide)
    for (const jw of this.jaws || []) j(jw.g, 1.8); // (a sculpted head's jaw is cut from it: it hinges, no seam)
    this.blendPlane = new Set([this.chest, this.neck]);
    for (const arm of this.arms) { j(arm.sh, 3.6 * ka); j(arm.elbow, 2.6 * ka); j(arm.hand, 1.6); }
    for (const leg of this.legs) { j(leg.hip, L.w * 0.75); j(leg.knee, L.w * 0.6); j(leg.ankle, L.w * 0.4); }
    this.tailSegs.forEach((seg, i) => j(seg.g, i ? 2.4 : 3.4)); // (the root melts into the rump)
  }

  // Light from a Q3 map's light grid at pos (default: where the model
  // stands), easing in over dt; grid null keeps the scene's lights
  setLight(grid, dt = 0, pos = this.root.position) {
    this.gridLight.update(grid, pos, dt);
  }

  // Frogs glisten (smooth, wet highlights); crocs get hard faceted scales
  // and two rows of armour plates down the back.
  applySkin(kind, mats, B) {
    const swap = new Map();
    if (kind === 'fish') {
      // overlapping glossy scales (render/coats.js), smaller on the belly
      for (const m of mats) swap.set(m, bevelMaterial(scaleMaterial(m, this.appearance.belly, m.color.getHex() === this.appearance.belly ? 0.8 : 1.15), 'soft'));
      this.root.traverse((o) => { if (o.isMesh && swap.has(o.material)) o.material = swap.get(o.material); });
      this.furMats = new Set();
      return;
    }
    for (const m of mats) {
      const opts = kind === 'wet'
        ? { shininess: 110, specular: 0xb8e0c0, flatShading: false }
        : { shininess: 28, specular: 0x5a6a50, flatShading: true };
      const n = new THREE.MeshPhongMaterial({ color: m.color, map: m.map || null, ...opts });
      const sk = skinOf(m);
      if (sk) patchSkin(n, sk.detail, sk.k);
      if (kind === 'wet') n.emissive = new THREE.Color(m.color).multiplyScalar(0.06);
      swap.set(m, bevelMaterial(n, 'soft'));
    }
    this.root.traverse((o) => { if (o.isMesh && swap.has(o.material)) o.material = swap.get(o.material); });
    if (kind === 'scales') {
      const plate = new THREE.MeshPhongMaterial({ color: new THREE.Color(this.appearance.accent), shininess: 40, specular: 0x6a7a60, flatShading: true });
      const scute = (parent, x, y, s) => {
        for (const z of [-1.7, 1.7]) {
          const c = at(new THREE.Mesh(new THREE.ConeGeometry(1.1 * s, 2.4 * s, 4), plate), x, y, z);
          c.rotation.z = Math.PI / 2; // points out the back
          c.castShadow = true;
          parent.add(c);
        }
      };
      const sk = Math.max(0.2, 1 + 0.7 * this.sculpt.scutes);
      for (let i = 0; i < 3; i++) scute(this.spine, -B.rb * 0.86, 2 + i * 3.2, 0.9 * sk);
      for (let i = 0; i < 4; i++) scute(this.chest, -B.r * 0.9, 0.5 + i * 3, sk);
    }
    this.furMats = new Set(); // no fur on these
  }

  // Shell fur: the furry skinned meshes again, FUR_SHELLS times, each
  // pushed a little further out along the normals and cut down to locks
  // of fur by a cellular pattern (render/coats.js), each lock tapering to
  // its tip and leaning with the groom. The outer shells trail behind
  // movement, droop with gravity and sway in the wind (uFurPush, set every
  // frame). One draw call, laid out shell by shell so a draw range can drop
  // the outer shells for distant beasts (setFurShells).
  buildFur() {
    const src = this.skinMeshes.filter((m) => this.furMats.has(m.material));
    if (!src.length || typeof document === 'undefined') return;
    const geos = [];
    this.furShellEnd = [0];
    // one texture for all shells: the trunk's (meshes with another map,
    // like a belly-patterned beast's head, take the flat coat colour)
    const base = src.find((m) => m.material.map)?.material || src[0].material;
    // fur length per vertex: short on the face (forward-facing surfaces of
    // the head's parts), so it never buries the eyes and muzzle
    const bones = this.skinMeshes[0].skeleton.bones;
    const _fm = new THREE.Matrix4();
    const lenK = new Map(src.map((m) => {
      const nrm = m.geometry.attributes.normal, idx = m.geometry.attributes.skinIndex;
      const k = new Float32Array(nrm.count).fill(1);
      for (let i = 0; i < nrm.count; i++) {
        // (normals in bind space: turned into the head's, or a mesh bone's parent's)
        const bone = bones[idx.getX(i)], space = bone.isMesh ? bone.parent : bone;
        if (space !== this.head && !this.jaws.some((j) => j.g === space)) continue;
        _v.fromBufferAttribute(nrm, i).transformDirection(_fm.copy(space.matrixWorld).invert());
        k[i] = 1 - 0.75 * THREE.MathUtils.smoothstep(_v.x, 0.1, 0.6);
      }
      return [m, new THREE.Float32BufferAttribute(k, 1)];
    }));
    const pushDir = new Map(src.map((m) => [m, blockFur(m.geometry, lenK.get(m).array)]));
    for (let k = 1; k <= FUR_SHELLS; k++) {
      for (const m of src) {
        const g = new THREE.BufferGeometry();
        for (const name of ['position', 'uv', 'skinIndex', 'skinWeight']) g.setAttribute(name, m.geometry.getAttribute(name));
        g.setAttribute('normal', pushDir.get(m));
        const n = g.attributes.position.count;
        g.setAttribute('aShell', new THREE.Float32BufferAttribute(new Float32Array(n).fill(k / FUR_SHELLS), 1));
        g.setAttribute('aTint', new THREE.Float32BufferAttribute(new Float32Array(n).fill(m.material.map && m.material.map === base.map ? 1 : 0), 1));
        g.setAttribute('aFurK', lenK.get(m));
        geos.push(g);
      }
      this.furShellEnd.push(geos.reduce((t, g) => t + g.attributes.position.count, 0));
    }
    const geo = mergeGeometries(geos);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 64);
    const mat = base.clone();
    mat.flatShading = false; // (the locks shade themselves: no facets)
    mat.normalMap = null; // (nor a detail map: the shells have no uv1)
    mat.map = base.map || null;
    if (!mat.map) mat.color.copy(src[0].material.color);
    const limbCol = src.find((m) => !m.material.map)?.material.color || mat.color;
    // clumped locks with wrap / sheen / rim shading (render/coats.js)
    this.furUniforms = furUniforms(this.coat, limbCol);
    patchFur(mat, this.furUniforms);
    const fur = new THREE.SkinnedMesh(geo, mat);
    fur.bind(this.skinMeshes[0].skeleton, new THREE.Matrix4());
    fur.boundingSphere = geo.boundingSphere.clone();
    fur.userData.skin = true;
    this.root.add(fur);
    this.furMesh = fur;
    this.furPush = new THREE.Vector3(0, 0, -0.3);
  }

  // level of detail: draw only the inner n shells (0 hides the fur). The
  // decorative tuft cards go with the outer shells and at low fur detail;
  // feathers and fins (what makes the species) always stay.
  setFurShells(n) {
    n = FUR.enabled ? Math.max(0, Math.min(FUR.detail >= 2 ? FUR_SHELLS : 3, n)) : 0;
    if (this.cardMesh) {
      const deco = FUR.enabled && FUR.detail >= 2 && n >= 3;
      if (deco !== this.cardDeco) {
        this.cardDeco = deco;
        this.cardMesh.geometry.setDrawRange(0, deco ? Infinity : this.cardEssEnd);
      }
    }
    if (!this.furMesh) return;
    this.furMesh.visible = n > 0;
    if (n > 0) this.furMesh.geometry.setDrawRange(0, this.furShellEnd[n]);
  }

  // Draw calls: the body is drawn as one rigidly skinned mesh per material.
  // The bones are what moves on its own: the joints (groups) and the meshes
  // that move themselves (the breathing chest, cards, pupils, flames:
  // animMeshes); every other mesh rides on its nearest such ancestor, its
  // offset baked into its vertices (aOrigin: where its own origin is, for
  // the powerup shell). The meshes stay in the hierarchy, hidden: gibs and
  // powerup shells are made from them; the still ones (leaves) are left
  // out of the per-frame matrix update (updateMatrixWorld(true) still
  // reaches them). The gun (weaponMount) is drawn on its own.
  buildSkin() {
    const { meshes, bones, boneIndex, byMat } = this.skinParts();
    const tint = this.mergePlainParts(byMat);
    for (const b of bones) b.keepMatrix = true; // (hidden bone meshes: the skeleton reads them; render/matrices.js)
    // the vertices stay where the beast was built (bind space); a bone's
    // inverse undoes where it was then
    const skeleton = new THREE.Skeleton(bones, bones.map((b) => b.matrixWorld.clone().invert()));
    skeleton.update = rigidSkeletonUpdate;
    const blend = this.skinBlend(bones, boneIndex);
    this.skinMeshes = [];
    for (const [mat, list] of byMat) this.addSkinMesh(mat, list, tint, boneIndex, blend, skeleton);
    const bset = new Set(bones);
    for (const m of meshes) {
      m.visible = false;
      if (!bset.has(m) && !m.children.length) { m.updateMatrix(); m.matrixAutoUpdate = false; m.matrixWorldAutoUpdate = false; }
    }
  }

  // the body's meshes (not the gun), the bones they ride on (a moving mesh
  // is its own bone, the rest ride on the group they hang from) and the
  // meshes by material: [mesh, bone] lists
  skinParts() {
    const meshes = [];
    const walk = (o) => {
      if (o === this.weaponMount) return;
      if (o.isMesh) meshes.push(o);
      for (const c of o.children) walk(c);
    };
    walk(this.root);
    this.root.updateMatrixWorld(true);
    const moving = new Set([this.chestMesh, ...(this.cards?.meshes || []), ...this.animMeshes].filter(Boolean));
    const boneOf = (m) => {
      if (moving.has(m)) return m;
      let b = m.parent;
      while (b.isMesh && !moving.has(b)) b = b.parent;
      return b;
    };
    const bones = [], boneIndex = new Map();
    const byMat = new Map();
    for (const m of meshes) {
      const bone = boneOf(m);
      if (!boneIndex.has(bone)) { boneIndex.set(bone, bones.length); bones.push(bone); }
      const list = byMat.get(m.material) || [];
      list.push([m, bone]);
      byMat.set(m.material, list);
    }
    return { meshes, bones, boneIndex, byMat };
  }

  // plain one-colour parts (claws, nose, belly, gear...) that only differ
  // in colour share one skinned mesh, their colours per vertex: not fur
  // (the shells grow from those), nothing textured, see-through or tagged.
  // Moves them in byMat under one white vertex-coloured material per kind;
  // returns the merged entries -> their own colour
  mergePlainParts(byMat) {
    const plain = (mt) => (mt.isMeshLambertMaterial || mt.isMeshPhongMaterial) && !mt.map && !mt.transparent && !mt.vertexColors
      && mt.visible && !this.furMats?.has(mt) && mt !== this.cards?.mat && !Object.keys(mt.userData).length;
    const tint = new Map(); // merged mesh entries -> their own colour
    const merged = new Map();
    for (const [mt, list] of [...byMat]) {
      if (!plain(mt)) continue;
      const k = plainSig(mt);
      let into = merged.get(k);
      if (!into) {
        into = mt.clone();
        into.color.set(0xffffff);
        into.vertexColors = true;
        merged.set(k, into);
        byMat.set(into, []);
      }
      for (const e of list) { tint.set(e, mt.color); byMat.get(into).push(e); }
      byMat.delete(mt);
    }
    for (const [mt, list] of [...byMat]) if (!list.length) byMat.delete(mt);
    return tint;
  }

  // Smooth joints for the sculpted parts (render/beastmesh.js): near a
  // joint (this.blendR: the joint group -> its radius, world units) a
  // vertex follows both sides of it, half and half at the joint's centre,
  // so a bent elbow or a turned neck stays one surface instead of two
  // pieces meeting. The bone each bone hangs from, and its children; a
  // joint's radius; jointOf: [where, radius, axis]
  skinBlend(bones, boneIndex) {
    const parentBone = new Map(), kids = new Map();
    for (const b of bones) {
      let p = b.parent;
      while (p && !boneIndex.has(p)) p = p.parent;
      if (p) { parentBone.set(b, p); (kids.get(p) || kids.set(p, []).get(p)).push(b); }
    }
    const blendR = (b) => this.blendR?.get(b) ?? (b.isMesh ? this.blendR?.get(b.parent) : undefined);
    // (the trunk's joints sit in the middle of the body: there the
    // distance is to the cut's plane, across the joint's own y)
    const plane = (b) => this.blendPlane?.has(b) || (b.isMesh && this.blendPlane?.has(b.parent));
    const jointOf = (b, r) => {
      const at = b.getWorldPosition(new THREE.Vector3());
      const ax = plane(b) ? _sky.set(0, 1, 0).transformDirection((b.isMesh ? b.parent : b).matrixWorld).clone() : null;
      return [at, r, ax];
    };
    return { parentBone, kids, blendR, jointOf };
  }

  // one skinned mesh for a material's parts (list: [mesh, bone])
  addSkinMesh(mat, list, tint, boneIndex, blend, skeleton) {
    const cards = mat === this.cards?.mat;
    // cards: the essential ones (feathers, fins) first, so a draw range
    // can drop the decorative tufts
    if (cards) list.sort((p, q) => p[0].userData.card - q[0].userData.card);
    const tinted = tint.has(list[0]);
    const attrs = skinAttrs(list, tinted);
    let essEnd = 0;
    const geos = list.map((entry) => {
      const g = this.skinPartGeometry(entry, attrs, tinted ? tint.get(entry) : null, boneIndex, blend);
      if (cards && entry[0].userData.card === 1) essEnd += g.attributes.position.count;
      return g;
    });
    const geo = mergeGeometries(geos);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 64);
    const sk = new THREE.SkinnedMesh(geo, mat);
    sk.bind(skeleton, new THREE.Matrix4());
    sk.boundingSphere = geo.boundingSphere.clone(); // culling: the beast's box, not the bind pose
    sk.castShadow = true;
    sk.userData.skin = true;
    this.root.add(sk);
    this.skinMeshes.push(sk);
    if (cards) { this.cardMesh = sk; this.cardEssEnd = essEnd; this.cardDeco = true; }
  }

  // a part's geometry for its skinned mesh: its attributes (tint: its
  // colour per vertex), in bind space, on its bone (or blended across joints)
  skinPartGeometry(entry, attrs, tint, boneIndex, blend) {
    const [m, bone] = entry;
    const src = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry;
    const g = new THREE.BufferGeometry();
    for (const k of attrs) g.setAttribute(k, src.getAttribute(k).clone());
    if (tint) {
      const c = tint, n = g.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    }
    const n = g.attributes.position.count;
    // into bind space, as built (the box frames are the boxes' own)
    const o = new Float32Array(n * 3);
    g.applyMatrix4(m.matrixWorld);
    const e = m.matrixWorld.elements;
    for (let i = 0; i < n; i++) { o[i * 3] = e[12]; o[i * 3 + 1] = e[13]; o[i * 3 + 2] = e[14]; }
    g.setAttribute('aOrigin', new THREE.BufferAttribute(o, 3));
    const idx = new Uint16Array(n * 4), w = new Float32Array(n * 4);
    const bi = boneIndex.get(bone);
    for (let i = 0; i < n; i++) { idx[i * 4] = bi; w[i * 4] = 1; }
    // a sculpted part blends across its joint and its children's
    if (m.userData.region && this.blendR) blendSkinJoints(g.attributes.position, idx, w, bone, boneIndex, blend);
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(idx, 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(w, 4));
    return g;
  }

  // The head, in parts (see the head builders above the class): the skull
  // and snout of its kind, the mouth, the sculpt's teeth, snout and nose,
  // the eyes (a painted face, or modelled ones), whiskers and the ears.
  // Returns its measures for the cards and gear.
  buildHead(a, fur, belly, acc, furMat) {
    const kind = a.head;
    // the jaw / lower beak / mouth sits in its own group so voice chat can
    // flap it (setTalk); a group also keeps it out of the static merge
    this.jaws = [];
    const c = headKit(this, a, fur, belly, acc, furMat);
    const rig = kind !== 'fish' ? beastHeadRig(kind) : null;
    const skullParts = rig && authored(`head.${kind}.skull`, c.region);
    if (skullParts) sculptedHead(c, rig, skullParts);
    else if (kind === 'frog') frogHead(c);
    else if (kind === 'croc') crocHead(c);
    else if (kind === 'fish') fishHead(c);
    else blockHead(c);
    addMouth(c, (skullParts && rig.mouth) || MOUTHS[kind]);
    sculptMouth(c);
    const tip = stretchSnout(c);
    swapNose(c, tip);
    // painted face (a fish's eyes are modelled instead): the decal, the
    // pupils over it, the lids over those
    if (c.faceW > 0) this.paintedFace(c);
    else this.ballEyePoints(a);
    addWhiskers(c, tip, skullParts && rig.whisk);
    const earLen = addEars(c);
    return { topY: c.topY, earX: c.earX, earZ: c.earZ, faceX: c.faceX, faceW: c.faceW, earLen, pivot: c.pivot, tip };
  }

  // the painted face: the decal, the pupils on their own planes over it
  // (they look around: updateEyes), the lids over those
  paintedFace(c) {
    const { a, K, h, faceX, faceY, faceW } = c;
    const face = new THREE.MeshLambertMaterial({
      map: faceTexture(a, K), transparent: true, alphaTest: 0.05,
      polygonOffset: true, polygonOffsetFactor: -2,
    });
    face.userData.face = true; // (found again by setMood: the grid light swaps in copies)
    const faceH = faceW * 0.8;
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(faceW, faceH), face);
    plane.rotation.y = Math.PI / 2;
    at(plane, faceX + 0.6, faceY, 0);
    h.add(plane);
    const L = eyeLayout(a.eyes, K);
    const toHead = (x, y) => new THREE.Vector3(faceX + 0.9, faceY + faceH * (0.5 - y / 128), faceW * (0.5 - x / 128));
    if (!L) {
      this.eyePts = [-1, 1].map((s) => new THREE.Vector3(faceX + 0.9, faceY + 0.064 * faceW, s * 0.2 * faceW));
      return;
    }
    // where the painted eyes are (head space), for tears and gear
    this.eyePts = L.eyes.map((e) => toHead(e.x, e.y));
    this.eyeR = L.eyes.map((e) => (Math.max(e.rx, e.ry, e.pr) * faceW) / 128);
    const pupils = this.paintedPupils(L, K, toHead, faceX, faceW, faceH);
    this.eyeRig = this.newEyeRig(pupils, null, toHead(64, (L.eyes[0].y + L.eyes[1].y) / 2));
    const lt = lidTexture(a, K);
    if (lt) {
      const lm = new THREE.MeshLambertMaterial({ map: lt, transparent: true, alphaTest: 0.05, polygonOffset: true, polygonOffsetFactor: -4 });
      lm.userData.lid = true;
      const lids = at(new THREE.Mesh(new THREE.PlaneGeometry(faceW, faceH), lm), faceX + 0.74, faceY, 0);
      lids.rotation.y = Math.PI / 2;
      h.add(lids);
    }
  }

  // the painted eyes' pupils (L: eyeLayout), each with how far it can roam
  paintedPupils(L, K, toHead, faceX, faceW, faceH) {
    const shape = K.pupil !== 'auto' ? K.pupil : L.st.pupil;
    const pmat = this.pupilMaterial(pupilTexture(shape, K.iris, K.glow));
    return L.eyes.map((e) => {
      const lim = e.rx > 0 ? Math.min(e.rx, e.ry) * 0.95 : e.pr * 1.7;
      const r = K.iris >= 0 ? Math.min(e.pr * 1.7, lim) : e.pr;
      const m = new THREE.Mesh(new THREE.PlaneGeometry((2 * r * faceW) / 128, (2 * r * faceH) / 128), pmat);
      m.rotation.y = Math.PI / 2;
      const base = toHead(e.x, e.y); base.x = faceX + 0.66;
      m.position.copy(base);
      this.head.add(m);
      this.animMeshes.push(m);
      // how far the pupil can roam (head units): inside the whites
      const room = (rr) => (e.rx > 0 ? Math.max(0.6, rr - r * 0.8) : r * 0.6);
      return { m, base, ru: (room(e.rx) * faceW) / 128, rv: (room(e.ry) * faceH) / 128, side: e.side };
    });
  }

  // (ball eyes: a fish's, a sculpted head's) the front of each eye
  ballEyePoints(a) {
    this.eyeBig = a.eyes === 'big' ? 1.25 : a.eyes === 'dots' ? 0.8 : 1;
    const E = this.eyeSpec;
    this.eyePts = this.fishEyes.map((e) => {
      const r = 2.4 * e.g.scale.x * 0.8;
      return new THREE.Vector3(e.g.position.x + Math.sin(E.yaw) * r, e.g.position.y, e.g.position.z + e.s * Math.cos(E.yaw) * r);
    });
    this.eyeR = this.fishEyes.map((e) => 2.4 * e.g.scale.x);
    if (a.eyes !== 'visor') this.eyeRig = this.newEyeRig(null, this.fishEyes, new THREE.Vector3(E.x, E.y, 0));
  }

  // Modelled eyes (a fish's, a sculpted head's): eyeballs that turn to
  // look (updateEyes), a painted pupil, heavy lids when cross or sleepy.
  // spec: where (x, y, ±z), the eyeball's radius and how far it turns
  // forward from looking straight out to the side (yaw).
  ballEyes(a, lidMat, spec) {
    const K = this.sculpt, h = this.head;
    const { x, y, z, r } = spec;
    const u = r / 2.4; // (built at a fish's size)
    this.eyeSpec = spec;
    const big = a.eyes === 'big' ? 1.25 : a.eyes === 'dots' ? 0.8 : 1;
    this.fishEyes = [];
    const pmat = this.pupilMaterial(pupilTexture(ballPupilShape(a, K), -1, K.glow));
    for (const s of [-1, 1]) {
      const eye = eyeball(a, K, spec, s, u * big);
      const { pupil, pr } = ballPupil(a, K, s, pmat);
      eye.add(pupil);
      const lid = heavyLid(a, K, lidMat);
      if (lid) eye.add(lid);
      h.add(eye);
      this.fishEyes.push({ g: eye, s, pupil, rest: s * spec.yaw, restX: s * K.eyeTilt * 0.3, pr });
    }
    if (a.eyes === 'visor') eyeVisor(h, x, y, z, u);
  }

  // the pupils' material: shared by both (one draw call), glowing if asked
  pupilMaterial(tex) {
    const m = new THREE.MeshLambertMaterial({ map: tex, transparent: true, alphaTest: 0.05, polygonOffset: true, polygonOffsetFactor: -3 });
    if (this.sculpt.glow) { m.emissive = new THREE.Color(0xffffff); m.emissiveMap = tex; }
    m.userData.pupil = true;
    return m;
  }

  // eye state for updateEyes: painted pupils (planes that slide over the
  // decal) or a fish's eyeballs (that turn); center: between the eyes
  newEyeRig(pupils, balls, center) {
    const eyes = (pupils || balls).map((p, i) => ({ ...p, u: 0, v: 0, vu: 0, vv: 0, wu: 0, wv: 0, lazy: i === 1 }));
    return { pupils: !!pupils, eyes, center, sac: Math.random(), iu: 0, iv: 0, split: 0, dil: 1, hp: null, hv: new THREE.Vector3(), hidden: false };
  }

  // A chain of segments hanging along each one's local -Y, each a child of
  // the one before; buildTail's spec gives the joint radii, colours, the
  // first segment's angle off the rump and how much each joint curls.
  buildTail(a, fur, belly, acc, B, k = 1) {
    const t = a.tail;
    this.tail = null;
    this.tailSegs = [];
    if (t === 'none') return;
    if (t === 'stub' || t === 'pom') { this.tailBall(t, t === 'pom' ? belly : fur, B, k); return; }
    // (a sculpted tail's root sinks into the rump: it grows out of it)
    const root = at(new THREE.Group(), this.sculpted ? -B.rb * 0.7 : -B.r, 2, 0);
    this.hips.add(root);
    this.tail = root;
    const sp = tailSpec(t, fur, belly, acc);
    const len = sp.len * k;
    // the sculpt: thicker / thinner, aimed up or down, curled, off to one side
    const K = this.sculpt, thick = 1 + 0.5 * K.tailThick;
    let parent = root;
    for (let i = 0; i < sp.col.length; i++) {
      const seg = at(new THREE.Group(), 0, i ? -len : 0, 0);
      seg.rotation.z = i ? sp.curl + K.tailCurl * 0.38 : sp.base - K.tailAngle * 0.75;
      parent.add(seg);
      tailPiece(seg, sp, t, i, len, thick, fur, belly, acc);
      this.tailSegs.push({ g: seg, len, rest: seg.rotation.z, restX: i ? 0 : K.tailSide * 0.7, x: { a: 0, v: 0 }, z: { a: 0, v: 0 } });
      parent = seg;
    }
  }

  // a stub or pom tail: a ball on the rump, part of the pelvis
  // (round and smooth on a sculpted body, like the rest of it)
  tailBall(t, col, B, k) {
    const ball = at(mesh(new THREE.IcosahedronGeometry(t === 'pom' ? 3.4 : 2.6, this.sculpted ? 3 : 0), this.sculpted ? skinFlat(col, coatSkin) : col), -B.r, 2 + this.sculpt.tailAngle * 1.2, this.sculpt.tailSide * 1.5);
    if (this.sculpted) ball.userData.region = 'fur';
    ball.scale.setScalar(Math.sqrt(k) * (1 + 0.4 * this.sculpt.tailThick));
    this.spine.add(ball);
  }

  // carry the idle / gait / look animation over from the model this one
  // replaces, so restyling a beast doesn't restart its motion
  adoptMotion(prev) {
    if (!prev) return;
    for (const k of ['time', 'phase', 'stanceT', 'exertion', 'fallVz', 'airT', 'jumped', 'lastYaw', 'lastVz', 'lastFs', 'lastVb', 'lastHipsY', 'wasGround']) {
      if (prev[k] !== undefined) this[k] = prev[k];
    }
    if (prev.sp) for (const k of SPRINGS) this.sp[k] = { ...prev.sp[k] };
    this.gait = { ...prev.gait };
    this.gOff = [...prev.gOff];
    this.glance = { ...prev.glance };
  }

  setWeapon(id) {
    if (id === this.weaponId) return;
    this.weaponId = id;
    this.weaponMount.clear();
    this.weapon = null;
    if (id) {
      // each gun is built once and kept: bots switch all the time, and a
      // fresh gun (geometry, grid-lit material copies, uploads) costs a frame
      this.guns = this.guns || new Map();
      let w = this.guns.get(id);
      if (!w) {
        w = bakeHeld(makeWeapon(id)); // (its still parts of one finish: one mesh)
        w.scale.setScalar(HELD_SCALE[id] ?? 1);
        this.gridLight?.apply(w, new Map()); // (its own copies, kept with the gun)
        this.guns.set(id, w);
      }
      this.weapon = w;
      this.weaponMount.add(w);
      this.weaponLod = null;
      const far = !!this.gunFar;
      this.gunFar = false;
      if (far) this.setGunLod(true); // (this gun's own far version)
      else this.showGun();
    }
  }

  // far away: the gun in their hands as one flat-coloured mesh (makeGunLod)
  setGunLod(far) {
    if (far === !!this.gunFar) return;
    this.gunFar = far;
    if (far && this.weapon && !this.weaponLod) {
      this.gunLods = this.gunLods || new Map();
      let lod = this.gunLods.get(this.weaponId);
      if (!lod) {
        lod = makeGunLod(this.weapon);
        lod.scale.copy(this.weapon.scale);
        this.gridLight?.apply(lod, new Map());
        this.gunLods.set(this.weaponId, lod);
      }
      this.weaponLod = lod;
    }
    if (this.weaponLod && !this.weaponLod.parent) this.weaponMount.add(this.weaponLod);
    this.showGun();
  }
  // Far away: the body as one skinned mesh on the same skeleton, each vertex
  // in its material's colour with the texture sampled where it lies (the
  // feathers and tufts keep their own mesh). One draw instead of a dozen.
  setBodyLod(far) {
    if (far === !!this.bodyFar || !this.skinMeshes?.length) return;
    this.bodyFar = far;
    if (far && !this.bodyLod) this.bodyLod = this.buildBodyLod();
    this.showBody();
  }
  // build the far body ahead, while the browser idles (a few ms: built
  // the first time a beast goes far, it's a hitch mid-fight)
  prebuildLod() {
    const build = () => {
      if (this.disposed || this.bodyLod || !this.skinMeshes?.length) return;
      this.bodyLod = this.buildBodyLod();
      this.bodyLod.visible = false; // (setBodyLod shows it)
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(build, { timeout: 2000 });
    else setTimeout(build, 0);
  }
  // what of the body is drawn: invisibility hides it all (setPowerups), and
  // far away the one-mesh body stands in for the full one
  showBody() {
    const shown = !this.shellInvis, far = !!this.bodyFar && !!this.bodyLod;
    // (a mood's painted eyes keep the pupils and lids hidden: setMood)
    const moodHid = (sk) => !!this.mood && !!this.eyeRig?.pupils && !!(sk.material.userData?.pupil || sk.material.userData?.lid);
    for (const sk of this.skinMeshes) sk.visible = shown && !moodHid(sk) && (!far || sk === this.cardMesh);
    if (this.bodyLod) this.bodyLod.visible = shown && far;
    this.weaponMount.visible = shown;
    if (this.furMesh) this.furMesh.visible = shown && this.furMesh.visible;
  }
  buildBodyLod() {
    // (not the cards, nor see-through decals: the face's clear pixels would bake black)
    const parts = this.skinMeshes.filter((sk) => sk !== this.cardMesh && !sk.material.transparent);
    const geos = parts.map((sk) => {
      const src = sk.geometry, g = new THREE.BufferGeometry();
      for (const k of ['position', 'skinIndex', 'skinWeight', ...(this.sculpted ? ['normal'] : [])]) g.setAttribute(k, src.getAttribute(k));
      const n = src.attributes.position.count, uv = src.getAttribute('uv'), m = sk.material;
      const px = m.map ? texPixels(m.map) : null;
      const vcol = m.vertexColors ? src.getAttribute('color') : null; // (merged plain parts)
      g.setAttribute('color', new THREE.BufferAttribute(bakeVertexColors(n, m.color, vcol, uv, px), 3));
      return g;
    });
    const geo = mergeGeometries(geos);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 64);
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: !this.sculpted }); // (the sculpted parts keep their smooth normals)
    if (parts[0].material.emissive) mat.emissive.copy(parts[0].material.emissive); // (Pro's bright skins)
    const lod = new THREE.SkinnedMesh(geo, mat);
    lod.bind(this.skinMeshes[0].skeleton, new THREE.Matrix4());
    lod.boundingSphere = geo.boundingSphere.clone();
    lod.castShadow = true;
    lod.userData.skin = true;
    this.gridLight?.apply(lod, new Map());
    this.root.add(lod);
    return lod;
  }

  // which of the two is drawn (neither on a body on the floor: it dropped it)
  showGun() {
    const far = !!this.gunFar && !!this.weaponLod;
    if (this.weapon) this.weapon.visible = !this.death && !far;
    if (this.weaponLod) this.weaponLod.visible = !this.death && far;
  }

  // Called when the player takes damage: a quick flinch backwards.
  // voice chat: open the mouth with the voice level (0..1), smoothed
  // (also a voice line's loudness: audio.js voiceMouth)
  setTalk(level, dt = 0.016) {
    if (!this.jaws?.length) return;
    if (!FACE.talk) level = 0; // (a mouth left open closes)
    const cur = this.talk || 0;
    const k = level > cur ? Math.min(1, dt * 30) : Math.min(1, dt * 12);
    this.talk = cur + (level - cur) * k;
    if (this.talk < 1e-3 && cur < 1e-3) return;
    this.applyMouth();
  }

  // the jaw: open by the talk level, or now and then a little on its own
  // (a twitch, panting after a run)
  applyMouth() {
    if (!this.jaws?.length) return;
    const T = this.time;
    const idle = Math.max(0, Math.sin(T * 0.83 + (this.mouthSeed ??= Math.random() * 6))) ** 14 * 0.22
      + Math.max(0, Math.sin(T * (2.1 + this.exertion * 3.2))) * 0.12 * this.exertion;
    const t = Math.max(this.talk || 0, idle);
    if (t < 1e-3 && (this.mouthT || 0) < 1e-3) return;
    this.mouthT = t;
    for (const j of this.jaws) {
      if (j.how === 'drop') j.g.position.y = j.y - t * 1.7;
      else if (j.how === 'gape') j.g.scale.y = 1 + t * 1.6;
      else j.g.rotation.z = -t * 0.5;
    }
  }

  // the victory stage's cartoon faces (faceTexture's moods); a fish, whose
  // eyes are modelled, gets lids instead: shut tight ('ouch') or smiling
  setMood(mood) {
    if (mood === (this.mood ?? null)) return;
    this.mood = mood;
    const a = this.appearance;
    const tex = faceTexture(a, this.sculpt, mood);
    this.root.traverse((o) => {
      const u = o.material?.userData;
      if (u?.face) o.material.map = tex;
    });
    // the cartoon eyes are painted whole: the pupils and lids step aside
    if (this.skinMeshes?.length) this.showBody();
    if (this.moodLids) { this.head.remove(this.moodLids); this.moodLids.traverse((o) => o.geometry?.dispose()); this.moodLids = null; }
    if (a.head !== 'fish' || (mood !== 'ouch' && mood !== 'happy')) return;
    const g = this.moodLids = new THREE.Group();
    const big = this.eyeBig || 1, happy = mood === 'happy';
    for (const p of this.eyePts) {
      const s = Math.sign(p.z);
      const lid = at(mesh(ico(2.65 * big, 1), a.fur), 6.9, 7.8 - (happy ? 0.9 * big : 0), s * 4.2);
      lid.scale.set(1, happy ? 0.8 : 1, 1);
      g.add(lid);
      // the closed eye: a dark slit (a smile's curve for 'happy')
      const slit = at(mesh(boxG(3.4 * big, 0.45, 0.5), 0x111111), p.x - 0.4, p.y + (happy ? 0.9 : 0), p.z + s * 0.35);
      slit.rotation.set(0, s * 0.8, happy ? 0 : s * 0.25);
      g.add(slit);
    }
    this.head.add(g);
  }

  // A straight finger out of a fist (the victory stage's gestures: the bird,
  // pointing); side: 1 right, -1 left
  extendFinger(side = 1) {
    const arm = this.arms.find((r) => r.side === side);
    if (!arm || arm.finger) return;
    const f = at(new THREE.Group(), 1.2, -1.5, 0);
    f.add(digit(4.6, 0.75, this.pawCol, [0.15, -1, 0]));
    f.add(at(mesh(boxG(0.5, 1, 0.5), 0x2a2420), 0.8, -5, 0)); // claw
    arm.hand.add(f);
    arm.finger = f;
  }

  hurt(amount = 10) {
    this.flinch = Math.min(1, Math.max(this.flinch, 0.35 + amount / 60));
    this.flinchSide = Math.random() < 0.5 ? -1 : 1;
    // a big hit throws the limbs into a short spasm
    this.spasm = Math.max(this.spasm || 0, Math.min(0.55, amount / 90));
  }

  // s: { dt, speed, forwardSpeed, sideSpeed, vz, onGround, ducked, pitch, dead,
  //      deadTime, firing, ground? } where ground(x, y, zTop, zBottom) returns
  //      the floor height under a point (null: none, NaN: unknown) for foot IK
  update(s) {
    // the springs integrate exactly, so a long step (a throttled player) is fine
    const dt = Math.min(0.1, s.dt);
    if (s.dead) { this.updateDeath(s, Math.min(0.05, dt)); this.applyMouth(); return; }
    if (this.death) this.resetPose();
    this.time += dt;
    const F = this.frameMotion(s, dt);
    this.jumpAndLand(s, F);
    this.turnLegs(s, F);
    this.stepGait(s, F);
    this.groundFeet(s, F);
    this.posePelvis(s, F);
    this.rippleChain(F);
    this.poseTorso(s, F);
    this.turnHead(s, F);
    this.stageTorso(s.pose, F);
    this.placeLegs(s, F);
    this.holdGun(s, F);
    this.placeArms(s, F);
    this.pushFur(F);
    if (this.spasm > 0) this.spasmJolt(dt);
    this.swayTail(F);
    this.flopEars(F);
    this.swayCards(F);
    // eyes: looking at things, darting, dilating, wobbling; the mouth
    this.updateEyes(dt);
    this.applyMouth();
    if (this.puffSac) {
      // a frog's throat sac: swells and empties now and then
      const T = F.T, k = Math.max(0, Math.sin(T * 1.7)) ** 3 * (0.55 + 0.45 * Math.sin(T * 0.37));
      this.puffSac.m.scale.copy(this.puffSac.base).multiplyScalar(0.75 + k * 0.6);
    }
    if (this.gear) updateAccessories(this, dt, { fs: F.fs, vz: F.vz, run: F.run, air: F.air, T: F.T, dVb: F.dVb, yawRate: F.yawRate, side: F.side });
    this.inner.position.z = -24;
  }

  // update's inputs for this frame (FR), and how they changed since the
  // last: body motion drives the secondary animation (tail, ears, leaning).
  // Velocity changes are applied to the springs as impulses: that is what
  // inertia does, and it doesn't depend on the frame time.
  frameMotion(s, dt) {
    const F = FR;
    F.dt = dt;
    F.T = this.time;
    F.sc = this.inner.scale.x;
    F.air = !s.onGround;
    F.vz = s.vz || 0;
    F.fs = s.forwardSpeed || 0; F.ss = s.sideSpeed || 0;
    F.move = F.air ? 0 : Math.hypot(F.fs, F.ss);
    F.run = Math.min(1, (s.speed || 0) / 320);
    F.idt = 1 / Math.max(dt, 1e-3);
    const yaw = F.yaw = this.root.rotation.z;
    F.yawRate = this.lastYaw == null ? 0 : clamp(wrapPi(yaw - this.lastYaw) * F.idt, -14, 14);
    this.lastYaw = yaw;
    F.prevVz = this.lastVz ?? F.vz;
    this.lastVz = F.vz;
    F.dFs = this.lastFs == null || F.air ? 0 : clamp(F.fs - this.lastFs, -600, 600);
    this.lastFs = F.fs;
    return F;
  }

  // ---- take-off and landing, from onGround / vz. A bunny hop may never
  // show a grounded frame: falling, then suddenly rising, is both.
  jumpAndLand(s, F) {
    const sp = this.sp, air = F.air, vz = F.vz, dt = F.dt;
    const bounce = air && !this.wasGround && F.prevVz < 40 && vz - F.prevVz > 200;
    if (bounce || (!air && !this.wasGround)) {
      // landing: the pelvis keeps some of the fall speed and sinks into the
      // legs (the knees give by IK), then bounces back through the chain
      const hit = Math.max(0, -this.fallVz - 60);
      if (!bounce) sp.comp.v += Math.min(260, hit * 0.45); // (a bounce goes straight into the stretch)
      sp.lean.v -= Math.min(1.5, hit * 0.002);
      this.fallVz = 0;
      this.jumped = false;
    }
    if (air) {
      if (this.wasGround || bounce) this.takeOff(vz);
      this.airT += dt;
      this.fallVz = Math.min(this.fallVz, vz);
    }
    this.wasGround = s.onGround;
    dspring(sp.comp, 0, 13, 0.42, dt);
    F.comp = bound(sp.comp, -4, this.hipHeight * (0.42 - clamp(sp.duck.a, 0, 1) * 0.3));
    F.squash = Math.max(0, F.comp) / 6;
  }
  // take-off: a real jump (not stepping off a stair) springs the body up
  // out of the legs, legs still straight from the push
  takeOff(vz) {
    const sp = this.sp;
    this.airT = 0;
    this.fallVz = 0;
    this.jumped = vz > 120;
    if (this.jumped) {
      const k = clamp(vz / 270, 0.5, 1.6);
      sp.comp.v -= 55 * k;
      sp.spine.v += 0.8 * k;
      sp.air.a = -1; sp.air.v = 0;
    }
  }

  // ---- the legs and the torso turn apart (Q3's legs / torso): the torso
  // is on the aim; running, the legs face the way it goes (a strafe 45
  // degrees off, a diagonal half that, backwards folded back); standing,
  // they stay planted while the aim swings and step round past ~40
  // degrees. legYaw: the legs' world yaw, legRel: off the aim
  turnLegs(s, F) {
    const yaw = F.yaw, dt = F.dt;
    const dirX = F.fs, dirZ = F.ss;
    let legRel = this.legYaw == null ? 0 : wrapPi(this.legYaw - yaw);
    let legTo = legRel;
    if (F.air || s.pose) { legTo = 0; this.legSwing = false; }
    else if (F.move > 20) {
      legTo = clamp(Math.atan2(-dirZ * Math.sign(dirX || 1), Math.abs(dirX)), -Math.PI / 2, Math.PI / 2) * 0.5;
      this.legSwing = false;
    } else {
      if (Math.abs(legRel) > 0.7) this.legSwing = true;
      if (this.legSwing) { legTo = 0; if (Math.abs(legRel) < 0.04) this.legSwing = false; }
    }
    legRel += (legTo - legRel) * Math.min(1, dt * (this.legSwing ? 7 : 9));
    legRel = clamp(legRel, -1.1, 1.1);
    this.legYaw = yaw + legRel;
    F.legRate = this.lastLegYaw == null ? 0 : clamp(wrapPi(this.legYaw - this.lastLegYaw) * F.idt, -14, 14);
    this.lastLegYaw = this.legYaw;
    F.legRel = legRel;
    F.lc = Math.cos(legRel); F.ls = Math.sin(legRel);
  }

  // ---- gait: the legs turning on the spot step too; walking eases in and out
  stepGait(s, F) {
    const g = this.gait, sp = this.sp, L = this.L, dt = F.dt, move = F.move;
    const turn = F.air ? 0 : Math.abs(F.legRate) * 9;
    const eff = Math.max(move, turn);
    dspring(sp.gw, eff > 12 ? 1 : 0, 8, 1, dt);
    g.w = bound(sp.gw, 0, 1);
    const freq = Math.min(4.6, 1.8 + eff / 85);
    if (eff > 12 || g.w > 0.02) g.phase = (g.phase + dt * freq) % 1;
    this.phase = g.phase * Math.PI * 2;
    const duty = F.duty = 0.6 - 0.18 * F.run;
    F.stride = Math.min((L.thigh + L.shin) * 1.15, (move / F.sc) * duty / freq) * g.w;
    F.dx = move > 1 ? F.fs / move : 1; F.dz = move > 1 ? F.ss / move : 0;
    F.sw = Math.sin(this.phase);
    F.side = clamp(F.ss / 320, -1, 1);
    F.back = F.fs < -10 ? -1 : 1;
    dspring(sp.duck, s.ducked ? 1 : 0, 14, 0.75, dt);
    F.duck = clamp(sp.duck.a, -0.1, 1.1);
    F.still = 1 - g.w; // idling: breathing and weight shifts show
  }

  // ---- ground under each foot (from the game's traces), in model units
  groundFeet(s, F) {
    const sc = F.sc;
    for (let i = 0; i < 2; i++) {
      let want = 0;
      const leg = this.legs[i];
      if (s.ground && !F.air && leg.t) {
        const lx = leg.t.x * sc, lz = leg.t.z * sc;
        const c = Math.cos(F.yaw), sn = Math.sin(F.yaw);
        const p = this.root.position;
        const floor = p.z - 24;
        const gz = s.ground(p.x + c * lx + sn * lz, p.y + sn * lx - c * lz, floor + 18, floor - 20);
        if (gz === null) want = -14;
        else if (Number.isFinite(gz)) want = clamp(gz - floor, -14, 14);
      }
      this.gOff[i] += (want / sc - this.gOff[i]) * Math.min(1, F.dt * 16);
    }
    F.groundDrop = Math.max(0, -Math.min(this.gOff[0], this.gOff[1]));
  }

  // ---- breathing (faster and deeper after running) and idle weight
  // shifts; the pelvis: bob twice a stride, sway, twist with the steps,
  // sink on landings
  posePelvis(s, F) {
    const g = this.gait, sp = this.sp, T = F.T, run = F.run, duck = F.duck, still = F.still;
    this.exertion += (run - this.exertion) * Math.min(1, F.dt * (run > this.exertion ? 0.8 : 0.25));
    const breath = F.breath = Math.sin(T * (2.1 + this.exertion * 3.2));
    const shift = F.shift = (Math.sin(T * 0.43) * 0.8 + Math.sin(T * 0.19 + 1.3) * 0.5) * still * (1 - duck * 0.5);
    const bob = g.w * (0.5 - 0.5 * Math.cos(this.phase * 2)) * (0.5 + run * 1.8);
    this.hips.position.y = -(REST_DROP + duck * this.duckHip + F.comp + F.groundDrop) - bob - breath * 0.12 * still;
    this.hips.position.x = -duck * 2;
    this.hips.position.z = shift;
    this.hips.rotation.set(F.sw * 0.06 * g.w * (0.4 + run) - shift * 0.035, F.sw * 0.16 * g.w * (0.3 + run), 0);
    F.stepTwist = this.hips.rotation.y;
    this.hips.rotation.y += F.legRel; // (the pelvis with the legs)
    // roll into strafes and bank into turns
    dspring(sp.bank, F.side * 0.14 * run - clamp(F.yawRate * run * 0.05, -0.22, 0.22), 6, 0.7, F.dt);
    this.pose.rotation.set(sp.bank.a, 0, 0);
    this.stagePelvis(s.pose, F);
  }
  // staged poses (the victory stage): 'trophy', 'flip' (the trophy in one
  // paw, the bird with the other), 'cheer', 'clap', 'dab', 'point' (and
  // laugh), 'bag' (paws on the hips: the caller pumps s.ducked), 'ouch'
  // (waddling with something stuck in the bum), 'sob' (curled up on the floor)
  stagePelvis(P, F) {
    const B = this.B, L = this.L;
    if (P === 'sob') {
      // lying on its side
      this.pose.rotation.set(-1.45, 0, 0.08);
      this.pose.position.y = Math.max(B.rb, B.hip + L.w * 0.6) * 0.95;
      this.hips.position.set(0, 0, 0);
      this.hips.rotation.set(0, 0, 0);
      this.lying = true;
    } else if (this.lying) {
      this.lying = false;
      this.pose.position.y = this.hipHeight;
    }
    if (P === 'bag') this.hips.position.y -= Math.max(0, F.duck) * this.hipHeight * 0.4; // (squatting right down)
    if (P === 'ouch') {
      // a stiff waddle, bum out, rocking from foot to foot
      this.pose.rotation.x += Math.sin(this.phase) * 0.18 * this.gait.w;
      this.hips.rotation.z -= 0.22;
    }
  }

  // the neck's base moving up and down (the body's vertical speed plus the
  // pelvis sinking or bobbing) kicks the spine, neck and head: each lags
  // the one before, so landings ripple up to the head and ears
  rippleChain(F) {
    const sp = this.sp, dt = F.dt, dFs = F.dFs;
    const hy = this.hips.position.y;
    const vb = F.vz + (this.lastHipsY == null ? 0 : (hy - this.lastHipsY) * F.idt * F.sc);
    this.lastHipsY = hy;
    const dVb = F.dVb = this.lastVb == null ? 0 : clamp(vb - this.lastVb, -900, 900);
    this.lastVb = vb;
    sp.spine.v -= dVb * 0.003;
    sp.neck.v -= dVb * 0.005 - dFs * 0.0018;
    sp.head.v -= dVb * 0.0075 - dFs * 0.0028;
    dspring(sp.spine, 0, 12, 0.5, dt); bound(sp.spine, -0.5, 0.5);
    dspring(sp.neck, 0, 10, 0.42, dt); bound(sp.neck, -0.6, 0.6);
    dspring(sp.head, 0, 9, 0.36, dt); bound(sp.head, -0.7, 0.7);
  }

  // ---- spine and chest: lean, aim, flinch, breathe, turn into the stance
  poseTorso(s, F) {
    const g = this.gait, sp = this.sp, dt = F.dt, run = F.run, duck = F.duck, legRel = F.legRel;
    const pitch = F.pitch = THREE.MathUtils.degToRad(s.pitch);
    this.flinch = Math.max(0, this.flinch - dt * 3.5);
    const fl = F.fl = this.flinch * this.flinch, fside = F.fside = this.flinchSide || 1;
    // lean: forward into a run, back on a jump's rise, forward on the fall;
    // speeding up pitches it forward and it overshoots when stopping
    sp.lean.v -= F.dFs * 0.0045;
    dspring(sp.lean, F.air ? clamp(F.vz / 500, -0.9, 1) * 0.13 : -run * 0.24 * F.back, 7, 0.6, dt);
    const lean = bound(sp.lean, -0.6, 0.4);
    // airborne: curled up in the tuck, arched on the push off
    const airK = clamp(sp.air.a, -1, 1.15);
    const curl = F.curl = -F.comp * 0.022 + sp.spine.a - (this.jumped ? Math.max(0, airK) * 0.1 - Math.max(0, -airK) * 0.1 : 0);
    const twist = -F.stepTwist * 0.55;
    // (the spine and chest wind back what the legs turned: the torso on the aim)
    this.spine.rotation.set(fl * 0.12 * fside, twist - legRel * 0.45 + fl * 0.15 * fside, lean * 0.5 - pitch * 0.22 - duck * 0.14 + fl * 0.3 + curl);
    const stance = this.weapon && !this.weapon.userData.punch ? STANCE : 0;
    this.stanceT = (this.stanceT ?? stance) + (stance - (this.stanceT ?? stance)) * Math.min(1, dt * 6);
    // the shoulders roll against the hips and over the weight shift
    this.chest.rotation.set(fl * 0.08 * fside - F.sw * 0.05 * g.w * run + F.shift * 0.03, twist - legRel * 0.55 + this.stanceT + fl * 0.15 * fside,
      lean * 0.5 - pitch * 0.32 - duck * 0.1 + fl * 0.25 + F.breath * 0.014 + curl * 0.6);
    if (this.chestMesh) {
      const b = 1 + F.breath * (0.012 + this.exertion * 0.03);
      this.chestMesh.scale.set(b, 1, b);
    }
  }

  // ---- neck and head: idle glances, trailing the body's turns, steady
  // against the stride, looking at something
  turnHead(s, F) {
    const sp = this.sp, dt = F.dt, pitch = F.pitch, fl = F.fl, shift = F.shift;
    // idle glances
    const gl = this.glance;
    gl.t -= dt;
    if (gl.t <= 0) {
      const idle = F.move < 20 && !s.firing;
      gl.yaw = idle && Math.random() < 0.7 ? (Math.random() - 0.5) * 1.1 : 0;
      gl.t = gl.yaw ? 0.8 + Math.random() * 1.2 : 2 + Math.random() * 4;
    }
    if (F.move > 40 || s.firing) gl.yaw = 0;
    dspring(sp.glance, gl.yaw, 9, 0.8, dt);
    // the head trails the body's turns and swings past when they stop
    dspring(sp.turn, clamp(-F.yawRate * 0.035, -0.5, 0.5), 8, 0.45, dt);
    const glc = sp.glance.a, trn = sp.turn.a;
    // the head stays level against the stride's bob and the spine's curl
    const steady = this.gait.w * Math.cos(this.phase * 2) * 0.04 * F.run - F.curl * 0.5;
    this.neck.rotation.set(-shift * 0.02, glc * 0.4 + trn * 0.4, -pitch * 0.2 + fl * 0.3 + sp.neck.a + F.breath * 0.012 * F.still);
    this.head.rotation.set(fl * 0.35 * F.fside + shift * 0.03, glc * 0.6 + trn * 0.6,
      -pitch * 0.3 + fl * 0.4 + steady + sp.head.a);
    // look at something (the menu's mouse pointer): s.look = { yaw, pitch }
    // relative to the body, radians; the head leads, the neck follows
    const lk = s.look || this.gazeLook();
    const lyaw = lk ? clamp(lk.yaw, -1.2, 1.2) : 0, lpitch = lk ? clamp(lk.pitch, -0.7, 0.8) : 0;
    dspring(sp.lyH, lyaw, 11, 0.75, dt);
    dspring(sp.lyN, lyaw, 6, 0.85, dt);
    dspring(sp.lp, lpitch, 9, 0.8, dt);
    // the head faces the aim even with the chest turned into the stance
    this.neck.rotation.y -= (this.stanceT || 0) * 0.5;
    this.head.rotation.y -= (this.stanceT || 0) * 0.5;
    if (Math.abs(sp.lyH.a) + Math.abs(sp.lyN.a) + Math.abs(sp.lp.a) > 1e-3) {
      this.neck.rotation.y += sp.lyN.a * 0.4;
      this.head.rotation.y += sp.lyH.a * 0.6 + (sp.lyH.a - sp.lyN.a) * 0.4; // (the head ahead of the neck)
      this.neck.rotation.z += sp.lp.a * 0.3;
      this.head.rotation.z += sp.lp.a * 0.6;
    }
  }

  // the staged poses' torso and head (stagePelvis), then the sculpt's
  // cocked or nodding head and hunched back
  stageTorso(P, F) {
    const T = F.T;
    if (P === 'sob') {
      // curled up tight, shaken by sobs: quick hiccups in bursts
      const burst = 0.55 + 0.45 * Math.sin(T * 1.3);
      const sob = Math.pow(Math.max(0, Math.sin(T * 11)), 3) * burst;
      this.sobK = sob;
      this.spine.rotation.set(0, 0, -0.6 - sob * 0.08);
      this.chest.rotation.set(0, 0, -0.5 + sob * 0.14 + F.breath * 0.02);
      this.neck.rotation.set(0, 0, 0.15 + sob * 0.1);
      this.head.rotation.set(Math.sin(T * 23) * 0.06 * sob, 0, 0.5 + sob * 0.18);
      return;
    }
    if (P === 'dab') {
      // the face buried in the crook of the left elbow, the right arm flung up
      this.chest.rotation.z -= 0.15;
      this.neck.rotation.z -= 0.25;
      this.head.rotation.z -= 0.35;
      this.head.rotation.y -= 0.5;
    } else if (P === 'point') {
      // head thrown back laughing, shaking with it
      const ha = Math.sin(T * 13);
      this.chest.rotation.z += 0.1 + ha * 0.03;
      this.head.rotation.z += 0.3 + ha * 0.08;
    } else if (P === 'ouch') {
      this.spine.rotation.z -= 0.3;
      this.chest.rotation.z -= 0.08;
      this.neck.rotation.z += 0.15;
      this.head.rotation.z += 0.22;
    }
    // the sculpt: a cocked or nodding head, a hunched back
    this.head.rotation.x += this.headOff.x;
    this.head.rotation.z += this.headOff.z;
    this.chest.rotation.z -= this.hunch;
  }

  // ---- legs: stance feet stay planted, swing feet arc forward; IK does the rest
  placeLegs(s, F) {
    const P = s.pose;
    this.pose.updateMatrix();
    this.hips.updateMatrix();
    _inv.multiplyMatrices(this.pose.matrix, this.hips.matrix).invert();   // inner -> pelvis space
    _q2.copy(this.pose.quaternion).multiply(this.hips.quaternion).invert();
    this.airPose(F);
    for (let i = 0; i < 2; i++) this.placeLeg(this.legs[i], i, P, F);
  }
  // airborne pose by vertical speed (into F.ak): a jump leaves with the
  // legs straight (push off), tucks them up over the top, then reaches for
  // the floor on a long fall; stepping off a ledge just reaches
  airPose(F) {
    const vz = F.vz;
    let airTo = 0;
    if (F.air && this.jumped) airTo = vz > 160 ? 0.75 : vz > -220 ? 1 : clamp(1 - (-220 - vz) / 260, 0, 1);
    dspring(this.sp.air, airTo, 10, 0.7, F.dt);
    F.ak = bound(this.sp.air, -1, 1.15);
  }
  // one leg: its foot's target (eased), then hip and knee by IK
  placeLeg(leg, i, P, F) {
    const L = this.L, dt = F.dt, air = F.air;
    const roll = air ? this.airFoot(leg, F) : this.stepFoot(leg, i, P, F);
    if (!leg.t) leg.t = _v.clone();
    else leg.t.lerp(_v, Math.min(1, dt * (air ? 14 : 28)));
    leg.roll += (roll - leg.roll) * Math.min(1, dt * 20);
    _v2.copy(leg.t).applyMatrix4(_inv);
    this.legAim(leg, P);
    twoBoneIK(leg.hip, leg.knee, L.thigh, L.shin, leg.hip.position, _v2, _pole);
    // the foot stays flat on the floor (plus heel / toe roll)
    if (P === 'sob') leg.ankle.rotation.set(0, 0, -0.35);
    else {
      _q.setFromAxisAngle(Z_AXIS, leg.roll).premultiply(_q3.setFromAxisAngle(Y_AXIS, F.legRel)).premultiply(_q2);
      leg.ankle.quaternion.copy(leg.hip.quaternion).multiply(leg.knee.quaternion).invert().multiply(_q);
    }
  }
  // the knee's pole (into _pole), and a staged pose's own foot target
  // (into _v2, pelvis space)
  legAim(leg, P) {
    const L = this.L;
    if (P === 'sob') {
      // knees pulled up to the chest (pelvis space)
      _v2.set(L.thigh * 0.5 + leg.side * 1.2, -L.shin * 0.3, leg.side * this.B.hip * 1.05);
      _pole.copy(leg.hip.position).add(_v.set(20, 14, leg.side * 2));
    } else if (P === 'ouch') _pole.copy(leg.hip.position).add(_v.set(12, -4, -leg.side * 4)); // knock-kneed
    else _pole.copy(leg.hip.position).add(_v.set(12, -4, leg.side * 3));
  }
  // a foot on the ground (into _v, inner space): planted for the stance,
  // arcing forward on the swing; returns its heel / toe roll
  stepFoot(leg, i, P, F) {
    const g = this.gait, duty = F.duty, stride = F.stride;
    const u = (g.phase + (leg.side > 0 ? 0.5 : 0)) % 1;
    let along, lift = 0, roll = 0;
    if (u < duty) {
      const k = u / duty;
      along = stride * (0.5 - k);
      if (k > 0.75) roll = -0.55 * (k - 0.75) / 0.25 * g.w; // heel comes up before the push off
    } else {
      const k = (u - duty) / (1 - duty);
      along = stride * (k * k * (3 - 2 * k) - 0.5);
      lift = Math.sin(Math.PI * k) * (2 + F.run * 5 + stride * 0.1) * g.w;
      roll = (-0.55 * (1 - k) * (1 - k) + 0.6 * k * (1 - k)) * g.w;       // toe off, toe up to land
    }
    // (the stance turned with the legs)
    const hz = leg.side * (this.B.hip * (P === 'ouch' ? 0.6 : 1) + F.duck * 1.5);
    _v.set(0.6 * F.lc + hz * F.ls + F.dx * along, this.gOff[i] + this.ankleH + lift, -0.6 * F.ls + hz * F.lc + F.dz * along);
    return roll;
  }
  // a foot in the air (into _v): tucked, one knee up, the other trailing;
  // stretched, both legs long under the body, toes pointed; neutral:
  // reaching for the floor. Returns its roll.
  airFoot(leg, F) {
    const ak = F.ak, reach = this.L.thigh + this.L.shin;
    const hy = this.hipHeight + this.hips.position.y;
    const kick = Math.sin(F.T * 5 + leg.side) * 1.2 * (1 - Math.abs(ak) * 0.6);
    const down = [1.5 + kick, hy - reach * 0.93, 0.25];
    const to = ak >= 0
      ? (leg.side > 0 ? [5, hy - reach * 0.55, 0.4] : [-3, hy - reach * 0.84, -0.1])
      : [-2.5 + leg.side * 0.8, hy - reach * 0.99, -0.75];
    const k = Math.abs(ak);
    _v.set(down[0] + (to[0] - down[0]) * k, down[1] + (to[1] - down[1]) * k, leg.side * this.B.hip * (1.12 + Math.max(0, ak) * 0.08));
    return down[2] + (to[2] - down[2]) * k;
  }

  // ---- the gun follows the aim (the hands grip it by IK: placeArms). It
  // dips and bounces back with the body's jolts, sways with the stride and
  // rises with the breath; the hands follow it.
  holdGun(s, F) {
    const sp = this.sp, g = this.gait, dt = F.dt, run = F.run;
    const mount = this.weaponMount;
    sp.gun.v -= F.dVb * 0.035;
    dspring(sp.gun, 0, 11, 0.45, dt);
    const gun = F.gun = bound(sp.gun, -3, 3);
    mount.rotation.z = -F.pitch - this.spine.rotation.z - this.chest.rotation.z - F.fl * 0.4 + F.curl * 0.5 + gun * 0.05;
    mount.rotation.y = -(this.spine.rotation.y + this.chest.rotation.y) - F.legRel; // square to the aim again
    mount.position.y = this.mountY + g.w * Math.cos(this.phase * 2) * 0.35 * (0.3 + run) + gun + F.breath * 0.12 * F.still;
    mount.position.z = 2.5 + g.w * F.sw * 0.3 * run;
    const w = this.weapon;
    if (w) {
      this.weaponTime = (this.weaponTime || 0) + dt;
      animateWeapon(w, dt, s.firing, this.weaponTime);
      w.position.x = s.firing && !w.userData.punch ? -1.5 * Math.random() : 0;
      if (w.userData.punch) {
        this.punchT = Math.max(0, (this.punchT || 0) - dt);
        animatePunch(w, this.punchT > 0 ? 1 - this.punchT / 0.4 : 0);
      }
    }
    mount.updateMatrix();
    F.fore = w ? Math.min(6.5, (w.userData.muzzle?.position.x || 16) * 0.38) : 0;
  }

  // ---- the arms: each paw to its target (armTarget), by IK
  placeArms(s, F) {
    const dt = F.dt;
    for (const arm of this.arms) {
      const bird = s.pose === 'flip' && arm.side > 0;
      // (a paw on a grip or handle: graspIK)
      const holding = this.armTarget(arm, s, F);
      if (this.spasm > 0) _v.add(_v2.set((Math.random() - 0.5) * 14, (Math.random() - 0.3) * 14, (Math.random() - 0.5) * 12).multiplyScalar(Math.min(1, this.spasm * 3)));
      if (!arm.t) arm.t = _v.clone();
      else arm.t.lerp(_v, Math.min(1, dt * 30));
      if (bird || (s.pose === 'dab' && arm.side < 0)) _pole.copy(arm.sh.position).add(_v.set(10, -12, arm.side * 3)); // elbow down: forearm up
      else if (s.pose) _pole.copy(arm.sh.position).add(_v.set(-6, 2, arm.side * 12)); // elbows out
      else _pole.copy(arm.sh.position).add(_v.set(-8, -6, arm.side * 9));
      // (holding something: the paw's grasp on it, not the wrist)
      if (holding) graspIK(arm, this.armU, this.armF, arm.t, _pole);
      else twoBoneIK(arm.sh, arm.elbow, this.armU, this.armF, arm.sh.position, arm.t, _pole);
    }
  }
  // where a paw goes (into _v, chest space): a staged pose's place, the
  // gun's grips, a guard, or swinging; true: it holds something there
  armTarget(arm, s, F) {
    const pose = s.pose && ARM_POSES[s.pose];
    if (pose) return pose(this, arm, F.T);
    const w = this.weapon;
    if (w && !(w.userData.punch && arm.side < 0)) {
      this.gripTarget(arm, w, F);
      return true;
    }
    if (w) {
      // rubber fist: the free hand up in a guard
      _v.set(6, this.B.h - 8 - this.chestY + F.breath * 0.3, arm.side * 4);
      return false;
    }
    this.swingTarget(arm, F);
    return false;
  }
  // a paw on the gun (into _v): right hand on the grip, left under the
  // barrel (a cleaned gun knows its own grip and forward hold: weapons.js)
  gripTarget(arm, w, F) {
    const gp = w.userData.grips?.[arm.side > 0 ? 0 : 1];
    if (gp) _v.copy(gp);
    else _v.set(arm.side > 0 ? -0.5 : F.fore, arm.side > 0 ? -1.4 : -1.6, arm.side > 0 ? 0.4 : -0.6);
    _v.multiply(w.scale).add(w.position).applyMatrix4(this.weaponMount.matrix);
  }
  // empty handed (into _v): arms swing opposite the legs
  // (flung up and out for balance in the air)
  swingTarget(arm, F) {
    const swing = Math.sin(this.phase + (arm.side > 0 ? Math.PI : 0)) * 5 * this.gait.w * (0.4 + F.run);
    const up = F.air ? 7 * Math.max(0, 1 - Math.abs(F.ak) * 0.5) : 0;
    _v.set(arm.sh.position.x + swing, arm.sh.position.y - (this.armU + this.armF) * 0.84 + up - F.gun * 0.6, arm.sh.position.z + arm.side * (2 + up * 0.5));
  }

  // ---- fur: the tips trail behind movement, droop, flick on landings and
  // sway in a light breeze (root space: x forward, y left, z up)
  pushFur(F) {
    if (!this.furUniforms) return;
    const T = F.T;
    const wind = 0.22 + 0.12 * Math.sin(T * 0.37);
    _v.set(-F.fs * 0.0028 + Math.sin(T * 1.7 + this.phase) * wind, F.ss * 0.0028 + Math.cos(T * 1.3) * wind * 0.8,
      -0.35 * (this.coat.droop ?? 1) - F.vz * 0.0009 + F.squash * 0.6);
    if (_v.length() > 1.3) _v.setLength(1.3);
    this.furPush.lerp(_v, Math.min(1, F.dt * 8));
    this.furUniforms.uFurPush.value.copy(this.furPush);
  }

  // a big hit's spasm shakes the head and chest
  spasmJolt(dt) {
    this.spasm = Math.max(0, this.spasm - dt);
    const k = Math.min(1, this.spasm * 3);
    this.head.rotation.x += (Math.random() - 0.5) * 0.9 * k;
    this.head.rotation.z += (Math.random() - 0.5) * 0.7 * k;
    this.chest.rotation.x += (Math.random() - 0.5) * 0.4 * k;
  }

  // ---- secondary motion: tail wags and trails, ears flop. Both take the
  // body's jolts as impulses (the tail tip more than its root), so a
  // landing whips down the tail a beat after the body stops.
  swayTail(F) {
    const T = F.T, run = F.run, dt = F.dt, yawRate = F.yawRate;
    const n = this.tailSegs.length;
    for (let i = 0; i < n; i++) {
      const seg = this.tailSegs[i];
      const wag = Math.sin(T * (3 + run * 7) - i * 0.9) * (0.1 + run * 0.22 + (F.move < 20 ? 0.08 : 0)) * this.tailSway;
      const k = 110 - i * 18;
      seg.x.v -= yawRate * dt * 0.6 * (1 + i * 0.3);
      spring(seg.x, wag + yawRate * 0.05 * (1 + i * 0.4) + F.side * 0.25, k, 9, dt);
      // trails below on the way up, streams above on the way down
      const lift = F.air ? clamp(F.vz / 280, -1.1, 1) * 0.32 : run * 0.12;
      seg.z.v += F.dVb * 0.009 * (1 + i * 0.35);
      spring(seg.z, lift * (i ? 0.6 : 1), k, 8, dt);
      seg.g.rotation.x = seg.restX + seg.x.a;
      seg.g.rotation.z = seg.rest + seg.z.a;
    }
  }
  flopEars(F) {
    const dt = F.dt, air = F.air, vz = F.vz;
    const twitch = F.still > 0.8 && Math.random() < dt * 0.35 ? (Math.random() - 0.5) * 7 : 0;
    for (const ear of this.ears) {
      ear.z.v += (F.dVb * 0.011 + F.dFs * 0.008) * ear.flop + twitch * (ear.side > 0 ? 1 : 0.4);
      spring(ear.z, (air ? 0.15 + clamp(-vz / 1500, 0, 0.3) : 0) * ear.flop, 70, 7, dt);
      spring(ear.x, ear.side * (0.05 + (air && vz < 0 ? Math.min(0.3, -vz / 1500) : 0)) * ear.flop - F.yawRate * 0.03 * ear.flop, 70, 7, dt);
      ear.g.rotation.z = ear.z.a;
      ear.g.rotation.x = ear.x.a;
    }
  }
  // tufts, feathers and fins sway on their groups' springs, at most
  // CARD_HZ times a second (the kicks of the frames in between add up):
  // hundreds of frames a second of springs nobody can tell apart
  swayCards(F) {
    if (!this.cards.cards.length) return;
    const C = this.cardAcc || (this.cardAcc = { dt: 0, dVb: 0, dFs: 0, yaw: 0 });
    C.dt += F.dt; C.dVb += F.dVb; C.dFs += F.dFs; C.yaw += F.yawRate * F.dt;
    if (C.dt >= 1 / CARD_HZ) {
      this.cards.update(C.dt, { dVb: C.dVb, dFs: C.dFs, yawRate: C.yaw / C.dt, run: F.run, air: F.air, T: F.T }, spring);
      C.dt = C.dVb = C.dFs = C.yaw = 0;
    }
  }

  // Eyes on something: target {x, y, z} in world space, kept by reference
  // (a moving rocket keeps being followed; target.dead drops it), kind
  // 'threat' (pinpoint pupils), 'player' or 'camera'. null: idle glances.
  setGaze(target, kind = null) {
    this.gazeAt = target || null;
    this.gazeKind = target ? kind : null;
  }

  // a little of the head turns with the eyes (when nothing else steers it)
  gazeLook() {
    const g = this.gazeAt;
    if (!g || g.dead || !this.eyeRig) return null;
    const p = this.root.position;
    const dx = g.x - p.x, dy = g.y - p.y, dz = g.z - (p.z + this.topZ - 6);
    const yaw = wrapPi(Math.atan2(dy, dx) - this.root.rotation.z);
    if (Math.abs(yaw) > 2.2) return null; // behind: only the eyes strain
    const o = this._look || (this._look = { yaw: 0, pitch: 0 });
    o.yaw = clamp(yaw, -1.2, 1.2) * 0.4;
    o.pitch = clamp(Math.atan2(dz, Math.hypot(dx, dy)), -0.7, 0.8) * 0.35;
    return o;
  }

  // The eyes, every frame (cheap: no matrix inverse, a few springs). Each
  // eye has a spot it looks at (u across, v up, -1..1 of its socket): the
  // gaze target plus idle saccades, snapping there in quick darts. The
  // sculpt's craziness makes them dart more, twitch and now and then split
  // up; a lazy eye wanders off on its own; googly pupils are loose discs
  // that fall with gravity and rattle with the head's jolts. Pupils shrink
  // to pinpoints for a threat or a hit and open wide when calm.
  updateEyes(dt) {
    const E = this.eyeRig;
    if (!E || this.mood || !FACE.eyes) return;
    const K = this.sculpt, T = this.time, crazy = K.crazy;
    const me = this.head.matrixWorld.elements;
    // the head's axes in the world (columns, scaled): local = dot / |axis|^2
    const ix = 1 / (me[0] * me[0] + me[1] * me[1] + me[2] * me[2] || 1);
    const iy = 1 / (me[4] * me[4] + me[5] * me[5] + me[6] * me[6] || 1);
    const iz = 1 / (me[8] * me[8] + me[9] * me[9] + me[10] * me[10] || 1);
    const g = this.gazeAt, has = !!g && !g.dead;
    EYE.tu = 0; EYE.tv = 0;
    if (has) gazeSpot(E, g, me, ix, iy, iz);
    saccade(E, has, crazy, dt);
    // pupils: pinpoints for a threat or a hit, wide at you, breathing, a crazy throb
    const dil = pupilDilation(T, has ? this.gazeKind : null, this.flinch, crazy);
    E.dil += (dil - E.dil) * Math.min(1, dt * (dil < E.dil ? 14 : 3));
    EYE.gu = 0; EYE.gv = 0; EYE.au = 0; EYE.av = 0;
    if (K.googly) googlyJolt(E, me, iy, iz, dt);
    for (const e of E.eyes) aimEye(E, e, K, dt);
  }

  resetPose() {
    this.death = null;
    this.showGun();
    this.pose.rotation.set(0, 0, 0);
    this.pose.position.set(0, this.hipHeight, 0);
    this.hips.position.set(0, 0, 0);
    for (const l of this.legs) { l.t = null; l.hip.rotation.set(0, 0, 0); l.knee.rotation.set(0, 0, 0); l.ankle.rotation.set(0, 0, 0); }
    for (const a of this.arms) a.t = null;
    this.lastYaw = this.lastVz = this.lastFs = this.lastVb = this.lastHipsY = this.legYaw = this.lastLegYaw = null;
    this.legSwing = false;
    this.sp = newSprings();
    this.wasGround = true;
    this.fallVz = 0;
    this.jumped = false;
    this.root.visible = true;
  }

  // Violent deaths: knocked flying and tumbling with flailing limbs, or
  // crumpling at the knees; then lying still.
  updateDeath(s, dt) {
    if (!this.death) this.startDeath(s);
    const d = this.death;
    d.t += dt;
    const t = d.t;
    this.flailLimbs(d, t, Math.max(0, 1 - t / 1.4));
    DEATHS[d.variant](this, d, s, dt, t);
    // lower the pivot as the body goes horizontal so it lies on the floor
    const flat = Math.min(1, Math.abs(Math.sin(this.pose.rotation.z)) + Math.abs(Math.sin(this.pose.rotation.x)));
    this.pose.position.y = this.hipHeight * (1 - flat * 0.75);
    this.hips.position.y = 0;
  }

  // how they die: blown off their feet by a big hit (or in the air), else
  // crumpling or spinning round at random
  startDeath(s) {
    const fs = s.forwardSpeed || 0, ss = s.sideSpeed || 0, vz = s.vz || 0;
    const force = Math.hypot(fs, ss, vz);
    const variant = force > 280 || !s.onGround ? 'blown' : Math.random() < 0.5 ? 'crumple' : 'spin';
    // pushed backwards (hit from the front) unless the push goes forward
    const dir = fs > 40 ? -1 : 1;
    this.death = {
      variant, dir, t: 0,
      spin: {
        x: (Math.random() - 0.5) * 6 + ss / 60,
        y: (Math.random() - 0.5) * 8,
        z: dir * (4 + Math.min(10, force / 60)),
      },
      seed: Math.random() * 10,
    };
    this.flinch = 1;
    this.showGun(); // (none: it drops as a pickup)
  }

  // limbs flail wildly at first, then go limp (flail: 1 -> 0)
  flailLimbs(d, t, flail) {
    for (const leg of this.legs) {
      leg.hip.rotation.z = Math.sin(t * 17 + leg.side + d.seed) * 1.1 * flail + 0.3;
      leg.knee.rotation.z = -0.6 - Math.abs(Math.sin(t * 13 + leg.side * 2)) * 0.9 * flail;
      leg.hip.rotation.x = leg.side * (0.25 + 0.35 * flail);
    }
    for (const arm of this.arms) {
      arm.sh.rotation.z = 1.6 + Math.sin(t * 15 + arm.side * 3 + d.seed) * 1.4 * flail;
      arm.sh.rotation.x = arm.side * (0.9 + 0.6 * Math.sin(t * 11) * flail);
      arm.elbow.rotation.z = 0.8 + 0.6 * Math.sin(t * 19) * flail;
    }
    this.head.rotation.z = d.dir * 0.6 + Math.sin(t * 21) * 0.4 * flail;
    this.head.rotation.x = Math.sin(t * 9 + d.seed) * 0.5 * flail;
    if (this.tail) this.tail.rotation.x = Math.sin(t * 25) * 0.8 * flail;
  }

  // Detach the body into separate world-space pieces for gibs.
  detachParts() {
    this.root.updateMatrixWorld(true);
    // (the still parts are left out of the matrix update, forced or not:
    // their place now, from their joint's; buildSkin)
    this.root.traverse((o) => { if (!o.matrixWorldAutoUpdate && o.parent) o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix); });
    const groups = [this.head, ...this.arms.map((a) => a.sh), ...this.legs.map((l) => l.hip)];
    if (this.tail) groups.push(this.tail);
    groups.push(this.chest, this.spine); // what's left of it
    const parts = [];
    const tmp = new THREE.Vector3();
    const still = this.gridLight.freeze(); // lit as the beast was, whatever it does next
    for (const g of groups) {
      const piece = new THREE.Group();
      g.updateMatrixWorld(true);
      g.traverse((o) => {
        if (!o.isMesh || o.userData.isShell) return;
        // skip children of other detached groups (arms live under the chest)
        let p = o.parent;
        while (p && p !== g) { if (groups.includes(p)) return; p = p.parent; }
        // the gun goes as it's drawn (the body's own meshes are hidden bones:
        // they go regardless); not its hidden flashes and smoke
        if (this.inGun(o)) for (let q = o; q && q !== this.weaponMount; q = q.parent) if (!q.visible) return;
        const m = o.clone(false); // (its children come on their own)
        m.material = still(m.material);
        m.matrixAutoUpdate = true;
        m.visible = true;
        o.matrixWorld.decompose(m.position, m.quaternion, m.scale);
        piece.add(m);
      });
      if (!piece.children.length) continue;
      // recentre the piece on its own centre
      const box = new THREE.Box3().setFromObject(piece);
      box.getCenter(tmp);
      for (const c of piece.children) c.position.sub(tmp);
      piece.position.copy(tmp);
      parts.push(bakeRigid(bakeGib(piece, still.light))); // (a rigid lump: one draw, plus its textured parts)
    }
    return parts;
  }

  // Snapshot of the skeleton for a ragdoll (see render/ragdoll.js): world
  // positions of the joints and the rigid body parts as world-space clones,
  // each tagged with the bone (a -> b) it rides on.
  ragdollRig() {
    this.root.updateMatrixWorld(true);
    const wp = (g, x = 0, y = 0, z = 0) => {
      const v = g.localToWorld(new THREE.Vector3(x, y, z));
      return [v.x, v.y, v.z];
    };
    const joints = {
      spine: wp(this.chest),
      neck: wp(this.neck),
      head: wp(this.head, 0, 8, 0),
    };
    const sideName = (s) => (s < 0 ? 'L' : 'R');
    for (const arm of this.arms) {
      const s = sideName(arm.side);
      joints['sh' + s] = wp(arm.sh);
      joints['elbow' + s] = wp(arm.elbow);
      joints['hand' + s] = wp(arm.hand);
    }
    for (const leg of this.legs) {
      const s = sideName(leg.side);
      joints['hip' + s] = wp(leg.hip);
      joints['knee' + s] = wp(leg.knee);
      joints['ankle' + s] = wp(leg.ankle);
      joints['toe' + s] = wp(leg.ankle, 5, -0.5, 0);
    }
    this.tailSegs.forEach((seg, i) => { joints['tail' + i] = wp(seg.g); });
    if (this.tailSegs.length) {
      const last = this.tailSegs[this.tailSegs.length - 1];
      joints['tail' + this.tailSegs.length] = wp(last.g, 0, -last.len, 0);
    }
    // every group that becomes its own piece; meshes belong to the nearest one
    const owners = [this.spine, this.chest, this.head, ...this.arms.flatMap((a) => [a.sh, a.elbow]),
      ...this.legs.flatMap((l) => [l.hip, l.knee, l.ankle]), ...this.tailSegs.map((t) => t.g),
      this.weaponMount]; // not a piece: the gun drops as a pickup instead
    const still = this.gridLight.freeze(); // the corpse keeps the light it died in
    const collect = (groups) => {
      const piece = new THREE.Group();
      for (const g of groups) {
        g.traverse((o) => {
          if (!o.isMesh || o.userData.isShell) return;
          let p = o.parent;
          while (p && p !== g) { if (owners.includes(p)) return; p = p.parent; }
          const m = o.clone();
          m.material = still(m.material);
          m.visible = true;
          o.matrixWorld.decompose(m.position, m.quaternion, m.scale);
          piece.add(m);
        });
      }
      return bakeRigid(piece); // (a rigid lump: one draw per material)
    };
    const pieces = [
      { obj: collect([this.spine]), a: ['hipL', 'hipR'], b: 'spine', ref: 'hips' },
      { obj: collect([this.chest]), a: 'spine', b: 'neck' },
      { obj: collect([this.head]), a: 'neck', b: 'head' },
    ];
    for (const arm of this.arms) {
      const s = sideName(arm.side);
      pieces.push({ obj: collect([arm.sh]), a: 'sh' + s, b: 'elbow' + s });
      pieces.push({ obj: collect([arm.elbow]), a: 'elbow' + s, b: 'hand' + s });
    }
    for (const leg of this.legs) {
      const s = sideName(leg.side);
      pieces.push({ obj: collect([leg.hip]), a: 'hip' + s, b: 'knee' + s, ref: 'hips' });
      pieces.push({ obj: collect([leg.knee]), a: 'knee' + s, b: 'ankle' + s, ref: 'hips' });
      pieces.push({ obj: collect([leg.ankle]), a: 'ankle' + s, b: 'toe' + s, ref: 'hips' });
    }
    this.tailSegs.forEach((seg, i) => {
      pieces.push({ obj: collect([seg.g]), a: 'tail' + i, b: 'tail' + (i + 1), ref: 'hips' });
    });
    return { joints, pieces: pieces.filter((p) => p.obj.children.length) };
  }

  // Called when this player swings the rubber fist
  punch() { this.punchT = 0.4; }

  // Powerup visuals: a glowing shell around the body in the powerup's colour
  // (quad blue, battle suit gold, regen red...), invisibility hides the body
  // and leaves only a faint shimmer.
  setPowerups(list, time = 0) {
    const key = list.join();
    if (key !== this.pwKey) this.switchPowerups(list, key);
    if (this.powColor) this.pulsePowColor(list, time);
    // the gun in their hands gets its shell the first time it's held while
    // invisible (bots switch guns all the time; each gun is kept, shell and all)
    const w = this.weapon;
    if (w && this.hasShell && !this.shelledGuns.has(w)) {
      this.shelledGuns.add(w);
      this.shellCopies(w, (o) => o.visible);
    }
    if (this.hasShell) this.pulseShell(list, time);
  }

  // a new set of powerups: the shell shown or hidden, the body's glow colour
  switchPowerups(list, key) {
    this.pwKey = key;
    const main = list.find((k) => k !== 'invis');
    const invis = list.includes('invis');
    const color = main ? POWERUP_COLORS[main] : 0xc8d8ff;
    // the shell (a see-through copy of the body) only for invisibility,
    // where it's all there is to see; any other powerup glows in the
    // body's own shader (GridLight's uPowCol): no extra mesh or draw.
    // (built the first time they go invisible: most beasts never do)
    if (invis && !this.shellMeshes) this.buildShell();
    if (this.shellMeshes) {
      this.shellMat.color.set(color);
      for (const m of this.shellMeshes) m.visible = invis;
      this.shellMat.opacity = invis && !main ? 0.12 : 0.4;
    }
    this.shellInvis = invis;
    this.showBody();
    this.hasShell = invis;
    this.powColor = main && !invis ? (this.powColor || new THREE.Color()).set(color) : null;
    if (!this.powColor) this.gridLight.uniforms.uPowCol.value.setRGB(0, 0, 0);
  }

  // the body's glow: pulsing, cycling through the colours when carrying several
  pulsePowColor(list, time) {
    const mains = list.filter((k) => k !== 'invis');
    if (mains.length > 1) cyclePowColor(this.powColor, mains, time);
    const p = 0.5 + 0.5 * Math.sin(time * 6);
    this.gridLight.uniforms.uPowCol.value.copy(this.powColor).multiplyScalar(0.55 + 0.45 * p);
  }

  // the invisible's shell: pulse and shimmer
  pulseShell(list, time) {
    // carrying several: the shell cycles through their colours
    const mains = list.filter((k) => k !== 'invis');
    if (mains.length > 1) this.shellMat.color.copy(cyclePowColor(_pwA, mains, time));
    const p = 0.5 + 0.5 * Math.sin(time * 6);
    this.shellMat.opacity = this.shellInvis ? 0.06 + 0.1 * p : 0.28 + 0.2 * p;
    this.shellScale.value = 1.04 + 0.02 * p;
    this.shellPush.value = 1.3 + 0.5 * p; // (model units: a beast is ~50 tall)
    const s = 1.12 + 0.04 * p; // (the gun's parts: scaled copies, pushed out too)
    for (const m of this.shellMeshes) if (m.userData.baseScale) m.scale.copy(m.userData.baseScale).multiplyScalar(s);
  }

  buildShell() {
    this.shellMat = new THREE.MeshBasicMaterial({
      color: 0x3a7bff, transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    });
    this.shellMeshes = [];
    // The body's shell is one skinned mesh on the body's own skeleton (one
    // draw, no scene nodes per part): each part blown up about its own
    // origin in the vertex shader, as a scaled copy of the part would be.
    // Every part is also pushed out along its normals (uShellPush), so the
    // shell is as thick over a claw as over the belly and nothing pokes through.
    this.shellScale = { value: 1 };
    this.shellPush = { value: 0 };
    const skeleton = this.skinMeshes[0]?.skeleton;
    const bones = new Set(skeleton?.bones);
    if (skeleton) {
      const geos = this.skinMeshes.map((sk) => {
        const g = new THREE.BufferGeometry();
        for (const k of ['position', 'normal', 'skinIndex', 'skinWeight']) g.setAttribute(k, sk.geometry.getAttribute(k));
        return g;
      });
      const geo = mergeGeometries(geos);
      geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 64);
      // (the plain meshes below scale themselves: no USE_SKINNING there)
      this.shellMat.onBeforeCompile = (sh) => {
        sh.uniforms.uShellScale = this.shellScale;
        sh.uniforms.uShellPush = this.shellPush;
        sh.vertexShader = 'uniform float uShellScale;\nuniform float uShellPush;\n#ifdef USE_SKINNING\nattribute vec3 aOrigin;\n#endif\n' + sh.vertexShader.replace('#include <begin_vertex>',
          '#include <begin_vertex>\n#ifdef USE_SKINNING\n  transformed = aOrigin + (transformed - aOrigin) * uShellScale;\n  transformed += normalize(normal) * uShellPush;\n#else\n  transformed += normalize(normal) * uShellPush * 0.4;\n#endif');
      };
      this.shellMat.customProgramCacheKey = () => 'beast-shell';
      const sh = new THREE.SkinnedMesh(geo, this.shellMat);
      sh.bind(skeleton, new THREE.Matrix4());
      sh.boundingSphere = geo.boundingSphere.clone();
      sh.userData.isShell = true;
      sh.visible = false;
      this.root.add(sh);
      this.shellMeshes.push(sh);
    }
    // the rest (eyes...) outside the skeleton and the gun: a scaled copy of each mesh
    this.shellCopies(this.root, (o) => !bones.has(o) && !this.inGun(o));
    this.shelledGuns = new Set();
  }

  inGun(o) {
    for (let p = o.parent; p; p = p.parent) if (p === this.weaponMount) return true;
    return false;
  }

  // a shell copy of every mesh under `root` that `want`s one, beside it
  shellCopies(root, want) {
    const meshes = [];
    root.traverse((o) => { if (o.isMesh && !o.userData.isShell && !o.userData.skin && want(o)) meshes.push(o); });
    for (const o of meshes) {
      const sh = new THREE.Mesh(o.geometry, this.shellMat);
      sh.userData.isShell = true;
      sh.userData.baseScale = o.scale.clone();
      sh.position.copy(o.position);
      sh.rotation.copy(o.rotation);
      sh.visible = !!this.hasShell;
      o.parent.add(sh);
      this.shellMeshes.push(sh);
    }
  }

  // Colors used for gibs / blood chunks
  get colors() { return [this.appearance.fur, this.appearance.belly, this.appearance.accent]; }

  // "Bright" skin (Pro: enemy colours): the body glows in `color`, so it
  // reads in the darkest corner like Quake Live's bright models. The lit
  // materials are this model's own grid-light copies (fur included).
  setBright(color, k = 0.45) {
    const glow = new THREE.Color(color).multiplyScalar(k);
    this.root.traverse((o) => {
      if (!o.isMesh || o.userData.isShell) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m?.emissive) m.emissive.copy(glow);
    });
  }

  dispose() {
    // (a skinned mesh's bones live in a texture of their own)
    // (a gun's geometry is every copy's: sharedGeometry)
    this.disposed = true;
    this.root.traverse((o) => { if (o.isMesh && !sharedGeometry(o.geometry)) o.geometry.dispose(); if (o.isSkinnedMesh) o.skeleton?.dispose(); });
    for (const g of this.guns?.values() || []) if (!g.parent) g.traverse((o) => { if (o.isMesh && !sharedGeometry(o.geometry)) o.geometry.dispose(); });
    for (const g of this.gunLods?.values() || []) if (!g.parent) g.geometry.dispose();
  }
}

function panda(kind) { return kind === 'panda'; }


const POWERUP_COLORS = {
  quad: 0x3a7bff, battlesuit: 0xffc830, haste: 0xff9a30, invis: 0xc8d8ff, regen: 0xff3040, flight: 0xb060ff,
};

function nearestTurn(current, target) {
  // pick target +/- 2*PI*n closest to the current angle
  const twoPi = Math.PI * 2;
  return target + Math.round((current - target) / twoPi) * twoPi;
}

// Rubber fist swing: phase 0..1 -> shoot out fast, wobble, pull back slower.
export function animatePunch(weapon, phase) {
  const fist = weapon.userData.punch, spring = weapon.userData.spring;
  if (!fist) return;
  let ext = 0;
  if (phase > 0 && phase < 1) {
    ext = phase < 0.25 ? phase / 0.25 : 1 - (phase - 0.25) / 0.75;
    ext = Math.max(0, ext) * (1 + Math.sin(phase * 40) * 0.08 * (1 - phase)); // rubbery wobble
  }
  fist.position.x = 13 + ext * 16;
  fist.scale.set(1 + ext * 0.12, 1 - ext * 0.06, 1 - ext * 0.06); // squash & stretch
  spring.scale.x = 1 + ext * 2.6;
}
