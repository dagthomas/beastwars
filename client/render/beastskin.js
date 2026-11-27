// Skin maps for the sculpted beast parts (tools/beastparts):
// - the normal atlas: every piece's normal map (baked from its
//   full-resolution sculpt, or painted), through the pieces' own unwrap (uv1);
// - the tint atlas: a grey map over the same layout, multiplied into the
//   colour the player picked (ambient occlusion to start with, or painted);
// - the coat's detail: a small tiling normal map (fur, scales, plates,
//   feathers, skin) laid over both through the metric aDetailUv, so the
//   coat stays sharp up close whatever the atlas' resolution.
// The sources are tools/beastparts/art/*.png (one pair per piece).
import * as THREE from 'three';

const atlases = {};
const details = new Map();

const arrived = new WeakMap(); // texture -> its image's load (or failure)
function load(url, channel, repeat = false) {
  let done;
  const p = new Promise((r) => { done = r; });
  const t = new THREE.TextureLoader().load(url, () => done(), undefined, () => done());
  arrived.set(t, p);
  t.channel = channel;
  t.anisotropy = 4;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

// every map, fetched and decoded up front (render/beastmesh.js waits for it
// with the models): loaded lazily, an image that arrived mid-match was
// uploaded to the GPU then, a hitch. menu: only what the menu's beast wears
// (its gear's atlas: drawn before it's in, the gear shows black)
export async function preloadSkins(menu = false) {
  if (typeof document === 'undefined') return;
  const all = [];
  for (const kind of menu ? ['beast'] : ['beast', 'gun']) { const a = skinAtlas(kind); all.push(a.normal, a.tint); }
  if (!menu) for (const k of ['fur', 'scales', 'feathers', 'plates', 'skin']) all.push(detailMap(k));
  if (!menu) all.push(scratches());
  await Promise.all(all.map((t) => Promise.race([arrived.get(t), new Promise((r) => setTimeout(r, 15000))])));
  await Promise.all(all.map((t) => t.image?.decode?.().catch(() => {})));
}

// kind: 'beast' (the body parts) or 'gun'
function skinAtlas(kind = 'beast') {
  if (typeof document === 'undefined') return null;
  return (atlases[kind] ??= { normal: load(`/models/${kind}_normal.webp`, 1), tint: load(`/models/${kind}_tint.webp`, 1) });
}

export function detailMap(kind) {
  if (typeof document === 'undefined') return null;
  let t = details.get(kind);
  if (!t) details.set(kind, (t = load(`/models/detail_${kind}.png`, 0, true)));
  return t;
}

// The guns' studio: a soft equirect environment (a bright softbox overhead,
// a warm and a cool strip at the sides over a dark floor) that three turns
// into reflections; it gives metal its sheen in any arena
let env = null;
export function gunEnv() {
  if (env || typeof document === 'undefined') return env;
  const c = document.createElement('canvas');
  c.width = 512; c.height = 256;
  const g = c.getContext('2d');
  const sky = g.createLinearGradient(0, 0, 0, 256);
  sky.addColorStop(0, '#9a9ea6'); sky.addColorStop(0.48, '#5a5d63'); sky.addColorStop(0.52, '#2e2c2a'); sky.addColorStop(1, '#141312');
  g.fillStyle = sky; g.fillRect(0, 0, 512, 256);
  const box = (x, y, w, h, col) => {
    const r = g.createRadialGradient(x, y, 0, x, y, Math.max(w, h));
    r.addColorStop(0, col); r.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = r; g.fillRect(x - w * 1.5, y - h * 1.5, w * 3, h * 3);
  };
  box(256, 24, 120, 26, 'rgba(255,250,240,1)');
  box(96, 100, 40, 70, 'rgba(255,190,120,0.8)');
  box(416, 100, 40, 70, 'rgba(140,180,255,0.7)');
  env = new THREE.CanvasTexture(c);
  env.mapping = THREE.EquirectangularReflectionMapping;
  env.colorSpace = THREE.SRGBColorSpace;
  return env;
}
let scratchTex = null;
function scratches() { return (scratchTex ??= load('/models/detail_scratches.png', 0, true)); }

const VERT = `
attribute vec2 aDetailUv;
varying vec2 vDetailUv;`;
const FRAG = `
uniform sampler2D tTint;
uniform sampler2D tDetail;
uniform float uDetailK;
varying vec2 vDetailUv;`;

// Wear on the guns: the shading atlas carries R occlusion, G worn edges,
// B open surface (0: a cavity). Paint wears through to bright metal on the
// edges, grime sits in the cavities, scratches (a tile laid along the
// part's main faces) vary the roughness.
const WEAR_HEAD = `
uniform sampler2D tScratch;
varying vec3 vObjPos; varying vec3 vObjNrm;`;
const WEAR_COLOR = `
vec3 bwT = texture2D( tTint, vNormalMapUv ).rgb;
float bwEdge = smoothstep( 0.3, 0.9, bwT.g );
vec3 bwN = abs( vObjNrm );
vec2 bwUv = bwN.x > bwN.y && bwN.x > bwN.z ? vObjPos.yz : bwN.y > bwN.z ? vObjPos.xz : vObjPos.xy;
float bwScr = texture2D( tScratch, bwUv * 0.09 ).r;
diffuseColor.rgb *= bwT.r * mix( 0.5, 1.0, bwT.b );
diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.62, 0.63, 0.66 ), bwEdge * ( 1.0 - metalness * 0.55 ) * 0.85 );
diffuseColor.rgb *= 0.92 + 0.16 * bwScr;`;
const WEAR_ROUGH = `
roughnessFactor = clamp( roughnessFactor + ( bwScr - 0.5 ) * 0.45 - bwEdge * 0.22 + ( 1.0 - bwT.b ) * 0.3, 0.05, 1.0 );`;
const WEAR_METAL = `
metalnessFactor = mix( metalnessFactor, 1.0, bwEdge * 0.75 );`;

// Patches mat in place (chaining any patch it already has: bevels, fur):
// the atlas normal map and tint; the coat's detail normals when detail is
// given (k: their strength). A copy without a normal map (the fur shells)
// compiles without any of it.
export function patchSkin(mat, detail = null, k = 0.7, kind = 'beast') {
  if (SKINNED.has(mat)) return mat;
  const A = skinAtlas(kind);
  if (!A) return mat;
  mat.normalMap = A.normal;
  mat.normalScale.set(1, 1);
  const prev = mat.onBeforeCompile, prevKeyFn = mat.customProgramCacheKey, baseClone = mat.clone;
  mat.onBeforeCompile = function (sh, r) {
    if (prev) prev.call(this, sh, r);
    if (!sh.normalMap) return; // (the compile's own flags: a copy without the map)
    const wear = kind === 'gun' && this.isMeshStandardMaterial; // (wear needs metal and roughness)
    sh.uniforms.tTint = { value: A.tint };
    if (wear) sh.uniforms.tScratch = { value: scratches() };
    sh.uniforms.tDetail = { value: detail || A.normal };
    sh.uniforms.uDetailK = { value: detail ? k : 0 };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>${VERT}${wear ? '\nvarying vec3 vObjPos; varying vec3 vObjNrm;' : ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvDetailUv = aDetailUv;${wear ? '\nvObjPos = position; vObjNrm = normal;' : ''}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>${FRAG}${wear ? WEAR_HEAD : ''}`)
      .replace('#include <map_fragment>', wear ? `#include <map_fragment>${WEAR_COLOR}` : '#include <map_fragment>\ndiffuseColor.rgb *= texture2D( tTint, vNormalMapUv ).r;')
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>${wear ? WEAR_ROUGH : ''}`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>${wear ? WEAR_METAL : ''}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
if ( uDetailK > 0.0 ) {
  mat3 dTbn = getTangentFrame( - vViewPosition, normal, vDetailUv );
  vec3 dN = texture2D( tDetail, vDetailUv ).xyz * 2.0 - 1.0;
  dN.xy *= uDetailK;
  normal = normalize( dTbn * dN );
}`);
  };
  mat.customProgramCacheKey = function () {
    return `${prevKeyFn ? prevKeyFn.call(this) : ''}|bw-skin${this.normalMap ? 1 : 0}${kind}`;
  };
  // clones (the light grid's copies, a held gun's merged material) keep it:
  // the copy goes back to how it was before, then is patched the same way
  mat.clone = function () {
    const c = baseClone.call(this);
    c.onBeforeCompile = prev;
    c.customProgramCacheKey = prevKeyFn;
    c.clone = baseClone;
    return patchSkin(c, detail, k, kind);
  };
  SKINNED.set(mat, { detail, k, kind });
  return mat;
}

// what patchSkin gave each material (a copy made another way repatches)
const SKINNED = new WeakMap();
export function skinOf(mat) {
  return SKINNED.get(mat) || null;
}
