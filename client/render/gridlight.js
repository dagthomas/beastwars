// Lights players, items and dropped guns with a Quake 3 map's baked light
// grid (render/lightgrid.js), like Q3 lights its models: a beast in a dark
// corridor is dark, one under a red lamp turns red.
//
// Each lit thing gets a GridLight: its own copies of its lit materials
// (Lambert / Phong / Standard), all sharing one small set of uniforms, with
// the lighting chunk patched so the scene's hemisphere and sun lights are
// swapped for the grid's ambient plus its directed light along the grid's
// direction. Point lights (explosions, muzzle flashes, powerups) still add
// on top. The copies share the stock shader programs (one extra variant per
// material type, compiled once), so no model compiles its own shader.
// Without a grid (built-in maps) the uniforms leave the scene lights alone.
import * as THREE from 'three';
import { fullbrightOn } from './materials.js';

// ---- tuning (values in Q3 light units: 1 = the texture's own colour)
const AMBIENT_SCALE = 0.6;   // ioq3 r_ambientScale
const DIRECTED_SCALE = 1.0;  // ioq3 r_directedScale
const MIN_AMBIENT = 0.22;    // floor on the ambient's brightness (Q3 adds 0.125); fights stay readable
const MAX_LIGHT = 1.35;      // ambient + directed, brightest channel: overbright is scaled back to this
const EXPOSURE = 0.85;       // Q3 units -> this renderer's irradiance (x PI for the Lambert BRDF)
const SMOOTH = 0.05;         // seconds (time constant): ~95% of a change after 0.15 s
// r_fullbright (materials.js setFullbright): one flat bright light everywhere
// instead of the grid's, white, from above and a little to the side so
// models keep their shape
const FULL_AMBIENT = 0.62, FULL_DIRECTED = 0.5;
const FULL_DIR = new THREE.Vector3(0.35, 0.25, 0.9).normalize();

// The light at a point: {ambient: Color, directed: Color, dir: Vector3 (towards
// the light)} in Q3 units, straight from the grid (no tuning), or null when
// the map has no grid or the point is inside a wall.
const _s = { ambient: [0, 0, 0], directed: [0, 0, 0], dir: [0, 0, 1] };
function lightAt(grid, pos, out = { ambient: new THREE.Color(), directed: new THREE.Color(), dir: new THREE.Vector3() }) {
  if (!grid) return null;
  const p = Array.isArray(pos) ? pos : [pos.x, pos.y, pos.z];
  if (!grid.sample(p, _s)) return null;
  out.ambient.setRGB(_s.ambient[0], _s.ambient[1], _s.ambient[2], THREE.LinearSRGBColorSpace);
  out.directed.setRGB(_s.directed[0], _s.directed[1], _s.directed[2], THREE.LinearSRGBColorSpace);
  out.dir.set(_s.dir[0], _s.dir[1], _s.dir[2]);
  return out;
}

// lights_fragment_begin with the hemisphere and sun / directional lights
// scaled by uGridKeep (1 without a grid, 0 with), then the grid's own light
const BEGIN = THREE.ShaderChunk.lights_fragment_begin
  .replace('irradiance += getHemisphereLightIrradiance( hemisphereLights[ i ], geometryNormal );',
    'irradiance += getHemisphereLightIrradiance( hemisphereLights[ i ], geometryNormal ) * uGridKeep;')
  .replace('getDirectionalLightInfo( directionalLight, directLight );', '$&\n\t\tdirectLight.color *= uGridKeep;')
  .replace('getSunLightInfo( sunLight, directLight );', '$&\n\t\tdirectLight.color *= uGridKeep;') + `
#if defined( RE_Direct )
	directLight.direction = normalize( ( viewMatrix * vec4( uGridDir, 0.0 ) ).xyz );
	directLight.color = uGridDirCol;
	directLight.visible = true;
	RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
#endif
#if defined( RE_IndirectDiffuse )
	irradiance += uGridAmb;
#endif
`;

