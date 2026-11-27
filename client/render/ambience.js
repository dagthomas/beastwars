// Environmental effects ("Environmental effects" in settings): small touches
// of atmosphere on top of the map, all soft and sparse.
//   - steam vents: grate surfaces (Q3 grate/grill/vent/mesh shaders) with
//     open air on one side now and then breathe out a short puff of steam
//   - a low green mist drifting over slime pools (the fluid ground fog of
//     groundfog.js, so players wading through push it aside) and faint smoke
//     curling up off lava
//   - lingering smoke after rocket, grenade and BFG explosions, which people
//     and missiles moving through stir and later blasts blow away
// Everything is pooled, capped and only runs near the camera; the Fast
// preset and a busy frame get less of it, and with the setting off nothing
// here runs at all. WorldView.update drives it (updateAmbience).
import * as THREE from 'three';
import { PERF, budget } from '../perf.js';
import { settings } from '../settings.js';
import { GroundFog } from './groundfog.js';

const MAX_PUFFS = 240;
const MAX_VENTS = 24;
const MAX_POOLS = 8;
const GRATE = 4, SLIME = 2;

// ------------------------------------------------------------ soft puffs

// Camera-facing soft discs with a drifting noise texture, premultiplied
// alpha. One instanced draw for all of them; live ones are packed first.
const puffVert = /* glsl */`
  attribute vec4 iPos;   // xyz, radius
  attribute vec4 iColor; // rgb, alpha
  attribute float iSeed;
  uniform float uTime;
  varying vec2 vUv;
  varying vec4 vColor;
  varying float vSeed;
  void main() {
    vec4 mv = modelViewMatrix * vec4(iPos.xyz, 1.0);
    float a = iSeed * 6.2831 + uTime * (fract(iSeed * 7.13) - 0.5) * 0.6;
    vec2 c = mat2(cos(a), sin(a), -sin(a), cos(a)) * position.xy;
    mv.xy += c * iPos.w;
    vUv = position.xy;
    // thin out right in front of the camera instead of filling the screen
    float d = -mv.z;
    vColor = vec4(iColor.rgb, iColor.a * smoothstep(iPos.w * 0.3, iPos.w * 1.5 + 16.0, d));
    vSeed = iSeed;
    gl_Position = projectionMatrix * mv;
  }
`;
const puffFrag = /* glsl */`
  uniform float uTime;
  varying vec2 vUv;
  varying vec4 vColor;
  varying float vSeed;
  float h31(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float noise(vec3 p) {
    vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(h31(i), h31(i + vec3(1,0,0)), f.x), mix(h31(i + vec3(0,1,0)), h31(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(h31(i + vec3(0,0,1)), h31(i + vec3(1,0,1)), f.x), mix(h31(i + vec3(0,1,1)), h31(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  void main() {
    float r = length(vUv);
    if (r >= 1.0 || vColor.a < 0.003) discard;
    vec3 q = vec3(vUv * 1.7 + vSeed * 31.0, uTime * 0.22 + vSeed * 9.0);
    float n = noise(q) * 0.65 + noise(q * 2.3 + 5.0) * 0.35;
    float body = smoothstep(1.0, 0.15, r); // a soft ball: thick core, feathered rim
    float a = body * body * (0.3 + 1.2 * n);
    a = clamp(a, 0.0, 1.0) * vColor.a;
    gl_FragColor = vec4(vColor.rgb * a, a);
  }
`;

