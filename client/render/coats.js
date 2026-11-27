// What covers a beast, as shader patches on its (grid-lit) materials:
//
//  - Clumped shell fur: the furry meshes drawn again as a few shells pushed
//    out along the normals. Each shell is cut down to tufts by a 3D
//    cellular (Voronoi) pattern in the part's own space: every cell is one
//    lock of fur that tapers to its tip, leans along a shared groom
//    direction and has its own length, so the coat reads as big groomed
//    patches rather than velvet. Feathered beasts use the same shells with
//    broad, flat-ended, strongly leaning clumps (layered plumage).
//  - Scales (fish): an overlapping arc pattern in the part's cylindrical
//    coordinates, glossy and wet, with a thin-film sheen and a pale belly.
//
// Shading borrowed from raymarched fur: darker towards the roots (depth,
// t*0.5+0.5), wrap lighting (n.l*0.5+0.5), a Kajiya-Kay sheen along the
// strand scaled by depth, and a rim at the silhouette. The same extras
// light the tuft / feather / fin cards (render/cards.js).
//
// Every patch keeps the stock chunks the grid light (gridlight.js) patches,
// so these materials still go through GridLight like the rest of the beast;
// each has a fixed program key, so all beasts share one program per kind.

import * as THREE from 'three';

// ---- lighting extras (fragment, after lights_fragment_end)
// bxLight adds, for one light (view-space direction L towards it, colour C):
// wrap lighting minus the Lambert term the stock code already added, light
// through the back (thin fins) and a Kajiya-Kay sheen along the tangent T.
export const LIGHT_COMMON = `
vec3 bxDiff = vec3(0.0); vec3 bxSpec = vec3(0.0); vec3 bxLit = vec3(0.0);
void bxLight(vec3 N, vec3 V, vec3 T, vec3 L, vec3 C, float wrapK, float sheenK, float sheenPow, float transK) {
  float ndl = dot(N, L);
  float w = ndl * 0.5 + 0.5;
  bxLit += C * w;
  bxDiff += C * ((w * w - max(ndl, 0.0)) * wrapK + max(-ndl, 0.0) * transK);
  if (sheenK > 0.0) {
    vec3 H = normalize(L + V);
    float th = dot(T, H);
    bxSpec += C * pow(max(0.0, 1.0 - th * th), sheenPow * 0.5) * sheenK * smoothstep(-0.2, 0.4, ndl);
  }
}
`;

// GLSL run after lights_fragment_end: every directional light (scaled out
// under a map's light grid) and the grid's own directed light
export function lightExtras({ N = 'geometryNormal', T = 'geometryNormal', wrap = '0.8', sheen = '0.0', sheenPow = '40.0', trans = '0.0', rim = '0.4', sheenCol = 'vec3(1.0)' } = {}) {
  return `
  bxDiff = vec3(0.0); bxSpec = vec3(0.0); bxLit = vec3(0.0);
  {
    vec3 bxN = ${N}; vec3 bxV = geometryViewDir; vec3 bxT = ${T};
    #ifdef GRIDLIGHT
    float bxKeep = uGridKeep;
    bxLight(bxN, bxV, bxT, normalize((viewMatrix * vec4(uGridDir, 0.0)).xyz), uGridDirCol, ${wrap}, ${sheen}, ${sheenPow}, ${trans});
    #else
    float bxKeep = 1.0;
    #endif
    #if NUM_DIR_LIGHTS > 0
    for (int i = 0; i < NUM_DIR_LIGHTS; i++) bxLight(bxN, bxV, bxT, directionalLights[i].direction, directionalLights[i].color * bxKeep, ${wrap}, ${sheen}, ${sheenPow}, ${trans});
    #endif
    float bxRim = pow(1.0 - abs(dot(bxN, bxV)), 3.0) * (${rim});
    reflectedLight.directDiffuse += (bxDiff + bxRim * (irradiance + bxLit * 0.7)) * diffuseColor.rgb * RECIPROCAL_PI + bxSpec * (${sheenCol});
  }
`;
}

const HASH = `
float furHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
vec3 furHash3(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
`;