// The same lighting for meshes that carry their grid light per vertex
// (aGridAmb, aGridDirCol, aGridDir, as a GridLight's uniforms: values()):
// many things lit differently in one draw (render/itembatch.js). Call from
// a material's onBeforeCompile; keep: a { value } shared with the batch
// (uGridKeep: 1 without a grid).
export function gridLightPerVertex(sh, keep) {
  sh.uniforms.uGridKeep = keep;
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', `#include <common>
attribute vec3 aGridAmb; attribute vec3 aGridDirCol; attribute vec3 aGridDir;
varying vec3 vGridAmb; varying vec3 vGridDirCol; varying vec3 vGridDir;`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
vGridAmb = aGridAmb; vGridDirCol = aGridDirCol; vGridDir = aGridDir;`);
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', `#include <common>
#define GRIDLIGHT
varying vec3 vGridAmb; varying vec3 vGridDirCol; varying vec3 vGridDir; uniform float uGridKeep;
#define uGridAmb vGridAmb
#define uGridDirCol vGridDirCol
#define uGridDir vGridDir`)
    .replace('#include <lights_fragment_begin>', BEGIN);
}

const owner = new WeakMap(); // grid-lit copy -> its GridLight
const lit = (m) => m && (m.isMeshLambertMaterial || m.isMeshPhongMaterial || m.isMeshStandardMaterial);

const _a = new THREE.Color(), _d = new THREE.Color(), _v = new THREE.Vector3();
const _l = { ambient: new THREE.Color(), directed: new THREE.Color(), dir: new THREE.Vector3() };

export class GridLight {
  constructor() {
    this.uniforms = {
      uGridAmb: { value: new THREE.Color(0, 0, 0) },
      uGridDirCol: { value: new THREE.Color(0, 0, 0) },
      uGridDir: { value: new THREE.Vector3(0, 0, 1) },
      uGridKeep: { value: 1 },
      // a powerup's glow (models.js setPowerups): a rim of light in its
      // colour round the whole body and gun, bright enough to bloom
      uPowCol: { value: new THREE.Color(0, 0, 0) },
    };
    this.copies = new Map(); // original material -> its grid-lit copy
    this.snapped = false;
    this.amb = new THREE.Color(); this.dirCol = new THREE.Color(); this.dir = new THREE.Vector3(0, 0, 1);
  }

  // Give every lit mesh under root this light's copy of its material. Guns
  // keep references to some of their materials (heat glow): those follow.
  // cache: original -> copy (default: this light's own, kept for freeze();
  // a gun passes a fresh one so its copies go when the gun does)
  apply(root, cache = this.copies) {
    root.traverse((o) => {
      if (o.isMesh && !o.userData.isShell) {
        if (Array.isArray(o.material)) o.material = o.material.map((m) => this.copy(m, cache));
        else o.material = this.copy(o.material, cache);
      }
    });
    root.traverse((o) => {
      const u = o.userData;
      if (u.heatMats) u.heatMats = u.heatMats.map((m) => cache.get(m) || m);
    });
    return this;
  }