class Puffs {
  constructor(group) {
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.aPos = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PUFFS * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PUFFS * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.aSeed = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PUFFS), 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iPos', this.aPos);
    geo.setAttribute('iColor', this.aCol);
    geo.setAttribute('iSeed', this.aSeed);
    geo.instanceCount = 0;
    this.geo = geo;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: puffVert, fragmentShader: puffFrag,
      transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6; // after the ground fog boxes
    this.mesh.visible = false;
    group.add(this.mesh);
    this.parts = Array.from({ length: MAX_PUFFS }, () => ({
      alive: false, pos: [0, 0, 0], vel: [0, 0, 0], c0: new THREE.Color(), c1: new THREE.Color(),
      t: 0, life: 1, s0: 1, s1: 1, alpha: 0.3, rise: 0, drag: 0, seed: 0, warm: 0.2, hold: 1,
    }));
    this.cursor = 0;
    this.count = 0;
  }

  // o: { pos, vel, life, size, endSize, alpha, color, endColor, warm (share
  // of the life spent turning from color to endColor), rise (buoyancy), drag,
  // hold (how long it stays thick before fading: 1 fades evenly, 2 lingers) }
  spawn(o) {
    const p = this.parts[this.cursor];
    this.cursor = (this.cursor + 1) % MAX_PUFFS; // a full pool recycles the oldest
    p.alive = true;
    p.pos[0] = o.pos[0]; p.pos[1] = o.pos[1]; p.pos[2] = o.pos[2];
    p.vel[0] = o.vel[0]; p.vel[1] = o.vel[1]; p.vel[2] = o.vel[2];
    p.t = 0; p.life = o.life; p.s0 = o.size; p.s1 = o.endSize;
    p.alpha = o.alpha; p.rise = o.rise || 0; p.drag = o.drag || 0;
    p.c0.set(o.color); p.c1.set(o.endColor ?? o.color); p.warm = o.warm || 0.01; p.hold = o.hold || 1;
    p.seed = Math.random();
  }

  // emitters: [{o, v}] things moving through (players, missiles) stir the
  // smoke along with them; blasts: [{o, r}] push it outwards
  update(dt, time, emitters, blasts) {
    const A = this.aPos.array, C = this.aCol.array, S = this.aSeed.array;
    let n = 0;
    for (const p of this.parts) {
      if (!p.alive) continue;
      p.t += dt;
      if (p.t >= p.life) { p.alive = false; continue; }
      const k = p.t / p.life;
      const size = p.s0 + (p.s1 - p.s0) * (1 - (1 - k) * (1 - k)); // swells fast, then slowly
      const v = p.vel;
      for (const b of blasts) {
        if (p.t < 0.1) continue; // (a blast's own smoke)
        const dx = p.pos[0] - b.o[0], dy = p.pos[1] - b.o[1], dz = p.pos[2] - b.o[2];
        const d = Math.hypot(dx, dy, dz), R = b.r * 1.6 + size;
        if (d >= R || d < 0.01) continue;
        const f = 320 * (1 - d / R) / d; // one kick, outwards
        v[0] += dx * f; v[1] += dy * f; v[2] += dz * f * 0.6;
      }
      for (const e of emitters) {
        const dx = p.pos[0] - e.o[0], dy = p.pos[1] - e.o[1], dz = p.pos[2] - e.o[2];
        if (dz < -40 - size || dz > 40 + size) continue;
        const R = 26 + size * 0.7, d2 = dx * dx + dy * dy;
        if (d2 >= R * R) continue;
        // dragged along with whoever walks through, and swirled aside
        const d = Math.sqrt(d2) || 1, w = (1 - d / R) * Math.min(1, dt * 4);
        const ev = e.v;
        v[0] += (ev[0] * 0.6 - v[0]) * w + dx / d * 40 * w;
        v[1] += (ev[1] * 0.6 - v[1]) * w + dy / d * 40 * w;
        v[2] += (ev[2] * 0.3 - v[2]) * w * 0.5;
      }
      const drag = Math.max(0, 1 - p.drag * dt);
      v[0] *= drag; v[1] *= drag; v[2] = v[2] * drag + p.rise * dt;
      // lazy curling drift
      const sw = p.seed * 40 + time * 0.7;
      p.pos[0] += (v[0] + Math.sin(sw) * 4) * dt;
      p.pos[1] += (v[1] + Math.cos(sw * 1.3) * 4) * dt;
      p.pos[2] += v[2] * dt;
      // fades in quickly, out slowly
      const a = p.alpha * Math.min(1, k * 12) * (1 - k ** p.hold);
      const w = Math.min(1, k / p.warm);
      const o = n * 4;
      A[o] = p.pos[0]; A[o + 1] = p.pos[1]; A[o + 2] = p.pos[2]; A[o + 3] = size;
      C[o] = p.c0.r + (p.c1.r - p.c0.r) * w; C[o + 1] = p.c0.g + (p.c1.g - p.c0.g) * w; C[o + 2] = p.c0.b + (p.c1.b - p.c0.b) * w; C[o + 3] = a;
      S[n] = p.seed;
      n++;
    }
    this.count = n;
    this.geo.instanceCount = n;
    this.mesh.visible = n > 0;
    this.mat.uniforms.uTime.value = time;
    if (!n) return;
    for (const [attr, w] of [[this.aPos, 4], [this.aCol, 4], [this.aSeed, 1]]) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, n * w);
      attr.needsUpdate = true;
    }
  }

  clear() { for (const p of this.parts) p.alive = false; this.update(0, 0, [], []); }
  dispose() { this.geo.dispose(); this.mat.dispose(); }
}

