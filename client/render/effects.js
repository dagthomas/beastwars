// Visual effects: low-poly particle chunks, explosions, rockets, lightning
// beams and tracers. Everything is pooled so nothing allocates GPU state
// mid-game (point lights are a fixed pool to avoid shader recompiles).

import * as THREE from 'three';
import { flatMat } from './models.js';
import { bakeColors, sharedGeometry, meshyModel } from './weapons.js';
import { loadBeastMeshes } from './beastmesh.js';
import { GpuParticles, ballistic, PARTICLES } from './gpuparticles.js';
import { Ragdolls } from './ragdoll.js';
import { PERF, budget } from '../perf.js';
import { settings } from '../settings.js';
import { Bleeding } from './blood.js';
import { bloodLevel, bloodScale } from './bloodmath.js';

const MAX_PARTICLES = 1400;
const MAX_GLOW = 1400;
const LIGHTS = 6;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _c = new THREE.Color();

// Live particles are packed into the first instances and only those are
// drawn (mesh.count), so an idle pool costs nothing on the GPU and the
// update loop only visits particles that exist.
class ParticlePool {
  constructor(scene, max, material, geometry) {
    this.max = max;
    this.mesh = new THREE.InstancedMesh(geometry, material, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.setColorAt(0, new THREE.Color(1, 1, 1));
    this.mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.parts = [];
    for (let i = 0; i < max; i++) {
      this.parts.push({ alive: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(), rot: new THREE.Vector3(), spin: new THREE.Vector3(), color: new THREE.Color(), life: 0, max: 1, s0: 1, s1: 0, grav: 0, drag: 0, bounce: 0 });
    }
    this.live = []; // indices of alive particles
    this.cursor = 0;
    scene.add(this.mesh);
  }

  spawn(o) {
    if (PARTICLES.k < 1 && !this.essential && Math.random() >= PARTICLES.k) return; // (the Particles setting)
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.max;
    const p = this.parts[i];
    if (!p.alive) this.live.push(i); // (a full pool recycles the oldest, already listed)
    p.alive = true;
    p.pos.set(o.pos[0], o.pos[1], o.pos[2]);
    p.vel.set(o.vel ? o.vel[0] : 0, o.vel ? o.vel[1] : 0, o.vel ? o.vel[2] : 0);
    p.rot.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
    p.spin.set((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8, (Math.random() - 0.5) * 8);
    p.life = 0;
    p.max = o.life ?? 1;
    p.s0 = o.size ?? 4;
    p.s1 = o.endSize ?? 0;
    p.grav = o.grav ?? 0;
    p.drag = o.drag ?? 0;
    p.bounce = o.bounce ?? 0;
    p.floor = o.floor ?? null;
    p.rest = false;
    p.color.set(o.color ?? 0xffffff);
  }

  update(dt, world) {
    const parts = this.parts, live = this.live, mesh = this.mesh;
    let n = 0;
    for (let k = 0; k < live.length; k++) {
      const i = live[k];
      const p = parts[i];
      p.life += dt;
      if (p.life >= p.max) { p.alive = false; continue; }
      live[n] = i;
      if (p.rest) { this.draw(n++, p, p.life / p.max); continue; } // settled: no more physics or traces
      p.vel.z -= p.grav * dt;
      if (p.drag) p.vel.multiplyScalar(Math.max(0, 1 - p.drag * dt));
      const nx = p.pos.x + p.vel.x * dt, ny = p.pos.y + p.vel.y * dt, nz = p.pos.z + p.vel.z * dt;
      if (p.bounce && world) {
        const tr = world.trace([p.pos.x, p.pos.y, p.pos.z], [nx, ny, nz]);
        if (tr.fraction < 1) {
          p.pos.set(tr.endpos[0], tr.endpos[1], tr.endpos[2]);
          const d = p.vel.x * tr.normal[0] + p.vel.y * tr.normal[1] + p.vel.z * tr.normal[2];
          p.vel.x -= (1 + p.bounce) * d * tr.normal[0];
          p.vel.y -= (1 + p.bounce) * d * tr.normal[1];
          p.vel.z -= (1 + p.bounce) * d * tr.normal[2];
          p.vel.multiplyScalar(0.7);
          p.spin.multiplyScalar(0.6);
          if (this.onBounce && Math.abs(d) > 90) this.onBounce(p, tr.endpos, tr.normal, Math.abs(d));
          // lying still on a floor: done moving
          if (tr.normal[2] > 0.7 && p.vel.lengthSq() < 30 * 30) { p.rest = true; p.vel.set(0, 0, 0); p.spin.set(0, 0, 0); }
        } else p.pos.set(nx, ny, nz);
      } else {
        p.pos.set(nx, ny, nz);
      }
      p.rot.addScaledVector(p.spin, dt);
      this.draw(n++, p, p.life / p.max);
    }
    live.length = n;
    mesh.count = n;
    mesh.visible = n > 0;
    if (n) {
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, n * 16);
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.clearUpdateRanges();
      mesh.instanceColor.addUpdateRange(0, n * 3);
      mesh.instanceColor.needsUpdate = true;
      this.flush?.(n);
    }
  }

  // write particle p into instance slot n: the matrix of an XYZ Euler turn
  // scaled by s (what compose(pos, quaternion(euler), s) makes), straight
  // into the instance buffers. A thousand particles a frame: no objects,
  // no calls with float arguments.
  draw(n, p, t) {
    const s = this.sizeAt(p, t) * endScale(p);
    const r = p.rot;
    const a = Math.cos(r.x), b = Math.sin(r.x), c = Math.cos(r.y), d = Math.sin(r.y), e = Math.cos(r.z), f = Math.sin(r.z);
    const ae = a * e, af = a * f, be = b * e, bf = b * f;
    const m = this.mesh.instanceMatrix.array, o = n * 16;
    m[o] = c * e * s; m[o + 1] = (af + be * d) * s; m[o + 2] = (bf - ae * d) * s; m[o + 3] = 0;
    m[o + 4] = -c * f * s; m[o + 5] = (ae - bf * d) * s; m[o + 6] = (be + af * d) * s; m[o + 7] = 0;
    m[o + 8] = d * s; m[o + 9] = -b * c * s; m[o + 10] = a * c * s; m[o + 11] = 0;
    m[o + 12] = p.pos.x; m[o + 13] = p.pos.y; m[o + 14] = p.pos.z; m[o + 15] = 1;
    const col = this.mesh.instanceColor.array, k = n * 3;
    col[k] = p.color.r; col[k + 1] = p.color.g; col[k + 2] = p.color.b;
    if (this.write) this.write(n, p, t);
  }

  sizeAt(p, t) { return p.s0 + (p.s1 - p.s0) * t; }
}
// (the last 0.25 s of a particle, or 30% of a short one: it shrinks away)
const endScale = (p) => Math.min(1, (p.max - p.life) / Math.min(0.25, 0.3 * p.max));

const _zAxis = new THREE.Vector3(0, 0, 1);
const _ra = new THREE.Vector3(), _rd = new THREE.Vector3(), _rv = new THREE.Vector3(), _rs = new THREE.Vector3();
const _ax = new THREE.Vector3(), _ay = new THREE.Vector3();

// Camera-facing ribbon through a list of points (lightning / tracers)
class Ribbon {
  constructor(scene, maxPoints, color, width, opacity = 1) {
    this.max = maxPoints;
    this.width = width;
    const g = new THREE.BufferGeometry();
    this.pos = new Float32Array(maxPoints * 2 * 3);
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    const idx = [];
    for (let i = 0; i < maxPoints - 1; i++) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    g.setIndex(idx);
    this.geo = g;
    this.mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
      color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, fog: false,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  // fixed: a world direction across the beam to lay it flat along instead
  // of facing the camera (the lightning's crossed planes)
  set(points, camPos, width = this.width, count = points.length, fixed = null, minTaper = 0.08) {
    const n = Math.min(count, this.max);
    const a = _ra, d = _rd, v = _rv, side = _rs;
    for (let i = 0; i < n; i++) {
      a.set(points[i][0], points[i][1], points[i][2]);
      const j = i < n - 1 ? i + 1 : i;
      const k = i < n - 1 ? i : i - 1;
      d.set(points[j][0] - points[k][0], points[j][1] - points[k][1], points[j][2] - points[k][2]);
      v.subVectors(camPos, a);
      // thin the ribbon close to the camera so beams from the view weapon
      // don't fill the screen
      const taper = Math.max(minTaper, Math.min(1, v.length() / 120));
      if (fixed) side.copy(fixed).multiplyScalar(width * taper / 2);
      else side.crossVectors(d, v).normalize().multiplyScalar(width * taper / 2);
      const o = i * 6, P = this.pos;
      P[o] = a.x + side.x; P[o + 1] = a.y + side.y; P[o + 2] = a.z + side.z;
      P[o + 3] = a.x - side.x; P[o + 4] = a.y - side.y; P[o + 5] = a.z - side.z;
    }
    // collapse unused
    for (let i = n; i < this.max; i++) this.pos.set(this.pos.subarray((n - 1) * 6, n * 6), i * 6);
    this.geo.attributes.position.needsUpdate = true;
    this.mesh.visible = n >= 2;
  }

  hide() { this.mesh.visible = false; }
}

// Molten blobs thrown up out of lava: glowing balls stretched along their
// flight (so a few launched together read as one wobbling metaball),
// cooling as they fly, each trailing smoke and splashing sparks where it
// lands. They move on the GPU ('lava'); where each lands is traced once
// when it's thrown, and its smoke and splash are spawned then, delayed.
const LAVA_STEP = 0.05; // s between the traces along a blob's arc
class LavaBlobs {
  constructor(scene, max, effects) {
    this.gpu = new GpuParticles(scene, max, new THREE.MeshBasicMaterial({ fog: false }), new THREE.IcosahedronGeometry(1, 2), 'lava');
    this.effects = effects;
  }

