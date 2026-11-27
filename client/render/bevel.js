// Shader bevels: models are built from crisp, plain boxes (12 triangles
// each), and the fragment shader makes their edges *look* rounded. Every
// box's vertices carry the box's own frame (aBoxP: the vertex in the box's
// local space, centred; aBoxH: its half-extents, w = 2 marking a tagged
// geometry). Near two or more faces (an edge or a corner) the normal is
// bent along a rounded box's SDF gradient, so the light wraps round the
// edge while the silhouette stays sharp. The same band gets a little
// surface character: hard parts (guns, items) a worn bright rim and a line
// of grime where the edge starts to turn, soft parts (fur, skin) a sheen.
//
// The frame lives in the box's own space, which no transform changes: the
// static merges (weapons.js mergeStatic), skinning (models.js buildSkin),
// ragdolls and gibs all keep it valid. The box's axes in view space come
// from screen-space derivatives (the gradient of the local position across
// the face, exact per triangle), so no axes need storing either.
//
// Materials: bevelMaterial() patches a Lambert / Phong material in place
// (chaining any patch it already has); GridLight's copies and plain
// material clones keep it. One extra program per material type; the
// uniforms are per material (radius, strength, kind) plus one global switch
// (BEVEL.enabled, off on the Fast preset: same program, strength 0).
import * as THREE from 'three';
import { PERF } from '../perf.js';

const BEVEL = { enabled: true };
const ON = { get value() { return BEVEL.enabled && !PERF.fast ? 1 : 0; } };

// radius: world-unit cap; frac: fraction of the box's smallest half-extent
const BEVEL_KINDS = {
  hard: { radius: 0.9, frac: 0.35, strength: 1, kind: 0 }, // guns, ammo
  soft: { radius: 1.2, frac: 0.3, strength: 1, kind: 1 },  // beasts: fur, skin, claws
};

const TAG = 2; // aBoxH.w of a tagged geometry (an unset attribute reads w = 1)

// a plain box, tagged with its own frame
export function boxGeo(x, y, z) {
  const g = new THREE.BoxGeometry(x, y, z);
  const n = g.attributes.position.count;
  g.setAttribute('aBoxP', g.attributes.position.clone());
  const h = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) { h[i * 4] = x / 2; h[i * 4 + 1] = y / 2; h[i * 4 + 2] = z / 2; h[i * 4 + 3] = TAG; }
  g.setAttribute('aBoxH', new THREE.BufferAttribute(h, 4));
  return g;
}

// any other geometry: a neutral frame (no bevel), so it can merge with boxes
export function tagPlain(geo) {
  if (geo.getAttribute('aBoxH')) return geo;
  const n = geo.attributes.position.count;
  geo.setAttribute('aBoxP', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  const h = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) h[i * 4 + 3] = TAG;
  geo.setAttribute('aBoxH', new THREE.BufferAttribute(h, 4));
  return geo;
}
// every mesh under root
export function tagAll(root) {
  root.traverse((o) => { if (o.isMesh && o.geometry?.attributes?.position) tagPlain(o.geometry); });
  return root;
}
export const BOX_ATTRS = ['aBoxP', 'aBoxH'];

