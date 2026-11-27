// Particles that never touch the world move on the GPU: a spawn writes its
// slot once (where and when it starts, its velocity, drag, gravity, spin,
// sizes, colour, and when it comes to rest) and the vertex shader works out
// where it is now from uTime, the closed form of what a CPU pool would step
// frame by frame (velocity decaying by drag, gravity pulling). Nothing is
// touched per frame but the clock; dead slots draw as nothing.
//
// What would need the world (a droplet landing, a lava blob hitting a wall)
// is found once at spawn: the caller passes rest, the age at which it stops
// moving (it holds still there, a drop flattened to a bead), and spawns
// whatever happens then with a delay (the splash, the pop's droplets).
//
// Nothing pops out: every particle shrinks away over the end of its life
// (the last 0.25 s, or 30% of a short one), and the see-through kinds fade.
//
// Kinds (KINDS): how the size grows, the colour, the alpha, and whether it
// streaks along its velocity.
//   glow / paper / bits  plain: size from start to end
//   smoke   rocket exhaust: leaves the nozzle white-hot, swells fast, then
//           hangs, spreading and fading out (the trail reads as a volume)
//   mist    dust, smoke and spray puffs: swell, thin out, gone before they die
//   drops   blood droplets: streaks while flying, a bead on the floor
//   bloodmist  the faint mist of a hit
//   lava    molten blobs: stretched along their flight, cooling as they go
//   bubble  slime bubbles: swell on the surface, then shrink as they pop
import * as THREE from 'three';

const KINDS = {
  glow: {}, paper: {}, bits: {},
  smoke: {
    size: 'aSize.x * (1.0 - 0.83 / (1.0 + k * 16.0)) * (1.0 + 0.8 * k)',
    alpha: '0.85 * pow(1.0 - vK, 1.3)', // near-solid off the nozzle, fading to nothing
    emissive: 'vec3(1.9, 0.9, 0.2) * 1.6 * pow(1.0 - vK, 8.0)', // white-hot off the nozzle
  },
  mist: {
    size: 'mix(aSize.x, aSize.y, 1.0 - (1.0 - k) * (1.0 - k))', // swells fast, then slowly
    alpha: '0.9 * (1.0 - smoothstep(0.25, 1.0, vK))',
  },
  drops: { stretch: 'min(2.2, sp / 220.0)', bead: true, alpha: 'vK < 0.6 ? 1.0 : 1.0 - (vK - 0.6) / 0.4' },
  bloodmist: { alpha: '0.42 * pow(1.0 - vK, 1.8)' },
  lava: { stretch: 'min(1.2, sp / 500.0)', keepVolume: true, color: 'aColor * (2.2 - 1.4 * k)' },
  bubble: { size: 'aSize.x * sin(min(1.0, k * 1.1) * 1.5707963)' },
};

const _c = new THREE.Color();

// The Particles setting (Pro): the share of decorative particles that get
// spawned (full 1, reduced 0.3, off 0). Blood and gibs have their own
// setting and are exempt (`essential`).
export const PARTICLES = { k: 1 };
export const particleLevel = (v) => (v === 'off' ? 0 : v === 'reduced' ? 0.3 : 1);
const ESSENTIAL = new Set(['drops', 'bloodmist']);

export class GpuParticles {
  constructor(scene, max, material, geometry, kind) {
    const K = KINDS[kind];
    if (!K) throw new Error('GpuParticles: no kind ' + kind);
    this.max = max;
    this.kind = kind;
    this.time = 0;
    this.until = 0; // when the last one dies
    this.cursor = 0;
    this.used = 0;
    this.lo = Infinity; this.hi = -1; // slots written since the last upload
    const geo = new THREE.InstancedBufferGeometry().copy(geometry);
    geo.instanceCount = 0;
    const attr = (name, n) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(max * n), n).setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(name, a);
      return a;
    };
    this.a = { start: attr('aStart', 4), vel: attr('aVel', 4), size: attr('aSize', 3), rot: attr('aRot', 3), spin: attr('aSpin', 3), color: attr('aColor', 3), misc: attr('aMisc', 2) };
    this.uTime = { value: 0 };
    const stretch = K.stretch ? `
  float sp = length(vel);
  if (sp > 1.0 && rest < 0.5) {
    float st = 1.0 + ${K.stretch};
    pR = pAlign(vel / sp);
    pSc = ${K.keepVolume ? 'vec3(s / sqrt(st), s / sqrt(st), s * st)' : 'vec3(s, s, s * st)'};
  }` : '';
    const bead = K.bead ? `
  if (rest > 0.5) { pR = mat3(1.0); pSc = vec3(s * 1.4, s * 1.4, s * 0.25); off.z += 0.3; }` : '';
    material.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = this.uTime;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>