  copy(m, cache = this.copies) {
    if (!lit(m) || owner.get(m) === this) return m;
    let c = cache.get(m);
    if (c) return c;
    c = m.clone();
    const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey();
    const U = this.uniforms;
    c.onBeforeCompile = (sh, r) => {
      prev.call(m, sh, r);
      Object.assign(sh.uniforms, U);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\n#define GRIDLIGHT\nuniform vec3 uGridAmb; uniform vec3 uGridDirCol; uniform vec3 uGridDir; uniform float uGridKeep; uniform vec3 uPowCol;')
        .replace('#include <lights_fragment_begin>', BEGIN)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{ float pf = 1.0 - abs(dot(normalize(normal), normalize(vViewPosition))); totalEmissiveRadiance += uPowCol * (0.45 + 3.0 * pf * pf); }`);
    };
    c.customProgramCacheKey = () => prevKey + '|gridlight';
    owner.set(c, this);
    cache.set(m, c);
    return c;
  }

  // Follow the grid at pos (Q3 units, [x,y,z] or a Vector3), easing towards
  // it over ~0.15 s; dt 0 (or the first call) jumps straight there. Inside a
  // wall or off the grid it holds the last light. No grid: scene lighting.
  update(grid, pos, dt = 0) {
    const U = this.uniforms;
    if (!grid) {
      if (U.uGridKeep.value !== 1) { U.uGridKeep.value = 1; U.uGridAmb.value.setRGB(0, 0, 0); U.uGridDirCol.value.setRGB(0, 0, 0); }
      this.snapped = false;
      return;
    }
    const full = fullbrightOn();
    if (full || lightAt(grid, pos, _l)) {
      if (full) { _a.setRGB(FULL_AMBIENT, FULL_AMBIENT, FULL_AMBIENT); _d.setRGB(FULL_DIRECTED, FULL_DIRECTED, FULL_DIRECTED); _v.copy(FULL_DIR); }
      else { tune(_l, _a, _d); _v.copy(_l.dir); }
      const k = !this.snapped || dt <= 0 ? 1 : 1 - Math.exp(-dt / SMOOTH);
      this.amb.lerp(_a, k); this.dirCol.lerp(_d, k);
      this.dir.lerp(_v, k);
      if (this.dir.lengthSq() < 1e-6) this.dir.copy(_v);
      this.snapped = true;
    } else if (!this.snapped) {
      // nothing to go on yet: a plain grey
      this.amb.setRGB(MIN_AMBIENT, MIN_AMBIENT, MIN_AMBIENT); this.dirCol.setRGB(0.5, 0.5, 0.5); this.dir.set(0, 0, 1);
      this.snapped = true;
    }
    const e = Math.PI * EXPOSURE;
    U.uGridKeep.value = 0;
    U.uGridAmb.value.copy(this.amb).multiplyScalar(e);
    U.uGridDirCol.value.copy(this.dirCol).multiplyScalar(e);
    U.uGridDir.value.copy(this.dir).normalize();
  }

  // what it lights with now: [ambient, directed colour, direction, keep]
  values() {
    const U = this.uniforms;
    return [U.uGridAmb.value, U.uGridDirCol.value, U.uGridDir.value, U.uGridKeep.value];
  }

  // A still copy of this light as it is now, for body parts that outlive the
  // model's own lighting (ragdolls, flying limbs): returns a function that
  // maps a material to one lit by the copy.
  freeze() {
    const g = new GridLight();
    for (const k of ['uGridAmb', 'uGridDirCol', 'uGridDir']) g.uniforms[k].value.copy(this.uniforms[k].value);
    g.uniforms.uGridKeep.value = this.uniforms.uGridKeep.value;
    const orig = new Map([...this.copies].map(([o, c]) => [c, o]));
    const still = (m) => (orig.has(m) ? g.copy(orig.get(m)) : m);
    still.light = g; // (for materials of its own: g.copy)
    return still;
  }
}

// Q3 light -> what we draw: ioq3's ambient / directed scales, a floor on the
// ambient (as a neutral lift, so a coloured corner keeps its hue) and
// overbright scaled back while keeping the hue
function tune(l, amb, dir) {
  amb.copy(l.ambient).multiplyScalar(AMBIENT_SCALE);
  dir.copy(l.directed).multiplyScalar(DIRECTED_SCALE);
  const y = amb.r * 0.2126 + amb.g * 0.7152 + amb.b * 0.0722;
  if (y < MIN_AMBIENT) { const add = MIN_AMBIENT - y; amb.r += add; amb.g += add; amb.b += add; }
  const m = Math.max(amb.r + dir.r, amb.g + dir.g, amb.b + dir.b);
  if (m > MAX_LIGHT) { const s = MAX_LIGHT / m; amb.multiplyScalar(s); dir.multiplyScalar(s); }
}