const VERT_HEAD = `
attribute vec3 aBoxP;
attribute vec4 aBoxH;
varying vec3 vBoxP;
varying vec4 vBoxH;`;
const FRAG_HEAD = `
#define BW_BEVEL
uniform float uBevelRadius; uniform float uBevelFrac; uniform float uBevelStrength; uniform float uBevelKind; uniform float uBevelOn;
varying vec3 vBoxP;
varying vec4 vBoxH;`;
// after normal_fragment_maps: `normal` is the (flat) view-space normal
const FRAG = `
{
  float bvK = uBevelStrength * uBevelOn * step(1.5, vBoxH.w);
  float bvMin = min(vBoxH.x, min(vBoxH.y, vBoxH.z));
  if (bvK > 0.0 && bvMin > 0.0) {
    float bvR = min(uBevelRadius, bvMin * uBevelFrac);
    vec3 bvA = abs(vBoxP);
    // the face this fragment lies on: the axis nearest its face plane
    vec3 bvD = vBoxH.xyz - bvA;
    vec3 bvF = vec3(0.0);
    if (bvD.x <= bvD.y && bvD.x <= bvD.z) bvF.x = 1.0; else if (bvD.y <= bvD.z) bvF.y = 1.0; else bvF.z = 1.0;
    // how far into each edge band (0 .. 1 at the edge), for the other axes
    vec3 bvE = clamp((bvA - (vBoxH.xyz - bvR)) / bvR, 0.0, 1.0) * (1.0 - bvF);
    float bvEdge = max(bvE.x, max(bvE.y, bvE.z));
    // fade out while the band is only a few pixels wide (far away): no shimmer
    bvK *= smoothstep(1.2, 3.5, bvR / max(length(fwidth(vBoxP)), 1e-6));
    if (bvK > 0.0 && bvEdge > 0.0) {
      // the box's axes in view space: the gradient of the local position
      // across this face (the face's own axis drops out)
      vec3 bvP = -vViewPosition;
      vec3 bvDp1 = dFdx(bvP), bvDp2 = dFdy(bvP);
      vec3 bvDl1 = dFdx(vBoxP), bvDl2 = dFdy(vBoxP);
      vec3 bvN = normal;
      vec3 bvC2 = cross(bvDp2, bvN), bvC1 = cross(bvN, bvDp1);
      float bvS = sign(dot(bvDp1, bvC2));
      vec3 bvTx = (bvC2 * bvDl1.x + bvC1 * bvDl2.x) * bvS;
      vec3 bvTy = (bvC2 * bvDl1.y + bvC1 * bvDl2.y) * bvS;
      vec3 bvTz = (bvC2 * bvDl1.z + bvC1 * bvDl2.z) * bvS;
      vec3 bvSg = sign(vBoxP) * bvE;
      // a rounded box's normal: the face's own plus a turn towards each edge
      vec3 bvBent = bvN
        + bvTx * (bvSg.x * inversesqrt(max(dot(bvTx, bvTx), 1e-30)))
        + bvTy * (bvSg.y * inversesqrt(max(dot(bvTy, bvTy), 1e-30)))
        + bvTz * (bvSg.z * inversesqrt(max(dot(bvTz, bvTz), 1e-30)));
      normal = normalize(mix(bvN, normalize(bvBent), bvK));
      // surface character in the band: hard parts wear bright at the very
      // rim, with grime where the edge starts to turn and in the corners;
      // soft ones (fur, skin) catch a sheen across it
      float bvRim = smoothstep(0.6, 1.0, bvEdge);
      float bvCrease = smoothstep(0.0, 0.25, bvEdge) * (1.0 - smoothstep(0.25, 0.6, bvEdge));
      float bvCorner = bvE.x + bvE.y + bvE.z - bvEdge; // > 0 only where two bands cross
      float bvHard = 1.0 + 0.4 * bvRim - 0.14 * bvCrease - 0.12 * clamp(bvCorner, 0.0, 1.0) * (1.0 - bvRim);
      float bvSoft = 1.0 + 0.12 * bvEdge * bvEdge;
      diffuseColor.rgb *= mix(1.0, mix(bvHard, bvSoft, uBevelKind), bvK);
    }
  }
}`;

// a patched material's bevel settings (radius, frac, strength, kind), or null
export function bevelOf(m) {
  const U = patchedMats.get(m);
  return U ? [U.uBevelRadius.value, U.uBevelFrac.value, U.uBevelStrength.value, U.uBevelKind.value] : null;
}

// Patch a Lambert / Phong (or Standard) material: kind 'hard' or 'soft'
// (BEVEL_KINDS), or an object with radius / frac / strength / kind.
const patchedMats = new WeakMap(); // material -> its uniforms
export function bevelMaterial(m, kind = 'hard') {
  if (!m || patchedMats.has(m) || !(m.isMeshLambertMaterial || m.isMeshPhongMaterial || m.isMeshStandardMaterial)) return m;
  const k = typeof kind === 'string' ? BEVEL_KINDS[kind] : { ...BEVEL_KINDS.hard, ...kind };
  const U = {
    uBevelRadius: { value: k.radius }, uBevelFrac: { value: k.frac }, uBevelStrength: { value: k.strength },
    uBevelKind: { value: k.kind }, uBevelOn: ON,
  };
  const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey();
  m.onBeforeCompile = function (sh, r) {
    prev.call(this, sh, r);
    if (sh.fragmentShader.includes('BW_BEVEL')) return;
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>${VERT_HEAD}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBoxP = aBoxP; vBoxH = aBoxH;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>${FRAG_HEAD}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>${FRAG}`);
  };
  m.customProgramCacheKey = () => prevKey + '|bevel';
  patchedMats.set(m, U);
  // clones (GridLight's copies, a view gun's own materials) keep the patch
  // and share its uniforms
  const patched = { obc: m.onBeforeCompile, key: m.customProgramCacheKey };
  m.clone = function () {
    const c = new this.constructor().copy(this);
    c.onBeforeCompile = patched.obc;
    c.customProgramCacheKey = patched.key;
    c.clone = this.clone;
    patchedMats.set(c, U);
    return c;
  };
  return m;
}