// ------------------------------------------------------------ detection

function prng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

function triNormal(P, a) {
  const ux = P[a + 3] - P[a], uy = P[a + 4] - P[a + 1], uz = P[a + 5] - P[a + 2];
  const vx = P[a + 6] - P[a], vy = P[a + 7] - P[a + 1], vz = P[a + 8] - P[a + 2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz);
  return l > 0 ? [nx / l, ny / l, nz / l, l / 2] : null;
}

// Grate surfaces (the server files grate/grill/mesh/vent shaders under the
// grate material; shader names don't reach the client) grouped into
// patches per plane and 160-unit cell. A patch is a vent if it has air on
// exactly one side (a wall vent; a see-through fence is open on both) or
// open air above (a floor grate). Spread out, at most MAX_VENTS.
function findVents(mesh, world, seed) {
  const P = mesh.positions, M = mesh.mats, C = mesh.colors;
  if (!M || !world) return [];
  const patches = new Map();
  for (let v = 0; v + 2 < M.length; v += 3) {
    if ((M[v] & 127) !== GRATE) continue; // (curved ones too: +128 flags a patch)
    const a = v * 3;
    const n = triNormal(P, a);
    if (!n || n[3] < 2) continue;
    const cx = (P[a] + P[a + 3] + P[a + 6]) / 3, cy = (P[a + 1] + P[a + 4] + P[a + 7]) / 3, cz = (P[a + 2] + P[a + 5] + P[a + 8]) / 3;
    const key = `${Math.round(n[0] * 8)},${Math.round(n[1] * 8)},${Math.round(n[2] * 8)},${Math.round((n[0] * cx + n[1] * cy + n[2] * cz) / 4)}|${Math.floor(cx / 160)},${Math.floor(cy / 160)},${Math.floor(cz / 160)}`;
    let p = patches.get(key);
    if (!p) patches.set(key, (p = { area: 0, c: [0, 0, 0], n: [n[0], n[1], n[2]], col: [0, 0, 0], min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }));
    const w = n[3];
    p.area += w;
    p.c[0] += cx * w; p.c[1] += cy * w; p.c[2] += cz * w;
    for (let k = 0; k < 3; k++) {
      p.col[k] += (C[a + k] + C[a + 3 + k] + C[a + 6 + k]) / 3 * w;
      for (let j = 0; j < 3; j++) { const x = P[a + j * 3 + k]; if (x < p.min[k]) p.min[k] = x; if (x > p.max[k]) p.max[k] = x; }
    }
  }
  const open = (from, d, len) => world.trace(from, [from[0] + d[0] * len, from[1] + d[1] * len, from[2] + d[2] * len]).fraction;
  const cands = [];
  for (const p of patches.values()) {
    if (p.area < 200) continue; // a sliver, not a vent
    const c = p.c.map((x) => x / p.area), n = p.n;
    const out = (s) => [c[0] + n[0] * 3 * s, c[1] + n[1] * 3 * s, c[2] + n[2] * 3 * s];
    const fwd = open(out(1), n, 72) > 0.9, back = open(out(-1), [-n[0], -n[1], -n[2]], 72) > 0.9;
    let dir;
    if (Math.abs(n[2]) < 0.5) {
      if (fwd === back) continue; // a fence (or boxed in), not a vent
      dir = fwd ? n : [-n[0], -n[1], -n[2]];
    } else {
      // floor grate: steam rises out of the top (ceiling grates are skipped)
      const up = n[2] > 0 ? fwd : back;
      if (!up) continue;
      dir = [0, 0, 1];
    }
    const ext = [p.max[0] - p.min[0], p.max[1] - p.min[1], p.max[2] - p.min[2]];
    const size = Math.max(8, Math.min(40, Math.sqrt(p.area) * 0.5));
    // baked light at the vent tints the steam (unlit steam would glow in the dark)
    const col = p.col.map((x) => x / p.area / 255);
    cands.push({ c, dir, size, ext, wall: Math.abs(dir[2]) < 0.5, col, t: 0 });
  }
  // prefer wall vents, then smaller patches (a whole grate walkway isn't a vent)
  const rnd = prng(seed);
  for (const v of cands) v.score = (v.wall ? 2 : 1) + rnd() - Math.min(1, v.size / 60);
  cands.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const v of cands) {
    if (picked.length >= MAX_VENTS) break;
    if (picked.some((q) => Math.hypot(q.c[0] - v.c[0], q.c[1] - v.c[1], q.c[2] - v.c[2]) < 360)) continue;
    v.t = 2 + rnd() * 14; // first puff
    picked.push(v);
  }
  return picked;
}