// ---------------------------------------------------------------- fur
// Coat parameters per species: len (strand length at the tips), clump (the
// size of a lock), taper (1 a pointed lock, low: broad flat ends, feathers),
// tip (how wide the ends stay), lean (how far locks lean along the groom),
// fine (strands per lock, breaking up the edges), droop (gravity).
export function furUniforms(coat, limbCol) {
  return {
    uFurLen: { value: coat.len ?? 1.6 },
    uFurPush: { value: new THREE.Vector3(0, 0, -0.3) },
    uFurDensity: { value: 1 / (coat.clump ?? 1.8) },
    uFurTaper: { value: coat.taper ?? 1.1 },
    uFurStretch: { value: coat.stretch ?? 2.8 },
    uFurTip: { value: coat.tip ?? 0.06 },
    uFurLean: { value: coat.lean ?? 0.7 },
    uFurFine: { value: coat.fine ?? 5 },
    uFurSheen: { value: coat.sheen ?? 0.3 },
    uLimbCol: { value: new THREE.Color().copy(limbCol) },
  };
}

export function patchFur(mat, U) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
attribute float aShell; attribute float aTint; attribute float aFurK;
uniform float uFurLen; uniform vec3 uFurPush; uniform float uFurDensity;
varying float vShell; varying float vTint; varying vec3 vFurP; varying vec3 vFurT;`)
      .replace('#include <skinning_vertex>', `#include <skinning_vertex>