uniform float uTime;
attribute vec4 aStart; // xyz, spawn time
attribute vec4 aVel;   // xyz, drag
attribute vec3 aSize;  // start size, end size, life
attribute vec3 aRot;   // start turn (XYZ Euler)
attribute vec3 aSpin;  // turn per second
attribute vec3 aColor;
attribute vec2 aMisc;  // gravity, the age it comes to rest at
varying vec3 vPColor;
varying float vK;
mat3 pTurn(vec3 r) {
  float a = cos(r.x), b = sin(r.x), c = cos(r.y), d = sin(r.y), e = cos(r.z), f = sin(r.z);
  return mat3(c * e, a * f + b * e * d, b * f - a * e * d, -c * f, a * e - b * f * d, b * e + a * f * d, d, -b * c, a * c);
}
mat3 pAlign(vec3 d) { // turns +z onto d
  vec3 x = normalize(cross(abs(d.z) < 0.999 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0), d));
  return mat3(x, cross(d, x), d);
}
mat3 pR; vec3 pSc; vec3 pPos; bool pDone = false;
void pCompute() {
  if (pDone) return;
  pDone = true;
  float age = uTime - aStart.w, life = aSize.z;
  float k = clamp(age / life, 0.0, 1.0);
  float alive = step(0.0, age) * step(age, life);
  float ma = clamp(age, 0.0, aMisc.y); // moving until it comes to rest
  float rest = step(aMisc.y, age);
  float drag = aVel.w, grav = aMisc.x;
  vec3 off, vel;
  if (drag > 1e-4) {
    float e = exp(-drag * ma);
    vec3 vt = vec3(0.0, 0.0, grav / drag);
    off = (aVel.xyz + vt) * (1.0 - e) / drag - vt * ma;
    vel = (aVel.xyz + vt) * e - vt;
  } else {
    off = aVel.xyz * ma - vec3(0.0, 0.0, 0.5 * grav * ma * ma);
    vel = aVel.xyz - vec3(0.0, 0.0, grav * ma);
  }
  // shrinking away at the end, never popping out
  float s = (${K.size || 'mix(aSize.x, aSize.y, k)'}) * alive * clamp((life - age) / min(0.25, 0.3 * life), 0.0, 1.0);
  pR = pTurn(aRot + aSpin * ma);
  pSc = vec3(s);${stretch}${bead}
  pPos = aStart.xyz + off;
  vPColor = ${K.color || 'aColor'};
  vK = k;
}`)
        .replace('#include <beginnormal_vertex>', 'pCompute();\nvec3 objectNormal = pR * normal;')
        .replace('#include <begin_vertex>', 'pCompute();\nvec3 transformed = pR * (position * pSc) + pPos;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
varying vec3 vPColor;
varying float vK;`)
        .replace('#include <color_fragment>', `#include <color_fragment>
diffuseColor.rgb *= vPColor;${K.alpha ? `\ndiffuseColor.a *= ${K.alpha};` : ''}`);
      if (K.emissive) sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
totalEmissiveRadiance += ${K.emissive};`);
    };
    material.customProgramCacheKey = () => 'gpu-particles-' + kind;
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  // o: { pos, vel, life, size, endSize, color, drag, grav, spin (x 8 rad/s),
  // delay (s before it appears), rest (age it stops moving at) }
  spawn(o) {
    if (PARTICLES.k < 1 && !ESSENTIAL.has(this.kind) && Math.random() >= PARTICLES.k) return;
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.max;
    this.used = Math.max(this.used, i + 1);
    const A = this.a, t = this.time + (o.delay || 0), life = o.life ?? 1;
    A.start.setXYZW(i, o.pos[0], o.pos[1], o.pos[2], t);
    A.vel.setXYZW(i, o.vel ? o.vel[0] : 0, o.vel ? o.vel[1] : 0, o.vel ? o.vel[2] : 0, o.drag ?? 0);
    A.size.setXYZ(i, o.size ?? 4, o.endSize ?? 0, life);
    A.rot.setXYZ(i, Math.random() * 6, Math.random() * 6, Math.random() * 6);
    const sp = 8 * (o.spin ?? 1);
    A.spin.setXYZ(i, (Math.random() - 0.5) * sp, (Math.random() - 0.5) * sp, (Math.random() - 0.5) * sp);
    _c.set(o.color ?? 0xffffff);
    A.color.setXYZ(i, _c.r, _c.g, _c.b);
    A.misc.setXY(i, o.grav ?? 0, o.rest ?? 1e9);
    this.until = Math.max(this.until, t + life);
    this.lo = Math.min(this.lo, i);
    this.hi = Math.max(this.hi, i);
  }

  update(dt) {
    this.time += dt;
    this.uTime.value = this.time;
    this.mesh.visible = this.time < this.until;
    this.mesh.geometry.instanceCount = this.used;
    if (this.hi < 0) return;
    // upload only the slots written this frame
    for (const a of Object.values(this.a)) {
      a.clearUpdateRanges();
      a.addUpdateRange(this.lo * a.itemSize, (this.hi - this.lo + 1) * a.itemSize);
      a.needsUpdate = true;
    }
    this.lo = Infinity; this.hi = -1;
  }

  // all gone at once
  clear() {
    this.until = 0;
    this.used = 0;
    this.cursor = 0;
    this.mesh.visible = false;
    this.mesh.geometry.instanceCount = 0;
  }
}

// Where a thrown particle is at age t (the shader's closed form), into out.
export function ballistic(o, t, out) {
  const v = o.vel, drag = o.drag || 0, g = o.grav || 0;
  if (drag > 1e-4) {
    const e = Math.exp(-drag * t), vt = g / drag;
    out[0] = o.pos[0] + v[0] * (1 - e) / drag;
    out[1] = o.pos[1] + v[1] * (1 - e) / drag;
    out[2] = o.pos[2] + (v[2] + vt) * (1 - e) / drag - vt * t;
  } else {
    out[0] = o.pos[0] + v[0] * t;
    out[1] = o.pos[1] + v[1] * t;
    out[2] = o.pos[2] + v[2] * t - 0.5 * g * t * t;
  }
  return out;
}

// The age at which a thrown particle first drops below z (or null), found
// by stepping then halving: one-off work at spawn, not every frame.
export function timeToFloor(o, z, maxT) {
  const p = [0, 0, 0];
  if (ballistic(o, maxT, p)[2] >= z) return null;
  let lo = 0, hi = maxT;
  for (let i = 0; i < 18; i++) {
    const m = (lo + hi) / 2;
    if (ballistic(o, m, p)[2] < z) hi = m; else lo = m;
  }
  return hi;
}