// level slime surfaces grouped into pools (touching boxes at one height)
function findPools(mesh) {
  const P = mesh.positions, M = mesh.mats;
  if (!M) return [];
  const pools = [];
  for (let v = 0; v + 2 < M.length; v += 3) {
    if (M[v] !== SLIME) continue;
    const a = v * 3;
    const n = triNormal(P, a);
    if (!n || Math.abs(n[2]) < 0.8 || n[3] < 1) continue;
    const mn = [Math.min(P[a], P[a + 3], P[a + 6]), Math.min(P[a + 1], P[a + 4], P[a + 7])];
    const mx = [Math.max(P[a], P[a + 3], P[a + 6]), Math.max(P[a + 1], P[a + 4], P[a + 7])];
    const z = (P[a + 2] + P[a + 5] + P[a + 8]) / 3;
    let hit = null;
    for (const q of pools) {
      if (Math.abs(q.z - z) > 6 || mn[0] > q.max[0] + 8 || mx[0] < q.min[0] - 8 || mn[1] > q.max[1] + 8 || mx[1] < q.min[1] - 8) continue;
      hit = q; break;
    }
    if (!hit) { pools.push({ min: mn, max: mx, z, area: n[3] }); continue; }
    hit.min[0] = Math.min(hit.min[0], mn[0]); hit.min[1] = Math.min(hit.min[1], mn[1]);
    hit.max[0] = Math.max(hit.max[0], mx[0]); hit.max[1] = Math.max(hit.max[1], mx[1]);
    hit.area += n[3];
  }
  // merging can make boxes overlap: fold those together too
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < pools.length && !again; i++) {
      for (let j = i + 1; j < pools.length; j++) {
        const a = pools[i], b = pools[j];
        if (Math.abs(a.z - b.z) > 6 || b.min[0] > a.max[0] + 8 || b.max[0] < a.min[0] - 8 || b.min[1] > a.max[1] + 8 || b.max[1] < a.min[1] - 8) continue;
        for (let k = 0; k < 2; k++) { a.min[k] = Math.min(a.min[k], b.min[k]); a.max[k] = Math.max(a.max[k], b.max[k]); }
        a.area += b.area;
        pools.splice(j, 1);
        again = true;
        break;
      }
    }
  }
  return pools.filter((p) => p.area > 64 * 64).sort((a, b) => b.area - a.area).slice(0, MAX_POOLS);
}

// ------------------------------------------------------------ ambience

const _frustum = new THREE.Frustum(), _m = new THREE.Matrix4(), _sphere = new THREE.Sphere(), _v = new THREE.Vector3();
const STEAM = new THREE.Color(0.86, 0.88, 0.9);