  spawn(o) {
    const fx = this.effects, world = fx.world, life = o.life ?? 1;
    let hit = null, end = life;
    const a = [0, 0, 0], b = [0, 0, 0];
    ballistic(o, 0, a);
    for (let t = LAVA_STEP; t <= life + 1e-6 && world; t += LAVA_STEP) {
      ballistic(o, t, b);
      const tr = world.trace(a, b);
      if (tr.fraction < 1 && t > 0.05) { hit = tr; end = t - LAVA_STEP + LAVA_STEP * tr.fraction; break; }
      a[0] = b[0]; a[1] = b[1]; a[2] = b[2];
    }
    // it squashes into whatever it hit over a moment, then it's gone
    this.gpu.spawn({ ...o, life: hit ? end + 0.12 : life, rest: hit ? end : undefined });
    // light, ashy smoke along the way, about 14 puffs a second
    for (let t = Math.random() / 14; t < end; t += 1 / 14) {
      const g = 0.36 + Math.random() * 0.12;
      fx.mist.spawn({ pos: ballistic(o, t, [0, 0, 0]), vel: [(Math.random() - 0.5) * 10, (Math.random() - 0.5) * 10, 16], life: 0.7 + Math.random() * 0.4, size: 1.2, endSize: 4.5, color: _c.setRGB(g, g * 0.94, g * 0.9), drag: 1.5, delay: t });
    }
    if (hit) {
      for (let k = 0; k < 5; k++) fx.glow.spawn({ pos: hit.endpos, vel: [(Math.random() - 0.5) * 120, (Math.random() - 0.5) * 120, 60 + Math.random() * 90], life: 0.35, size: 1.6, endSize: 0, color: 0xffa040, grav: 400, delay: end });
    }
  }

  update(dt) { this.gpu.update(dt); }
}

// Slime bubbles: swell on the surface, then pop into falling droplets
// (on the GPU: 'bubble', the pop's droplets spawned with the bubble, delayed)
class SlimeBubbles {
  constructor(scene, max, effects) {
    this.gpu = new GpuParticles(scene, max, new THREE.MeshPhongMaterial({ color: 0x9aff50, emissive: 0x2a7a10, shininess: 90, transparent: true, opacity: 0.8 }), new THREE.IcosahedronGeometry(1, 2), 'bubble');
    this.effects = effects;
  }

  spawn(o) {
    const life = o.life ?? 1, s0 = o.size ?? 4;
    this.gpu.spawn(o);
    const top = ballistic(o, life, [0, 0, 0]);
    top[2] += s0 * 0.5;
    for (let k = 0; k < 6; k++) this.effects.bits.spawn({ pos: top, vel: [(Math.random() - 0.5) * 90, (Math.random() - 0.5) * 90, 80 + Math.random() * 120], life: 0.7, size: 0.9 + Math.random() * 0.8, endSize: 0.4, color: 0x8aff40, grav: 700, delay: life * 0.95 });
  }

  update(dt) { this.gpu.update(dt); }
}

// Lightning bolt ribbon: a glow across the ribbon that falls off like 1/d
// from a white-hot core (the look of the user's Shadertoy bolt).
class BoltRibbon extends Ribbon {
  constructor(scene, maxPoints, width) {
    super(scene, maxPoints, 0xffffff, width, 1);
    const across = new Float32Array(maxPoints * 2);
    for (let i = 0; i < maxPoints; i++) { across[i * 2] = 1; across[i * 2 + 1] = -1; }
    this.geo.setAttribute('across', new THREE.BufferAttribute(across, 1));
    this.mesh.material.dispose();
    this.mesh.material = new THREE.ShaderMaterial({
      uniforms: { uGlow: { value: new THREE.Color(0.55, 0.6, 1) }, uOpacity: { value: 1 } },
      vertexShader: `
        attribute float across;
        varying float vAcross;
        void main() { vAcross = across; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform vec3 uGlow;
        uniform float uOpacity;
        varying float vAcross;
        void main() {
          const float a = 0.12; // (a fat white core)
          float d = abs(vAcross);
          float g = max(0.0, (a / (d + a) - a / (1.0 + a)) / (1.0 - a / (1.0 + a)));
          vec3 c = mix(uGlow, vec3(1.0, 0.97, 1.0), g * g * g) * g * 1.6;
          gl_FragColor = vec4(c * uOpacity, 1.0);
        }`,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, fog: false,
    });
  }
}

const _tp = [0, 0, 0], _tv = [0, 0, 0];

// 2D gradient noise and its fractal sum, for the bolt's wander
function hash2(ix, iy) {
  const h = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453123;
  return (h - Math.floor(h)) * Math.PI * 2;
}
function gnoise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const g = (cx, cy) => { const a = hash2(ix + cx, iy + cy); return Math.cos(a) * (fx - cx) + Math.sin(a) * (fy - cy); };
  const x0 = g(0, 0) + (g(1, 0) - g(0, 0)) * ux, x1 = g(0, 1) + (g(1, 1) - g(0, 1)) * ux;
  return x0 + (x1 - x0) * uy;
}
function fbm(x, y) {
  let v = 0, s = 1;
  for (let i = 0; i < 6; i++, s /= 2, x *= 2) v += s * gnoise(x, y);
  return v;
}
// one ray (no afterimages): [opacity, glow colour]
const BOLT_GHOSTS = [
  [1, [0.55, 0.6, 1]],
];
// Q3 draws the bolt as the same strip turned round its axis
// (RB_SurfaceLightningBolt): two planes at right angles, a cross seen end on,
// solid from every side
const BOLT_WIDTH = 16;

// Missiles in flight, every one of a kind in one draw per part: a model's
// meshes become instanced meshes (each part's place in the model baked into
// its geometry), and each missile is a plain Object3D, not in the scene,
// that the game moves; its matrix is copied into the instances every frame.
const MISSILES_MAX = { rocket: 96, grenade: 48, plasma: 96, bfg: 16 };
class MissileBatch {
  constructor(scene, model, max) {
    model.updateMatrixWorld(true);
    this.parts = [];
    model.traverse((o) => {
      if (!o.isMesh) return;
      const geo = o.geometry.clone().applyMatrix4(o.matrixWorld);
      const m = new THREE.InstancedMesh(geo, o.material, max);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      m.count = 0;
      m.visible = false;
      scene.add(m);
      this.parts.push(m);
    });
    this.max = max;
  }