vShell = aShell; vTint = aTint; vFurP = position * uFurDensity;
vec3 furDir = normalize(objectNormal) * uFurLen + uFurPush * 2.0 * aShell;
transformed += (normalize(objectNormal) * aShell * uFurLen + uFurPush * aShell * aShell) * aFurK;
vFurT = normalize((modelViewMatrix * vec4(furDir, 0.0)).xyz);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform vec3 uLimbCol; uniform float uFurStretch; uniform float uFurTaper; uniform float uFurTip; uniform float uFurLean; uniform float uFurFine; uniform float uFurSheen;
varying float vShell; varying float vTint; varying vec3 vFurP; varying vec3 vFurT;
${HASH}
${LIGHT_COMMON}`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
// Locks: the jittered cells around the point (2x2x2 around the nearest
// corner), stretched along the groom (back and down the part) into long
// teardrops; the sample point slides against the groom with height, so
// each lock leans along it. A point is fur if it lies inside either of its
// two nearest locks (each round in section, overlapping its neighbours:
// no hard cell borders).
float h = vShell;
const vec3 G = vec3(-0.330, -0.944, 0.0);
vec3 fp = vFurP - G * (h * uFurLean);
// a slow warp first, so the locks lie in irregular lumps, not on a grid
fp += 0.22 * sin(vFurP.zxy * 0.7 + vFurP.yzx * 0.45);
fp -= G * (dot(fp, G) * (1.0 - 1.0 / uFurStretch));
vec3 cb = floor(fp - 0.5);
float d1 = 9.0, d2 = 9.0; vec3 c1 = cb, c2 = cb;
for (int k = 0; k < 8; k++) {
  vec3 c = cb + vec3(float(k & 1), float((k >> 1) & 1), float((k >> 2) & 1));
  float d = length(fp - (c + 0.5 + (furHash3(c) - 0.5) * 0.7));
  if (d < d1) { d2 = d1; c2 = c1; d1 = d; c1 = c; } else if (d < d2) { d2 = d; c2 = c; }
}
// strands: long thin streaks along the groom, finely hashed across it;
// they fade out where a pixel covers several (no shimmer at a distance)
vec3 sp = vFurP * (uFurFine * 1.6);
sp -= G * (dot(sp, G) * 0.92);
float sh = furHash(floor(sp));
float sk = 1.0 - smoothstep(0.6, 1.6, length(fwidth(sp)));
// each lock's length, how far up it this shell is and its radius here: a
// bundle of strands with a jagged, tapering tip
float l1 = 0.55 + 0.45 * furHash(c1 + 0.37), l2 = 0.55 + 0.45 * furHash(c2 + 0.37);
float k1 = h / l1, k2 = h / l2;
float jag = (sh - 0.5) * 0.6 * sk;
float e1 = d1 / 0.62, e2 = d2 / 0.62;
bool in1 = k1 < 1.0 && e1 < 1.3 * pow(max(0.0, 1.0 - k1), uFurTaper) + uFurTip + jag * k1;
bool in2 = k2 < 1.0 && e2 < 1.3 * pow(max(0.0, 1.0 - k2), uFurTaper) + uFurTip + jag * k2;
// (the innermost shell is a solid undercoat: no skin between the locks)
bool under = h < 0.25;
if (!under && !in1 && !in2) discard;
// towards the tips the lock frays into separate strands
float kk = in1 ? k1 : k2, e = in1 ? e1 : e2;
if (!under && kk > 0.45 && sh < (kk - 0.45) * 0.9 * sk) discard;
// and a few strands are missing all the way up, so they read one by one
if (!under && sh < 0.08 * sk * (0.4 + 0.6 * h)) discard;
// shading: depth (root to tip) is the main cue; a lock rounds off a little
// towards its edge and differs from its neighbours by a few percent; the
// strands streak along it. The undercoat is one continuous darker base.
float lockTone = under ? 1.0 : (1.0 - 0.1 * e * e) * (0.97 + 0.06 * furHash((in1 ? c1 : c2) + 5.3));
// (deeper in, less light gets through the coat: the roots in its shade)
float furAO = 1.12 * (0.42 + 0.58 * h) * lockTone * (1.0 + 0.16 * (sh - 0.5) * (0.4 + 0.6 * sk));`)
      .replace('#include <color_fragment>', `#include <color_fragment>
if (vTint < 0.5) diffuseColor.rgb = uLimbCol;
diffuseColor.rgb *= furAO;`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
${lightExtras({ T: 'normalize(vFurT)', wrap: '0.85', sheen: 'uFurSheen * h', sheenPow: '36.0', trans: '0.35 * h', rim: '0.3 * h', sheenCol: 'mix(vec3(1.0), diffuseColor.rgb, 0.4)' })}`);
  };
  mat.customProgramCacheKey = () => 'beast-fur2';
  return mat;
}

// ---------------------------------------------------------------- scales
// Fish skin: rows of overlapping scales in the part's cylindrical
// coordinates (around its Y axis: the limbs and trunk are lathes), each
// row half a scale over; the scale above covers the top of the one below,
// so each shows its free lower arc with a dark rim. Glossy per scale,
// a thin-film sheen with the view angle, and pale towards the belly
// (normals facing down).
export function scaleMaterial(src, belly, size = 1.15) {
  const m = new THREE.MeshPhongMaterial({
    color: src.color, map: src.map || null, shininess: 70, specular: 0x9cb4c8, flatShading: false,
  });
  const U = { uScSize: { value: size }, uScBelly: { value: new THREE.Color(belly) } };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vScP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvScP = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uScSize; uniform vec3 uScBelly;
varying vec3 vScP;
${HASH}
${LIGHT_COMMON}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
vec2 sq = vec2(atan(vScP.z, vScP.x) * max(1.2, length(vScP.xz)), vScP.y) / uScSize;
// rows 0.5 apart, every other one half a scale over; the highest scale
// containing the point is on top
float bestY = -1e9, scD = 1.0; vec2 scC = vec2(0.0);
vec2 base = vec2(floor(sq.x), floor(sq.y * 2.0));
for (int j = 0; j <= 2; j++) for (int i = -1; i <= 1; i++) {
  float row = base.y + float(j);
  vec2 c = vec2(base.x + float(i) + 0.5 + 0.5 * mod(row, 2.0), row * 0.5);
  vec2 d = sq - c;
  float r = length(d * vec2(1.0, 1.25)) / 0.72;
  if (r < 1.0 && c.y > bestY) { bestY = c.y; scD = r; scC = c; }
}
float scEdge = smoothstep(0.72, 1.0, scD);
float scN = furHash(vec3(scC, 1.7));
diffuseColor.rgb *= mix(1.06 + 0.1 * (scN - 0.5), 0.58, scEdge) * (0.95 + 0.1 * (sq.y - scC.y + 0.5));
vec3 scWN = (vec4(normalize(vNormal), 0.0) * viewMatrix).xyz;
diffuseColor.rgb = mix(diffuseColor.rgb, uScBelly * (1.0 - 0.3 * scEdge), smoothstep(0.05, -0.65, scWN.z) * 0.8);`)
      .replace('#include <specularmap_fragment>', `#include <specularmap_fragment>
specularStrength = mix(1.0, 0.25, scEdge);`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
${lightExtras({ wrap: '0.5', rim: '0.35' })}
{
  // thin film: the hue slides with the view angle and per scale
  float ndv = abs(dot(normal, geometryViewDir));
  vec3 film = 0.5 + 0.5 * cos(6.2832 * (ndv * 1.3 + scN * 0.35 + vec3(0.0, 0.33, 0.67)));
  reflectedLight.indirectSpecular += film * (0.1 + 0.45 * pow(1.0 - ndv, 2.0)) * (irradiance + bxLit * 0.5) * (1.0 - scEdge * 0.7) * 0.5;
}`);
  };
  m.customProgramCacheKey = () => 'beast-scales';
  return m;
}