class Ambience {
  constructor(view) {
    this.view = view;
    this.puffs = new Puffs(view.group);
    const mesh = view.map.mesh;
    const world = view.map.world || view.effects?.world;
    const seed = [...(view.map.id || 'map')].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261);
    this.vents = mesh ? findVents(mesh, world, seed) : [];
    // the mist over slime: thin fluid ground fog (not on the Fast preset)
    this.pools = mesh ? findPools(mesh) : [];
    this.fogs = null;
    this.lavaT = 1;
    this.blasts = [];
    this.hooked = null;
  }

  buildFogs() {
    this.fogs = this.pools.map((p) => new GroundFog(this.view.group, {
      min: [p.min[0], p.min[1], p.z - 2], max: [p.max[0], p.max[1], p.z + 20],
      color: [0.55, 0.8, 0.45], dist: 340, feed: 0.35, init: 0.3, steps: 24, ambient: [0.45, 0.55, 0.4],
    }));
  }

  // explosions: chain onto the effects' blast hook (the game points it at
  // the ground fog; the menu's arena doesn't set one)
  hook(effects) {
    if (!effects || effects.onBlast === this.hooked) return;
    const prev = effects.onBlast;
    this.prevHook = prev;
    this.hooked = (pos, kind) => { prev?.(pos, kind); this.explosion(pos, kind); };
    effects.onBlast = this.hooked;
    this.effects = effects;
  }

  explosion(pos, kind) {
    if (settings.envFx === false) return;
    const r = kind === 'bfg' ? 340 : kind === 'plasma' ? 40 : 130;
    this.blasts.push({ o: pos, r });
    for (const f of this.fogs || []) f.blast(pos, r);
    if (kind !== 'rocket' && kind !== 'grenade' && kind !== 'bfg') return;
    const bfg = kind === 'bfg';
    const n = PERF.load > 0.7 ? 1 : budget(bfg ? 7 : 4, pos); // (kept light: fights must stay readable)
    const spread = bfg ? 70 : 24, speed = bfg ? 2.2 : 1;
    const grey = 0.3 + Math.random() * 0.05; // (unlit: kept dim so it doesn't glow in dark corners)
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = (50 + Math.random() * 70) * speed;
      this.puffs.spawn({
        pos: [pos[0] + (Math.random() - 0.5) * spread, pos[1] + (Math.random() - 0.5) * spread, pos[2] + (Math.random() - 0.3) * spread * 0.6],
        vel: [Math.cos(a) * s, Math.sin(a) * s, 15 + Math.random() * 35],
        life: 1.8 + Math.random() * 1.2, size: bfg ? 34 : 16, endSize: (bfg ? 90 : 44) + Math.random() * 12,
        alpha: 0.13 + Math.random() * 0.04, rise: 9, drag: 1.4, warm: 0.15, hold: 1.1,
        // lit by the fireball at first, then plain smoke
        color: bfg ? 0x6ad86a : 0xb07048, endColor: bfg ? new THREE.Color(grey * 0.85, grey * 1.1, grey * 0.85) : new THREE.Color(grey, grey * 0.97, grey * 0.94),
      });
    }
  }

  visible(p, R, cam, frustum) {
    if (!cam) return true;
    if (Math.hypot(p[0] - cam.position.x, p[1] - cam.position.y, p[2] - cam.position.z) > 1500) return false;
    if (!this.view.canSee(p)) return false;
    return frustum.intersectsSphere(_sphere.set(_v.set(p[0], p[1], p[2]), R));
  }

  update(dt, camPos) {
    const view = this.view, effects = view.effects;
    this.hook(effects);
    const cam = effects?.camera;
    let frustum = null;
    const getFrustum = () => {
      if (frustum || !cam) return _frustum;
      cam.updateMatrixWorld();
      _m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      frustum = _frustum.setFromProjectionMatrix(_m);
      return frustum;
    };
    const busy = PERF.load > 0.8;
    const rate = (PERF.fast ? 0.6 : 1) * (1 - 0.5 * PERF.load);

    // steam vents
    for (const v of this.vents) {
      if (v.burst > 0) {
        v.burst -= dt;
        v.emit += dt * (PERF.fast ? 6 : 10);
        for (; v.emit >= 1; v.emit--) this.ventPuff(v);
        continue;
      }
      if ((v.t -= dt) > 0) continue;
      if (busy || !this.visible(v.c, v.size * 3 + 60, cam, getFrustum())) { v.t = 1 + Math.random() * 3; continue; }
      v.burst = 0.5 + Math.random() * 0.9;
      v.emit = 1;
      v.t = (10 + Math.random() * 18) / rate;
    }

    // smoke curling off lava
    const lava = view.fx?.liquids?.lava;
    if (lava?.length && !busy && (this.lavaT -= dt * rate) <= 0) {
      this.lavaT = 0.7 + Math.random() * 0.9;
      // a few tries for a spot on screen, nearest wins
      let p = null, best = Infinity;
      for (let k = 0; k < 4; k++) {
        const q = lava[Math.floor(Math.random() * lava.length)];
        const d = camPos ? Math.hypot(q[0] - camPos.x, q[1] - camPos.y, q[2] - camPos.z) : 0;
        if (d < best && this.visible(q, 80, cam, getFrustum())) { p = q; best = d; }
      }
      if (p) {
        this.puffs.spawn({
          pos: [p[0], p[1], p[2] + 4], vel: [(Math.random() - 0.5) * 10, (Math.random() - 0.5) * 10, 10 + Math.random() * 10],
          life: 4 + Math.random() * 2.5, size: 12, endSize: 46 + Math.random() * 18, alpha: 0.15, rise: 2, drag: 0.4, warm: 0.5, hold: 1.2,
          color: 0xffa060, endColor: 0x8a8078, // lit by the lava below, cooling to smoke
        });
      }
    }

    // green mist over slime
    if (this.pools.length && !PERF.fast) {
      if (!this.fogs) this.buildFogs();
      for (const f of this.fogs) {
        f.setEmitters(view.fogEmitters || []);
        f.update(view.renderer, dt, camPos, view.fogVisible(f));
      }
    } else if (this.fogs) for (const f of this.fogs) f.box.visible = false;

    this.puffs.update(dt, view.time, view.fogEmitters || [], this.blasts);
    this.blasts.length = 0; // each blast kicks the smoke once
  }

  ventPuff(v) {
    const d = v.dir;
    // a random spot on the vent, in its plane
    const j = () => (Math.random() - 0.5);
    const off = [j() * Math.min(v.ext[0], 48), j() * Math.min(v.ext[1], 48), j() * Math.min(v.ext[2], 48)];
    const along = off[0] * d[0] + off[1] * d[1] + off[2] * d[2];
    const s = (v.wall ? 70 : 45) + Math.random() * 50;
    const k = v.col;
    // steam, lit by the vent's surroundings (never quite black)
    const lit = new THREE.Color(0.5 + k[0] * 0.8, 0.5 + k[1] * 0.8, 0.5 + k[2] * 0.8).multiply(STEAM);
    this.puffs.spawn({
      pos: [v.c[0] + off[0] - d[0] * along + d[0] * 4, v.c[1] + off[1] - d[1] * along + d[1] * 4, v.c[2] + off[2] - d[2] * along + d[2] * 4],
      vel: [d[0] * s + j() * 16, d[1] * s + j() * 16, d[2] * s + j() * 10],
      life: 1.5 + Math.random() * 0.9, size: 5, endSize: 22 + Math.random() * 10, alpha: 0.18, rise: 28, drag: 2.2,
      color: lit,
    });
  }

  setEnabled(on) {
    if (on) return;
    this.puffs.clear();
    for (const f of this.fogs || []) f.box.visible = false;
    for (const v of this.vents) v.burst = 0;
  }

  dispose() {
    if (this.effects && this.effects.onBlast === this.hooked) this.effects.onBlast = this.prevHook;
    this.puffs.dispose();
    for (const f of this.fogs || []) f.dispose();
  }
}

// called every frame from WorldView.update
export function updateAmbience(view, dt, camPos) {
  const on = settings.envFx !== false;
  if (!view.ambience) {
    if (!on) return;
    view.ambience = new Ambience(view);
  }
  const a = view.ambience;
  if (a.on !== on) { a.on = on; a.setEnabled(on); }
  if (on) a.update(dt, camPos);
}

export function disposeAmbience(view) {
  view.ambience?.dispose();
  view.ambience = null;
}