  // out of the scene (its geometries are its own copies; materials shared)
  dispose() {
    for (const m of this.parts) { m.removeFromParent(); m.geometry.dispose(); m.dispose(); }
    this.parts = [];
  }

  // write the live ones' matrices (list: their Object3Ds)
  sync(list) {
    const n = Math.min(list.length, this.max);
    for (const m of this.parts) {
      for (let i = 0; i < n; i++) {
        const o = list[i];
        if (m === this.parts[0]) o.updateMatrix();
        m.instanceMatrix.array.set(o.matrix.elements, i * 16);
      }
      m.count = n;
      m.visible = n > 0;
      if (n) {
        m.instanceMatrix.clearUpdateRanges();
        m.instanceMatrix.addUpdateRange(0, n * 16);
        m.instanceMatrix.needsUpdate = true;
      }
    }
  }
}

export class Effects {
  // opts.lowLights: the low light pool whatever the settings (the menu's backdrop)
  constructor(scene, camera, { lowLights = false } = {}) {
    this.scene = scene;
    this.camera = camera;
    this.world = null;
    const before = new Set(scene.children); // (what it adds is its own: dispose)
    this.chunks = new ParticlePool(scene, MAX_PARTICLES,
      new THREE.MeshLambertMaterial({ flatShading: true }), new THREE.IcosahedronGeometry(1, 0));
    // (glows, smoke and confetti move on the GPU: GpuParticles)
    this.glow = new GpuParticles(scene, MAX_GLOW,
      new THREE.MeshBasicMaterial({ blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, fog: false }),
      new THREE.OctahedronGeometry(1, 0), 'glow');
    // bits that fall but never bounce (sparks of slime, splash drops, blood trails)
    this.bits = new GpuParticles(scene, 1200, new THREE.MeshLambertMaterial({ flatShading: true }), new THREE.IcosahedronGeometry(1, 0), 'bits');
    this.mist = new GpuParticles(scene, 1200, new THREE.MeshLambertMaterial({ flatShading: true, transparent: true, depthWrite: false }), new THREE.IcosahedronGeometry(1, 0), 'mist');
    this.smoke = new GpuParticles(scene, 1400, new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, depthWrite: false }), new THREE.BoxGeometry(1, 1, 1), 'smoke');
    this.lavaBlobs = new LavaBlobs(scene, 120, this);
    this.slimeBubbles = new SlimeBubbles(scene, 160, this);
    this.gibs = new ParticlePool(scene, 240,
      new THREE.MeshLambertMaterial({ flatShading: true }), new THREE.BoxGeometry(1, 1, 1));
    this.gibs.essential = true; // (the Blood setting decides these)
    // confetti: flat paper squares tumbling through the air
    this.paper = new GpuParticles(scene, 900,
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, fog: false }), new THREE.PlaneGeometry(1, 0.62), 'paper');

    // Q3's r_dynamiclight: every light costs every lit pixel, so the low
    // setting keeps two for explosions and one each for missiles and muzzles
    const low = lowLights || PERF.fast || PERF.lights === 'low';
    this.lights = [];
    for (let i = 0; i < (low ? 2 : LIGHTS); i++) {
      const l = new THREE.PointLight(0xffaa55, 0, 400, 1.6);
      l.userData = { t: 0, max: 0, peak: 0 };
      scene.add(l);
      this.lights.push(l);
    }
    this.lightCursor = 0;
    // lights that ride on flying missiles, and a pair just for muzzle flashes
    // (so machinegun fire doesn't steal the explosions' lights). A fixed
    // number of lights: shaders never recompile mid-game.
    this.missileLights = (low ? [0] : [0, 1, 2]).map(() => { const l = new THREE.PointLight(0xff9a50, 0, 320, 1.6); scene.add(l); return l; });
    this.muzzleLights = (low ? [0] : [0, 1]).map(() => { const l = new THREE.PointLight(0xffc060, 0, 320, 1.6); l.userData = { t: 0, max: 0, peak: 0 }; scene.add(l); return l; });
    this.muzzleCursor = 0;

    this.fireballs = [];
    for (let i = 0; i < 16; i++) {
      const m = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshBasicMaterial({
        color: 0xffa040, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
      }));
      m.visible = false;
      m.userData = { t: 0, max: 0.35, r: 60 };
      scene.add(m);
      this.fireballs.push(m);
    }

    this.rockets = new Map();
    this.limbs = [];
    this.ragdolls = new Ragdolls(scene, this);
    this.buildMarks(scene);
    this.bleed = new Bleeding(scene, this); // hit sprays, wounds, floor drops (render/blood.js)
    // gib chunks leave blood marks where they hit
    this.gibs.onBounce = (p, pos, n, speed) => {
      if (p.markCount === undefined) p.markCount = 0;
      if (p.markCount++ > 1) return;
      this.mark(pos, n, 5 + Math.min(10, speed / 40));
    };
    this.beams = new Map(); // owner id -> bolt ribbons + recent frames
    this.tracers = [];
    for (let i = 0; i < 24; i++) {
      const r = new Ribbon(scene, 2, 0xffe0a0, 0.9, 0.9);
      r.life = 0;
      this.tracers.push(r);
    }
    this.tracerCursor = 0;
    // (rigid: one mesh per material, so a rocket in flight is a few draws)
    const ball = (big) => {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(new THREE.IcosahedronGeometry(big ? 9 : 3.5, 1), new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false })));
      g.add(new THREE.Mesh(new THREE.IcosahedronGeometry(big ? 15 : 6, 1), new THREE.MeshBasicMaterial({ color: big ? 0x60ff60 : 0x6aaaff, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, fog: false })));
      return g;
    };
    const models = { rocket: bakeColors(this.makeRocketModel()), grenade: bakeColors(this.makeGrenadeModel()), plasma: ball(false), bfg: ball(true) };
    this.missiles = {};
    this.missileList = {};
    for (const k in models) { this.missiles[k] = new MissileBatch(scene, models[k], MISSILES_MAX[k]); this.missileList[k] = []; }
    // the modelled rocket and grenade, when they're loaded (they usually are
    // by now: the warm-up waits for them)
    if (!this.useMissileModels()) loadBeastMeshes().then(() => { if (!this.disposed) this.useMissileModels(); });
    this.rails = [];
    for (let i = 0; i < 6; i++) {
      const r = new Ribbon(scene, 2, 0x40ff70, 3, 1);
      r.life = 0;
      this.rails.push(r);
    }
    this.railCursor = 0;
    const batched = new Set(Object.values(this.missiles).flatMap((b) => b.parts));
    this.owned = scene.children.filter((o) => !before.has(o) && !batched.has(o));
  }

  // Out of the scene, with the GPU memory it holds: its geometries, instance
  // buffers and canvas textures (splats, floor drops), flying body parts,
  // ragdolls, missile batches and lightning ribbons. Its materials stay
  // undisposed on purpose: their programs are shared with the next match's
  // effects (compiled once by the warm-up), and a material holds no buffers.
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const L of this.limbs) this.dropLimb(L.obj);
    this.limbs = [];
    this.ragdolls.clear();
    for (const k in this.missiles) this.missiles[k].dispose();
    const ribbons = [...this.beams.values()].flatMap((b) => [...b.bolts, ...b.cross, ...b.face]).map((r) => r.mesh);
    this.beams.clear();
    for (const o of [...this.owned, ...ribbons]) {
      o.removeFromParent();
      o.traverse((c) => {
        if (c.geometry && !sharedGeometry(c.geometry)) c.geometry.dispose();
        if (c.isInstancedMesh) c.dispose(); // (its instance matrix and colour buffers)
        if (c.isLight) c.dispose(); // (a shadow map, if it ever cast one)
        for (const m of [c.material].flat()) m?.map?.dispose();
      });
    }
    this.owned = [];
  }

  // The rocket and the grenade as models (tools/beastparts/cleanedgun.py)
  // in place of the built ones; false while they aren't loaded
  useMissileModels() {
    const rocket = meshyModel('missile_rocket'), grenade = meshyModel('missile_grenade');
    if (!rocket || !grenade) return false;
    // the rocket 18 long, its nose where the old one's was, its flame behind
    rocket.scale.setScalar(18);
    rocket.position.x = 2.5;
    const r = new THREE.Group().add(rocket);
    const flame = new THREE.Mesh(new THREE.ConeGeometry(2.4, 9, 6), new THREE.MeshBasicMaterial({ color: 0xffc050, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    flame.rotation.z = Math.PI / 2; flame.position.x = -10;
    r.add(flame);
    // the grenade a canister 8 long (it tumbles)
    grenade.scale.setScalar(8);
    for (const [k, model] of [['rocket', r], ['grenade', new THREE.Group().add(grenade)]]) {
      this.missiles[k].dispose();
      this.missiles[k] = new MissileBatch(this.scene, model, MISSILES_MAX[k]);
    }
    return true;
  }

  // a pineapple grenade from the Thumper, with a glowing fuse light
  makeGrenadeModel() {
    const g = new THREE.Group();
    const ball = new THREE.Mesh(new THREE.IcosahedronGeometry(3, 1), flatMat(0x4a6a2a));
    ball.scale.set(1.25, 1, 1);
    g.add(ball);
    for (let k = 0; k < 3; k++) {
      const rib = new THREE.Mesh(new THREE.TorusGeometry(2.9, 0.35, 3, 10), flatMat(0x2e4418));
      rib.rotation.y = Math.PI / 2; rib.position.x = -2 + k * 2;
      g.add(rib);
    }
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(1, 1.2, 1.6, 6), flatMat(0x5a616b));
    cap.rotation.z = Math.PI / 2; cap.position.x = 4.2;
    const fuse = new THREE.Mesh(new THREE.IcosahedronGeometry(0.9, 0), new THREE.MeshBasicMaterial({ color: 0x9aff60, fog: false }));
    fuse.position.x = 5.2;
    g.add(cap, fuse);
    return g;
  }

  // a mini shark: grey body, white belly, fins and teeth, flying along +x
  makeRocketModel() {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 1.6, 13, 8), flatMat(0x5a6e80));
    body.rotation.z = -Math.PI / 2; // along +x
    const tip = new THREE.Mesh(new THREE.ConeGeometry(2.2, 5, 8), flatMat(0x5a6e80));
    tip.rotation.z = -Math.PI / 2; tip.position.x = 9;
    const belly = new THREE.Mesh(new THREE.BoxGeometry(12, 1.2, 3), flatMat(0xd8dce0));
    belly.position.set(1, -1.7, 0);
    const mouth = new THREE.Mesh(new THREE.BoxGeometry(3, 0.7, 3.2), flatMat(0x5a0a0a));
    mouth.position.set(8.5, -0.9, 0);
    g.add(belly, mouth);
    for (const s of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.IcosahedronGeometry(0.5, 0), flatMat(0x080808));
      eye.position.set(8, 0.9, s * 1.6);
      g.add(eye);
    }
    const dorsal = new THREE.Mesh(new THREE.ConeGeometry(1.6, 4, 3), flatMat(0x4a5e70));
    dorsal.scale.set(1, 1, 0.3); dorsal.position.set(1, 3, 0); dorsal.rotation.z = 0.4;
    g.add(dorsal);
    for (const s of [-1, 1]) { // tail fins
      const fin = new THREE.Mesh(new THREE.ConeGeometry(1.5, 4, 3), flatMat(0xc02a20));
      fin.scale.set(1, 1, 0.3); fin.position.set(-6, s * 2.2, 0); fin.rotation.z = s > 0 ? 0.5 : Math.PI - 0.5;
      g.add(fin);
    }
    const flame = new THREE.Mesh(new THREE.ConeGeometry(2.4, 9, 6), new THREE.MeshBasicMaterial({ color: 0xffc050, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    flame.rotation.z = Math.PI / 2; flame.position.x = -10;
    g.add(body, tip, flame);
    return g;
  }

  // weapon: an explosion's or impact's light (Settings: "Weapon lights" off
  // skips them; the pool keeps its size, so no shader recompiles)
  flash(pos, color, intensity, radius, time, weapon = false) {
    if (weapon && settings.weaponLights === false) return;
    // reduce flashing: no rapid little flashes (muzzles, crackles), and
    // the big ones (explosions) softer and slower to fade
    if (settings.reduceFlash) {
      if (time < 0.4) return;
      intensity *= 0.35; time *= 1.5;
    }
    const l = this.lights[this.lightCursor];
    this.lightCursor = (this.lightCursor + 1) % this.lights.length;
    l.position.set(pos[0], pos[1], pos[2]);
    l.color.set(color);
    l.distance = radius;
    l.userData.t = 0; l.userData.max = time; l.userData.peak = intensity;
    l.intensity = intensity;
  }

  // ------------------------------------------------ missiles (rockets & grenades)
  addMissile(key, kind = 'rocket') {
    if (this.rockets.has(key)) return;
    if (!this.missiles[kind]) kind = 'rocket';
    // (not in the scene: MissileBatch draws it where this says)
    const m = new THREE.Object3D();
    this.rockets.set(key, { mesh: m, kind, lastTrail: null });
  }

  moveRocket(key, pos, dir) {
    const r = this.rockets.get(key);
    if (!r) return;
    r.mesh.position.set(pos[0], pos[1], pos[2]);
    r.vel = dir; // (ground fog reads missiles' motion)
    if (r.kind === 'plasma' || r.kind === 'bfg') {
      const big = r.kind === 'bfg';
      r.mesh.rotation.x += 0.3; r.mesh.rotation.y += 0.2;
      if (Math.random() < (big ? 0.9 : 0.35)) {
        this.glow.spawn({ pos, vel: randDir(big ? 60 : 20), life: big ? 0.3 : 0.15, size: big ? 5 : 2, endSize: 0, color: big ? 0x80ff80 : 0x80b8ff });
      }
      return;
    }
    if (r.kind === 'grenade') {
      // tumble while moving
      const moved = r.lastPos ? Math.hypot(pos[0] - r.lastPos[0], pos[1] - r.lastPos[1], pos[2] - r.lastPos[2]) : 0;
      r.mesh.rotation.x += moved * 0.08;
      r.mesh.rotation.y += moved * 0.05;
      if (!r.lastPos) r.lastPos = [0, 0, 0];
      r.lastPos[0] = pos[0]; r.lastPos[1] = pos[1]; r.lastPos[2] = pos[2];
      if (!r.lastTrail) r.lastTrail = [...pos];
      if (Math.hypot(pos[0] - r.lastTrail[0], pos[1] - r.lastTrail[1], pos[2] - r.lastTrail[2]) > 20) {
        this.mist.spawn({ pos, vel: [0, 0, 10], life: 0.6, size: 1.6, endSize: 5, color: 0xd8d8d0, drag: 1 });
        r.lastTrail[0] = pos[0]; r.lastTrail[1] = pos[1]; r.lastTrail[2] = pos[2];
      }
      return;
    }
    _p.set(pos[0] + dir[0], pos[1] + dir[1], pos[2] + dir[2]);
    r.mesh.up.set(0, 0, 1);
    r.mesh.lookAt(_p);
    r.mesh.rotateY(-Math.PI / 2); // lookAt aims +z; model points +x
    // cube trail: one tumbling cube every ~11 units, dropped from the nozzle
    // (the model's tail, ~10 units behind its centre)
    const len = Math.hypot(dir[0], dir[1], dir[2]) || 1;
    const back = r.back || (r.back = [0, 0, 0]);
    back[0] = pos[0] - dir[0] / len * 10; back[1] = pos[1] - dir[1] / len * 10; back[2] = pos[2] - dir[2] / len * 10;
    if (!r.lastTrail) r.lastTrail = [...back];
    const L = r.lastTrail;
    const d = Math.hypot(back[0] - L[0], back[1] - L[1], back[2] - L[2]);
    const gap = (11 * 10) / budget(10, pos); // cubes spread out when far away or the frame is busy
    const steps = Math.min(24, Math.floor(d / gap));
    for (let i = 1; i <= steps; i++) {
      const f = (i * gap) / d;
      _tp[0] = L[0] + (back[0] - L[0]) * f; _tp[1] = L[1] + (back[1] - L[1]) * f; _tp[2] = L[2] + (back[2] - L[2]) * f;
      _tv[0] = (Math.random() - 0.5) * 8; _tv[1] = (Math.random() - 0.5) * 8; _tv[2] = 4 + Math.random() * 6;
      const g = 0.16 + Math.random() * 0.1; // smoke greys
      this.smoke.spawn({ pos: _tp, vel: _tv, life: 1.1 + Math.random() * 0.25, size: 9 + Math.random() * 3, color: _c.setRGB(g, g, g * 0.95), drag: 1, spin: 0.3 }); // (slow, lazy tumble)
    }
    if (steps) { const f = (steps * gap) / d; for (let k = 0; k < 3; k++) L[k] += (back[k] - L[k]) * f; }
  }

  removeRocket(key) {
    const r = this.rockets.get(key);
    if (!r) return;
    this.rockets.delete(key);
  }

  // ------------------------------------------------ explosions & impacts
  explosion(pos, kind = 'rocket') {
    this.onBlast?.(pos, kind);
    // shove corpses (splash radius, roughly the knockback a live player gets)
    const push = { rocket: this.bigRockets?.() ? [190, 1300] : [150, 900], grenade: [150, 900], bfg: [320, 1800], plasma: [30, 250] }[kind];
    if (push) this.ragdolls.impulse(pos, push[0], push[1]);
    if (kind === 'plasma') {
      this.flash(pos, 0x6aaaff, 8000, 200, 0.15, true);
      for (let i = budget(8, pos); i > 0; i--) this.glow.spawn({ pos, vel: randDir(120), life: 0.2, size: 2.5, endSize: 0, color: 0x9ac8ff, drag: 4 });
      this.glow.spawn({ pos, life: 0.12, size: 12, endSize: 2, color: 0x6aaaff });
      return;
    }
    if (kind === 'bfg') {
      // a huge green burst: a fireball three times a rocket's, a flat
      // shockwave ring racing out along the floor, and sparks everywhere
      this.flash(pos, 0x60ff60, 160000, 1100, 0.8, true);
      for (let i = budget(60, pos); i > 0; i--) this.glow.spawn({ pos, vel: randDir(450 + Math.random() * 500), life: 0.5 + Math.random() * 0.4, size: 7, endSize: 0, color: i % 2 ? 0x60ff60 : 0xd0ffd0, drag: 2.5 });
      for (let i = budget(36, pos); i > 0; i--) {
        const a = (i / 36) * Math.PI * 2;
        this.glow.spawn({ pos, vel: [Math.cos(a) * 900, Math.sin(a) * 900, 20], life: 0.35, size: 9, endSize: 2, color: 0xa0ffa0, drag: 3 });
      }
      const fb = this.fireballAt(pos);
      fb.userData.green = true; fb.userData.big = 3;
      return;
    }
    const fb = this.fireballAt(pos);
    fb.userData.big = kind === 'rocket' && this.bigRockets?.() ? 1.3 : 1; // Rocket Arena's bigger blast (shared/game.js RA_ROCKET)
    fb.scale.setScalar(1);
    this.flash(pos, 0xff9040, 110000, 620, 0.55, true);
    for (let i = budget(26, pos); i > 0; i--) {
      const v = randDir(260 + Math.random() * 260);
      this.glow.spawn({ pos, vel: v, life: 0.25 + Math.random() * 0.25, size: 5, endSize: 0, color: i % 3 ? 0xffb040 : 0xffe080, drag: 3 });
    }
    for (let i = budget(16, pos); i > 0; i--) {
      const v = randDir(80 + Math.random() * 80);
      v[2] += 40;
      this.mist.spawn({ pos, vel: v, life: 1.2 + Math.random() * 0.8, size: 8, endSize: 22, color: i % 2 ? 0x4a4440 : 0x6a625a, drag: 2 });
    }
    for (let i = budget(10, pos); i > 0; i--) {
      const v = randDir(300);
      v[2] = Math.abs(v[2]) + 100;
      this.chunks.spawn({ pos, vel: v, life: 1.5, size: 2.2, endSize: 1.5, color: 0x3a3028, grav: 800, bounce: 0.3 });
    }
  }

  // Railgun slug trail: a bright core line plus a spiral of sparks
  rail(from, to, color = 0x40ff70) {
    const r = this.rails[this.railCursor];
    this.railCursor = (this.railCursor + 1) % this.rails.length;
    r.mesh.material.color.set(color);
    r.points = [from, to];
    r.life = r.maxLife = 0.7;
    r.set(r.points, this.camera.position, 3);
    const d = new THREE.Vector3(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
    const len = d.length();
    d.normalize();
    const a = new THREE.Vector3(0, 0, 1);
    if (Math.abs(d.z) > 0.9) a.set(1, 0, 0);
    const u = new THREE.Vector3().crossVectors(d, a).normalize();
    const v = new THREE.Vector3().crossVectors(d, u);
    const n = budget(Math.min(160, Math.floor(len / 8)));
    for (let i = 0; i < n; i++) {
      const t = (i * len) / n;
      const ang = t * 0.12;
      const off = u.clone().multiplyScalar(Math.cos(ang) * 4).addScaledVector(v, Math.sin(ang) * 4);
      const p = [from[0] + d.x * t + off.x, from[1] + d.y * t + off.y, from[2] + d.z * t + off.z];
      this.glow.spawn({ pos: p, vel: [off.x * 3, off.y * 3, off.z * 3 + 4], life: 0.5 + Math.random() * 0.4, size: 1.3, endSize: 0, color });
    }
    this.glow.spawn({ pos: to, life: 0.2, size: 8, endSize: 0, color });
    this.flash(to, color, 15000, 250, 0.25, true);
  }

  impact(pos, normal, color = 0xcfc4b0, count = 4) {
    for (let i = budget(count, pos); i > 0; i--) {
      const v = randDir(60);
      v[0] += normal[0] * 90; v[1] += normal[1] * 90; v[2] += normal[2] * 90 + 20;
      this.mist.spawn({ pos, vel: v, life: 0.5 + Math.random() * 0.3, size: 1.8, endSize: 4, color, drag: 3 });
    }
    this.glow.spawn({ pos, life: 0.08, size: 4, endSize: 0, color: 0xffd080 });
  }

  // (the Blood setting: Reduced has fewer particles, Off none at all)
  blood(pos, colors, amount = 6) {
    const level = bloodLevel(settings.blood);
    if (!level) return;
    for (let i = 0, n = budget(amount * bloodScale(level), pos); i < n; i++) {
      const v = randDir(120);
      v[2] += 80;
      const c = i % 3 === 0 ? colors[Math.floor(Math.random() * colors.length)] : 0xb01818;
      this.chunks.spawn({ pos, vel: v, life: 0.7 + Math.random() * 0.4, size: 1.8 + Math.random() * 1.5, endSize: 0.5, color: c, grav: 600, bounce: 0.2 });
    }
  }

  gib(pos, colors) {
    const level = bloodLevel(settings.blood);
    if (!level) { this.puff(pos); return; }
    // meaty chunks in the beast's colours (and red), flung outward
    for (let i = 0, n = budget(level > 1 ? 40 : 24, pos); i < n; i++) {
      const v = randDir(260 + Math.random() * 260);
      v[2] = Math.abs(v[2]) + 160;
      const s = 2.5 + Math.random() * 5.5;
      const slot = this.gibs.cursor;
      this.gibs.spawn({ pos: [pos[0], pos[1], pos[2] + Math.random() * 30 - 10], vel: v, life: 5 + Math.random() * 3, size: s, endSize: s * 0.7, color: i % 3 === 0 ? 0x8a0c0c : colors[i % colors.length], grav: 800, bounce: 0.35 });
      this.gibs.parts[slot].markCount = 0;
    }
    // red mist burst + spray
    for (let i = 0, n = budget(24 * bloodScale(level), pos); i < n; i++) {
      this.mist.spawn({ pos: [pos[0], pos[1], pos[2] + 8], vel: randDir(90 + Math.random() * 120), life: 0.9 + Math.random() * 0.6, size: 5, endSize: 16, color: i % 2 ? 0x7a0a0a : 0xa01818, drag: 3 });
    }
    this.blood(pos, colors, 30);
    this.flash(pos, 0xff3020, 20000, 260, 0.25, true);
    // a big splat under the body
    const tr = this.world ? this.world.trace(pos, [pos[0], pos[1], pos[2] - 200]) : null;
    if (tr && tr.fraction < 1) this.mark(tr.endpos, tr.normal, 38);
  }

  // Blood off: a gibbed beast just goes up in a neutral puff of dust
  puff(pos) {
    for (let i = 0, n = budget(22, pos); i < n; i++) {
      this.mist.spawn({ pos: [pos[0], pos[1], pos[2] + 6 + Math.random() * 20], vel: randDir(70 + Math.random() * 110), life: 0.7 + Math.random() * 0.5, size: 4, endSize: 13, color: i % 2 ? 0x9a948a : 0xc8c2b6, drag: 3.2 });
    }
    this.glow.spawn({ pos, life: 0.15, size: 18, endSize: 0, color: 0xfff0d8 });
  }

  // ---------------------------------------------------------------- marks
  // Blood splats left on surfaces: pooled quads with a procedural splat
  // texture, lifted off the surface (polygonOffset) and fading out.
  buildMarks(scene) {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const r = (a, b) => a + Math.random() * (b - a);
    g.fillStyle = '#fff';
    // main blob made of overlapping circles, plus droplets
    for (let i = 0; i < 14; i++) { g.beginPath(); g.arc(64 + r(-18, 18), 64 + r(-18, 18), r(10, 26), 0, Math.PI * 2); g.fill(); }
    for (let i = 0; i < 26; i++) {
      const a = r(0, Math.PI * 2), d = r(30, 60);
      g.beginPath(); g.arc(64 + Math.cos(a) * d, 64 + Math.sin(a) * d, r(1.5, 5), 0, Math.PI * 2); g.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    // One instanced draw for all of them (they were 90 meshes: up to 90 draw
    // calls in a bloody fight). Each splat's colour is per instance, its
    // fade an instanced attribute; the live ones are packed first.
    const MAX = 90;
    const geo = new THREE.PlaneGeometry(1, 1);
    const fade = new THREE.InstancedBufferAttribute(new Float32Array(MAX), 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('fade', fade);
    const mat = new THREE.MeshLambertMaterial({
      map: tex, color: 0xffffff, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    });
    mat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', `#include <common>
attribute float fade;
varying float vMarkFade;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
vMarkFade = fade;`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
varying float vMarkFade;`)
        .replace('#include <color_fragment>', `#include <color_fragment>
diffuseColor.a *= vMarkFade;`);
    };
    const mesh = this.markMesh = new THREE.InstancedMesh(geo, mat, MAX);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.setColorAt(0, new THREE.Color(1, 1, 1));
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    mesh.visible = false;
    mesh.renderOrder = 2;
    scene.add(mesh);
    this.markFade = fade;
    this.marks = [];
    for (let i = 0; i < MAX; i++) this.marks.push({ live: false, life: 0, opacity: 0, color: new THREE.Color(), matrix: new THREE.Matrix4() });
    this.markCursor = 0;
  }

  mark(pos, normal, size) {
    if (!bloodLevel(settings.blood)) return;
    const k = this.marks[this.markCursor];
    this.markCursor = (this.markCursor + 1) % this.marks.length;
    const n = _p.set(normal[0], normal[1], normal[2]).normalize();
    _s.set(pos[0] + n.x * 0.3, pos[1] + n.y * 0.3, pos[2] + n.z * 0.3);
    // lying on the surface, turned a random way about its normal
    _q.setFromUnitVectors(_zAxis, n).multiply(_q2.setFromAxisAngle(_zAxis, Math.random() * Math.PI * 2));
    k.matrix.compose(_s, _q, _p.set(size * (0.9 + Math.random() * 0.3), size * (0.9 + Math.random() * 0.3), 1));
    k.opacity = 0.9;
    k.color.setHSL(0, 0.85, 0.16 + Math.random() * 0.08);
    k.live = true;
    k.life = 0;
  }

  updateMarks(dt) {
    const mesh = this.markMesh, fade = this.markFade;
    let n = 0;
    for (const k of this.marks) {
      if (!k.live) continue;
      k.life += dt;
      if (k.life > 20) { k.live = false; continue; }
      if (k.life > 15) k.opacity = 0.9 * (20 - k.life) / 5;
      mesh.setMatrixAt(n, k.matrix);
      mesh.setColorAt(n, k.color);
      fade.array[n] = k.opacity;
      n++;
    }
    mesh.count = n;
    mesh.visible = n > 0;
    if (n) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
      fade.needsUpdate = true;
    }
  }

  // Throw a dead beast's actual body parts (from AnimalModel.detachParts)
  limbGibs(parts, baseVel = [0, 0, 0], origin = null) {
    if (!bloodLevel(settings.blood)) return; // (Blood off: no flying body parts)
    for (const piece of parts) {
      piece.traverse((o) => { o.castShadow = false; }); // (the sun's shadow map: world and live bodies only)
      this.scene.add(piece);
      const c = piece.position;
      const out = origin ? [c.x - origin[0], c.y - origin[1], c.z - origin[2] + 10] : [0, 0, 1];
      const l = Math.hypot(...out) || 1;
      const sp = 220 + Math.random() * 260;
      this.limbs.push({
        obj: piece, life: 0,
        vel: [baseVel[0] * 0.6 + out[0] / l * sp, baseVel[1] * 0.6 + out[1] / l * sp, baseVel[2] * 0.6 + Math.abs(out[2] / l) * sp + 180],
        spin: [(Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14, (Math.random() - 0.5) * 14],
        trail: 0,
      });
    }
    while (this.limbs.length > 60) this.dropLimb(this.limbs.shift().obj);
  }
  // a flying body part done with: its geometry is its own (merged when it
  // was cut off: AnimalModel.detachParts)
  dropLimb(o) {
    this.scene.remove(o);
    o.traverse((c) => { if (c.geometry && !sharedGeometry(c.geometry)) c.geometry.dispose(); }); // (a gun's parts: every copy's)
  }

  updateLimbs(dt) {
    for (let i = this.limbs.length - 1; i >= 0; i--) {
      const L = this.limbs[i];
      L.life += dt;
      const o = L.obj;
      if (L.life > 7) { this.dropLimb(o); this.limbs.splice(i, 1); continue; }
      if (L.life > 6) o.scale.setScalar(Math.max(0.01, 7 - L.life));
      L.vel[2] -= 800 * dt;
      const from = [o.position.x, o.position.y, o.position.z];
      const to = [from[0] + L.vel[0] * dt, from[1] + L.vel[1] * dt, from[2] + L.vel[2] * dt];
      const tr = this.world ? this.world.trace(from, to) : { fraction: 1 };
      if (tr.fraction < 1) {
        o.position.set(tr.endpos[0] + tr.normal[0], tr.endpos[1] + tr.normal[1], tr.endpos[2] + tr.normal[2]);
        const d = L.vel[0] * tr.normal[0] + L.vel[1] * tr.normal[1] + L.vel[2] * tr.normal[2];
        for (let k = 0; k < 3; k++) L.vel[k] = (L.vel[k] - 1.4 * d * tr.normal[k]) * 0.55;
        L.spin = L.spin.map((v) => v * 0.5);
        if (Math.abs(d) > 120) {
          this.blood([o.position.x, o.position.y, o.position.z], [0x8a1010], 4);
          if ((L.marks = (L.marks || 0) + 1) <= 3) this.mark(tr.endpos, tr.normal, 10 + Math.min(16, Math.abs(d) / 25));
        }
      } else {
        o.position.set(to[0], to[1], to[2]);
      }
      o.rotation.x += L.spin[0] * dt; o.rotation.y += L.spin[1] * dt; o.rotation.z += L.spin[2] * dt;
      // blood trail while flying
      L.trail -= dt;
      if (L.trail <= 0 && L.life < 1.5 && Math.hypot(...L.vel) > 100) {
        L.trail = 0.04;
        this.bits.spawn({ pos: [o.position.x, o.position.y, o.position.z], vel: [0, 0, 0], life: 0.8, size: 1.8, endSize: 0.4, color: 0x9a1010, grav: 400 });
      }
    }
  }

  muzzleFlash(pos, color) {
    this.glow.spawn({ pos, life: 0.06, size: 7, endSize: 2, color });
    if (settings.weaponLights === false) return;
    // the shooter and everything around them lights up for a moment
    const l = this.muzzleLights[this.muzzleCursor];
    this.muzzleCursor = (this.muzzleCursor + 1) % this.muzzleLights.length;
    l.position.set(pos[0], pos[1], pos[2]);
    l.color.set(color);
    l.userData.t = 0; l.userData.max = 0.09; l.userData.peak = 26000;
    l.intensity = 26000;
  }

  // a party burst: paper bits in the given colours, fluttering down
  confetti(pos, colors) {
    for (let i = 0; i < 180; i++) {
      const a = Math.random() * Math.PI * 2, sp = 120 + Math.random() * 280;
      const size = 2 + Math.random() * 1.6;
      this.paper.spawn({
        pos: [pos[0] + (Math.random() - 0.5) * 20, pos[1] + (Math.random() - 0.5) * 20, pos[2] + Math.random() * 20],
        vel: [Math.cos(a) * sp, Math.sin(a) * sp, 300 + Math.random() * 380],
        life: 3 + Math.random() * 2, size, endSize: size,
        color: colors[i % colors.length], grav: 300, drag: 2.4,
      });
    }
    for (let i = 0; i < 24; i++) {
      this.glow.spawn({ pos: [pos[0], pos[1], pos[2] + 10], vel: [(Math.random() - 0.5) * 300, (Math.random() - 0.5) * 300, 200 + Math.random() * 300], life: 0.9, size: 3, endSize: 0, color: colors[i % colors.length], drag: 1 });
    }
    this.flash(pos, colors[0], 20000, 400, 0.4);
  }

  tracer(from, to) {
    const r = this.tracers[this.tracerCursor];
    this.tracerCursor = (this.tracerCursor + 1) % this.tracers.length;
    // short streak toward the impact
    const d = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    const len = Math.hypot(...d);
    const f = Math.min(1, 120 / Math.max(1, len));
    const start = [from[0] + d[0] * 0.15, from[1] + d[1] * 0.15, from[2] + d[2] * 0.15];
    const end = [start[0] + d[0] * f, start[1] + d[1] * f, start[2] + d[2] * f];
    r.points = [start, end];
    r.vel = d.map((x) => x / len * 5000);
    r.len = len * 0.85;
    r.life = 0.1;
    r.set(r.points, this.camera.position);
  }

  // ------------------------------------------------ lightning
  // One thick crackling ray: fractal noise bends it a little, more away
  // from the gun, re-rolled every frame (the far end faster than the near end).
  beam(ownerId, from, to, camPos) {
    let b = this.beams.get(ownerId);
    if (!b) {
      b = { bolts: BOLT_GHOSTS.map(() => new BoltRibbon(this.scene, 64, BOLT_WIDTH)), cross: BOLT_GHOSTS.map(() => new BoltRibbon(this.scene, 64, BOLT_WIDTH)), face: BOLT_GHOSTS.map(() => new BoltRibbon(this.scene, 64, BOLT_WIDTH * 0.8)), history: [], spare: [], frame: 0, seen: 0, seed: Math.random() * 100 };
      this.beams.set(ownerId, b);
    }
    const now = performance.now();
    const fresh = now - b.seen > 60;
    if (fresh) { b.spare.push(...b.history); b.history.length = 0; } // a fresh burst starts clean
    // whip: the beam remembers where it pointed a moment ago; sweeping the
    // gun bows its middle back that way (the ends stay on the gun and the
    // hit), holding still straightens it
    const lagDt = fresh ? 1 : Math.min(0.1, (now - b.seen) / 1000);
    b.lag = fresh || !b.lag ? [...to] : b.lag;
    const kLag = 1 - Math.exp(-lagDt * 12);
    for (let c = 0; c < 3; c++) b.lag[c] += (to[c] - b.lag[c]) * kLag;
    b.seen = now;
    b.frame++;
    const d = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    const len = Math.hypot(...d) || 1;
    _p.set(d[0] / len, d[1] / len, d[2] / len);
    // two directions across the beam
    _s.set(0, 0, 1);
    if (Math.abs(_p.z) > 0.9) _s.set(1, 0, 0);
    const ax = _ax.crossVectors(_p, _s).normalize();
    const ay = _ay.crossVectors(_p, ax);
    const n = Math.max(2, Math.min(64, Math.ceil(len / 12)));
    // frames are recycled point buffers (the oldest afterimage becomes the new bolt)
    const slot = b.spare.pop() || (b.history.length >= b.bolts.length ? b.history.pop() : { pts: Array.from({ length: 64 }, () => [0, 0, 0]), n: 0 });
    const pts = slot.pts;
    slot.n = n;
    slot.from = slot.from || [0, 0, 0]; slot.to = slot.to || [0, 0, 0];
    for (let k = 0; k < 3; k++) { slot.from[k] = from[k]; slot.to[k] = to[k]; }
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1), X = (t * len) / 96;
      const y = b.seed + Math.floor((b.frame * (1 + Math.floor(X))) / 4) * 1.7; // farther: re-rolls sooner
      const amp = (3 + 1.8 * X) * Math.min(1, (t * len) / 40) * (t > 0.9 ? 0.4 + 0.6 * (1 - t) / 0.1 : 1);
      const u = fbm(X * 1.3, y) * amp, v = fbm(X * 1.3 + 31.7, y + 9.1) * amp;
      const q = pts[i];
      const bow = Math.sin(Math.PI * t) * 0.7;
      q[0] = from[0] + d[0] * t + ax.x * u + ay.x * v + (b.lag[0] - to[0]) * bow;
      q[1] = from[1] + d[1] * t + ax.y * u + ay.y * v + (b.lag[1] - to[1]) * bow;
      q[2] = from[2] + d[2] * t + ax.z * u + ay.z * v + (b.lag[2] - to[2]) * bow;
    }
    b.history.unshift(slot);
    b.bolts.forEach((r, i) => {
      const h = b.history[i];
      if (!h) { r.hide(); b.cross[i].hide(); b.face[i].hide(); return; }
      // afterimages are only the crackle of earlier frames, never their
      // place: each is re-fitted onto the current bolt (its start on the
      // gun, its end where the beam hits now), so nothing hangs in mid air
      // behind a moving player
      let pts = h.pts;
      if (i > 0) {
        const S = b.shifted || (b.shifted = Array.from({ length: 64 }, () => [0, 0, 0]));
        for (let k = 0; k < h.n; k++) {
          const t = k / (h.n - 1), q = h.pts[k], o = S[k];
          for (let c = 0; c < 3; c++) o[c] = q[c] + (from[c] - h.from[c]) * (1 - t) + (to[c] - h.to[c]) * t;
        }
        pts = S;
      }
      const [op, glow] = BOLT_GHOSTS[i];
      // (the planes keep some width at the gun: the ray leaves the muzzle)
      // the cross (horizontal and vertical) and over it a strip facing the
      // eye: full width from every side, depth from the cross round it
      r.set(pts, camPos, r.width, h.n, ax, 0.3);
      b.cross[i].set(pts, camPos, r.width, h.n, ay, 0.3);
      b.face[i].set(pts, camPos, b.face[i].width, h.n, null, 0.3);
      for (const [m, k] of [[r.mesh, 0.7], [b.cross[i].mesh, 0.7], [b.face[i].mesh, 0.55]]) {
        m.material.uniforms.uOpacity.value = op * k;
        m.material.uniforms.uGlow.value.setRGB(glow[0], glow[1], glow[2]);
      }
    });
    if (Math.random() < 0.6) this.glow.spawn({ pos: to, vel: randDir(90), life: 0.14, size: 3, endSize: 0, color: Math.random() < 0.5 ? 0xe8e0ff : 0xa070ff });
    if (Math.random() < 0.3) this.flash(to, 0x9a80ff, 6000, 200, 0.06, true);
  }

  hideBeam(ownerId) {
    const b = this.beams.get(ownerId);
    if (b) { for (const r of [...b.bolts, ...b.cross, ...b.face]) r.hide(); b.spare.push(...b.history); b.history.length = 0; }
  }

  // ------------------------------------------------ frame
  // missile lights on the flying missiles nearest the camera; muzzle lights fade
  // a free fireball (or else the oldest), started at pos
  fireballAt(pos) {
    const fb = this.fireballs.find((f) => !f.visible) || this.fireballs[0];
    fb.visible = true;
    fb.position.set(pos[0], pos[1], pos[2]);
    fb.userData.t = 0;
    return fb;
  }

  updateMissileLights(dt) {
    // weapon lights off (Settings): dark, but still in the pool
    if (settings.weaponLights === false) {
      for (const l of this.missileLights) l.intensity = 0;
      for (const l of this.muzzleLights) l.intensity = 0;
      return;
    }
    const cam = this.camera?.position;
    const list = [];
    for (const r of this.rockets.values()) {
      if (r.kind === 'grenade') continue;
      list.push([cam ? r.mesh.position.distanceToSquared(cam) : 0, r]);
    }
    list.sort((a, b) => a[0] - b[0]);
    const LOOK = { rocket: [0xff8a3a, 30000, 320], plasma: [0x6ab8ff, 9000, 180], bfg: [0x70ff70, 45000, 420] };
    this.missileLights.forEach((l, i) => {
      const r = list[i]?.[1];
      if (!r) { l.intensity = 0; return; }
      const [c, inten, dist] = LOOK[r.kind] || LOOK.rocket;
      l.color.set(c);
      l.distance = dist;
      l.intensity = inten * (0.85 + Math.random() * 0.3);
      l.position.copy(r.mesh.position);
    });
    fadeLights(this.muzzleLights, dt, false);
  }

  update(dt) {
    this.updateMissileLights(dt);
    this.updateLimbs(dt);
    this.ragdolls.update(dt);
    this.updateMarks(dt);
    this.bleed.update(dt);
    this.chunks.update(dt, this.world);
    this.smoke.update(dt);
    this.mist.update(dt);
    this.bits.update(dt);
    // missiles: their places into the instances, one draw per kind and part
    for (const k in this.missileList) this.missileList[k].length = 0;
    for (const r of this.rockets.values()) this.missileList[r.kind].push(r.mesh);
    for (const k in this.missiles) this.missiles[k].sync(this.missileList[k]);
    this.lavaBlobs.update(dt);
    this.slimeBubbles.update(dt);
    this.glow.update(dt);
    this.gibs.update(dt, this.world);
    this.paper.update(dt);

    fadeLights(this.lights, dt, true);
    for (const f of this.fireballs) {
      if (!f.visible) continue;
      f.userData.t += dt;
      const k = f.userData.t / f.userData.max;
      if (k >= 1) { f.visible = false; continue; }
      f.scale.setScalar((10 + k * 55) * (f.userData.big || 1));
      f.material.opacity = 1 - k;
      if (f.userData.green) f.material.color.setHSL(0.33, 1, 0.6 - k * 0.2);
      else f.material.color.setHSL(0.09 - k * 0.07, 1, 0.6 - k * 0.2);
      if (k >= 0.99) { f.userData.green = false; f.userData.big = 1; }
    }
    for (const r of this.rails) {
      if (r.life <= 0) continue;
      r.life -= dt;
      if (r.life <= 0) { r.hide(); continue; }
      r.mesh.material.opacity = r.life / r.maxLife;
      r.set(r.points, this.camera.position, 3 * (0.4 + 0.6 * r.life / r.maxLife));
    }
    for (const t of this.tracers) {
      if (t.life <= 0) continue;
      t.life -= dt;
      if (t.life <= 0) { t.hide(); continue; }
      const step = [t.vel[0] * dt, t.vel[1] * dt, t.vel[2] * dt];
      t.len -= Math.hypot(...step);
      if (t.len <= 0) { t.hide(); t.life = 0; continue; }
      for (const p of t.points) { p[0] += step[0]; p[1] += step[1]; p[2] += step[2]; }
      t.set(t.points, this.camera.position);
    }
    const now = performance.now();
    for (const [k, b] of this.beams) {
      if (now - b.seen > 60 && b.history.length) this.hideBeam(k);
    }
  }

  clear() {
    for (const k of [...this.rockets.keys()]) this.removeRocket(k);
    for (const k of this.beams.keys()) this.hideBeam(k);
    this.ragdolls.clear();
    this.bleed.clear();
  }
}

// flashes dying away over their userData.max seconds (squared: quickly at first)
function fadeLights(lights, dt, squared) {
  for (const l of lights) {
    if (l.intensity <= 0) continue;
    l.userData.t += dt;
    const k = 1 - l.userData.t / l.userData.max;
    l.intensity = k > 0 ? (squared ? l.userData.peak * k * k : l.userData.peak * k) : 0;
  }
}

function randDir(speed) {
  let x, y, z, l;
  do { x = Math.random() * 2 - 1; y = Math.random() * 2 - 1; z = Math.random() * 2 - 1; l = x * x + y * y + z * z; } while (l > 1 || l < 0.01);
  l = Math.sqrt(l);
  return [x / l * speed, y / l * speed, z / l * speed];
}
