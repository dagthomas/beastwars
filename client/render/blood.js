// Hit sprays, bleeding wounds and floor drops (Effects.bleed).
//
// A heavy hit sprays droplets out of the spot the shot met the body (the
// pain event's hit point), along the shot, plus a little back-spatter and a
// fading mist. A hit of WOUND_MIN or more opens a wound on the nearest bone
// of the victim's model: it rides that bone, drips and gives the odd squirt,
// weaker and weaker until it closes (1.5 .. 6 s), and some drips land as
// small splats on the floor. Healing shortens wounds, death hands them to
// the ragdoll for a moment, respawning clears them. Your own wounds bleed
// onto the floor under you and pulse the screen edges.
//
// Everything is pooled: droplets and mist are one instanced mesh with a
// per-instance fade, floor drops a second one (DROP_CAP quads, the oldest
// reused). Tuning numbers live in bloodmath.js.

import * as THREE from 'three';
import { PERF, budget } from '../perf.js';
import { GpuParticles, timeToFloor } from './gpuparticles.js';
import { settings } from '../settings.js';
import {
  MAX_WOUNDS, DROP_CAP, DROP_LIFE, bloodLevel, bloodScale, severity, sprayParams,
  woundDuration, woundIntensity, dripRate, squirtGap, healedRemaining, selfTint,
} from './bloodmath.js';

const MAX_DROPLETS = 700;
const GRAV = 700;
const FAR = 1600;       // wounds further than this from the camera don't emit
const DEAD_BLEED = 2.5; // seconds a ragdoll keeps bleeding at most

const CORE = 0x5a0505, RED = 0xb01818, DARK = 0x8a1010, BRIGHT = 0xc42020;

const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _n = new THREE.Vector3();
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3();
const _z = new THREE.Vector3(0, 0, 1);
const _c = new THREE.Color();
const _frustum = new THREE.Frustum(), _pm = new THREE.Matrix4(), _sphere = new THREE.Sphere(new THREE.Vector3(), 40);
const rnd = (a, b) => a + Math.random() * (b - a);

// a Lambert material with a per-instance `fade` (alpha) attribute
function fadeMaterial(opts) {
  const mat = new THREE.MeshLambertMaterial({ transparent: true, depthWrite: false, ...opts });
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float fade;\nvarying float vFade;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFade = fade;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vFade;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vFade;');
  };
  mat.customProgramCacheKey = () => 'bw-blood-fade';
  return mat;
}

// Droplets (stretched along their velocity, falling, stopping on the floor
// height they were given) and mist puffs (swelling, drifting, fading), on
// the GPU (render/gpuparticles.js 'drops' / 'bloodmist'): when a droplet
// reaches its floor is worked out as it's spawned.
class Droplets {
  constructor(scene, max) {
    const mat = () => new THREE.MeshLambertMaterial({ flatShading: true, transparent: true, depthWrite: false });
    this.drops = new GpuParticles(scene, max, mat(), new THREE.IcosahedronGeometry(1, 0), 'drops');
    this.mist = new GpuParticles(scene, Math.ceil(max / 2), mat(), new THREE.IcosahedronGeometry(1, 0), 'bloodmist');
    this.drops.mesh.renderOrder = this.mist.mesh.renderOrder = 3;
    this.count = 0; // (spawned: stats)
  }

  spawn(x, y, z, vx, vy, vz, life, s0, s1, color, grav, drag, floor, mist = false) {
    const o = { pos: [x, y, z], vel: [vx, vy, vz], life, size: s0, endSize: s1, color, grav, drag, spin: 0 };
    this.count++;
    if (mist) { this.mist.spawn(o); return; }
    if (floor > -Infinity) o.rest = timeToFloor(o, floor, life) ?? undefined;
    this.drops.spawn(o);
  }

  get live() { return { length: this.count }; }

  update(dt) { this.drops.update(dt); this.mist.update(dt); }

  clear() { this.drops.clear(); this.mist.clear(); this.count = 0; }
}

// Small flat splats on the floor (or a wall): DROP_CAP instanced quads with
// a procedural splat texture, lifted off the surface (normal offset and
// polygonOffset), popping in and fading out over DROP_LIFE seconds.
class FloorDrops {
  constructor(scene) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    for (let i = 0; i < 7; i++) { g.beginPath(); g.arc(32 + rnd(-5, 5), 32 + rnd(-5, 5), rnd(7, 12), 0, Math.PI * 2); g.fill(); }
    for (let i = 0; i < 9; i++) {
      const a = rnd(0, Math.PI * 2), d = rnd(17, 29);
      g.beginPath(); g.arc(32 + Math.cos(a) * d, 32 + Math.sin(a) * d, rnd(1, 2.6), 0, Math.PI * 2); g.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const geo = new THREE.PlaneGeometry(1, 1);
    this.fade = new THREE.InstancedBufferAttribute(new Float32Array(DROP_CAP), 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('fade', this.fade);
    this.mesh = new THREE.InstancedMesh(geo, fadeMaterial({ map: tex, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }), DROP_CAP);
    this.mesh.setColorAt(0, new THREE.Color(1, 1, 1));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.count = DROP_CAP;
    this.mesh.visible = false;
    _m.makeScale(0, 0, 0);
    for (let i = 0; i < DROP_CAP; i++) this.mesh.setMatrixAt(i, _m);
    this.d = [];
    for (let i = 0; i < DROP_CAP; i++) this.d.push({ alive: false, life: 0, max: 5, size: 3, pos: new THREE.Vector3(), q: new THREE.Quaternion() });
    this.cursor = 0;
    this.alive = 0;
    scene.add(this.mesh);
  }

  add(pos, normal, size) {
    const i = this.cursor;
    this.cursor = (i + 1) % DROP_CAP;
    const d = this.d[i];
    if (!d.alive) this.alive++;
    d.alive = true;
    d.life = 0;
    d.max = rnd(DROP_LIFE[0], DROP_LIFE[1]);
    d.size = size;
    _n.set(normal[0], normal[1], normal[2]).normalize();
    d.pos.set(pos[0] + _n.x * 0.25, pos[1] + _n.y * 0.25, pos[2] + _n.z * 0.25);
    d.q.setFromUnitVectors(_z, _n);
    d.q.multiply(_q.setFromAxisAngle(_z, Math.random() * Math.PI * 2));
    this.mesh.setColorAt(i, _c.setHSL(0, 0.85, rnd(0.13, 0.2)));
    this.mesh.instanceColor.needsUpdate = true;
  }

  update(dt) {
    if (!this.alive) return;
    const fade = this.fade.array;
    let moved = false;
    for (let i = 0; i < DROP_CAP; i++) {
      const d = this.d[i];
      if (!d.alive) continue;
      d.life += dt;
      if (d.life >= d.max) {
        d.alive = false;
        this.alive--;
        fade[i] = 0;
        this.mesh.setMatrixAt(i, _m.makeScale(0, 0, 0));
        moved = true;
        continue;
      }
      // pops in over 0.12 s (the splash), fades over the last 40%
      const grow = d.life < 0.12 ? 0.35 + 0.65 * (d.life / 0.12) : 1;
      if (grow < 1 || d.life - dt < 0.12) {
        this.mesh.setMatrixAt(i, _m.compose(d.pos, d.q, _s.set(d.size * grow, d.size * grow, 1)));
        moved = true;
      }
      const t = d.life / d.max;
      fade[i] = 0.9 * (t < 0.6 ? 1 : 1 - (t - 0.6) / 0.4);
    }
    this.fade.needsUpdate = true;
    if (moved) this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.visible = this.alive > 0;
  }

  clear() {
    for (let i = 0; i < DROP_CAP; i++) { this.d[i].alive = false; this.mesh.setMatrixAt(i, _m.makeScale(0, 0, 0)); }
    this.alive = 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.visible = false;
  }
}

export class Bleeding {
  constructor(scene, effects) {
    this.effects = effects;
    this.drops = new Droplets(scene, MAX_DROPLETS);
    this.floor = new FloorDrops(scene);
    this.wounds = [];
    this.pending = []; // floor drops still falling: { at, pos, normal, size }
    this.time = 0;
    this.tint = null;
    this.tintOn = 0;
  }

  get level() { return bloodLevel(settings.blood); }

  // --------------------------------------------------------------- hits
  // A pain event. o: { id, dmg, pos (world hit point), from (attacker
  // origin or null), origin: () => [x, y, z] (the victim's live origin),
  // model (AnimalModel or null), colors, self }
  hit(o) {
    const level = this.level;
    if (!level || !(o.dmg > 0)) return;
    const org = o.origin();
    const pos = o.pos || [org[0], org[1], org[2] + 10];
    // the shot's direction: attacker to victim (splash / world: outwards)
    let dx, dy, dz;
    if (o.from) { dx = pos[0] - o.from[0]; dy = pos[1] - o.from[1]; dz = pos[2] - (o.from[2] + 20); }
    else { dx = pos[0] - org[0]; dy = pos[1] - org[1]; dz = 12; }
    let l = Math.hypot(dx, dy, dz);
    if (l < 1e-3) { dx = 0; dy = 0; dz = 1; l = 1; }
    const dir = [dx / l, dy / l, dz / l];
    const seen = !o.self && (!o.model || o.model.root.visible);
    if (seen) this.spray(pos, dir, o.dmg, o.colors || [RED], org[2] - 24, level);
    const dur = woundDuration(o.dmg);
    if (dur > 0) this.open(o, pos, dur, level);
  }

  // the directional burst out of the hit point
  spray(pos, dir, dmg, colors, floorZ, level = this.level) {
    const sp = sprayParams(dmg, level);
    if (!sp.count) return;
    const n = budget(sp.count, pos);
    const back = Math.round(n * 0.3); // back-spatter out of the entry, towards the shooter
    for (let i = 0; i < n; i++) {
      const b = i < back;
      const s = b ? -0.45 : 1;
      const spread = b ? 0.8 : 0.4 + 0.3 * Math.random();
      const speed = sp.speed * rnd(0.35, 1) * (b ? 0.5 : 1);
      const vx = (dir[0] * s + rnd(-spread, spread)) * speed;
      const vy = (dir[1] * s + rnd(-spread, spread)) * speed;
      const vz = (dir[2] * s + rnd(-spread, spread)) * speed + rnd(20, 90);
      const color = i % 5 === 0 ? CORE : i % 11 === 7 ? colors[(Math.random() * colors.length) | 0] : i % 3 === 1 ? BRIGHT : i % 3 ? RED : DARK;
      const size = sp.size * rnd(0.45, 1.05) * (b ? 0.7 : 1);
      this.drops.spawn(pos[0], pos[1], pos[2], vx, vy, vz, sp.life * rnd(0.7, 1), size, size * 0.5, color, 650, 1.1, floorZ);
    }
    // a red mist that swells and fades where the shot came out (and a
    // smaller puff at the entry, the side the shooter sees)
    const k = severity(dmg);
    for (let i = budget(sp.mist, pos); i > 0; i--) {
      const s0 = 2 + 2 * k, e = i % 3 === 0 ? -0.35 : 1;
      this.drops.spawn(pos[0] + dir[0] * 3 * e, pos[1] + dir[1] * 3 * e, pos[2] + dir[2] * 3 * e,
        dir[0] * e * sp.speed * 0.22 + rnd(-40, 40), dir[1] * e * sp.speed * 0.22 + rnd(-40, 40), dir[2] * e * sp.speed * 0.22 + rnd(-20, 40),
        rnd(0.3, 0.5) * (0.8 + 0.5 * k), s0, s0 * rnd(2, 3.2), i % 2 ? 0x7a0a0a : 0xa01818, 0, 3, -Infinity, true);
    }
    // a big hit paints the floor (or the wall) behind the victim
    if (level >= 2 && dmg >= 50 && this.effects.world) {
      const reach = 140 + 160 * k;
      const end = [pos[0] + dir[0] * reach, pos[1] + dir[1] * reach, pos[2] + (dir[2] - 0.7) * reach];
      const tr = this.effects.world.trace(pos, end);
      if (tr.fraction < 1) this.later(tr.endpos, tr.normal, 5 + 7 * k, (tr.fraction * reach) / sp.speed);
      for (let i = Math.round(1 + 2 * k); i > 0; i--) {
        const e2 = [pos[0] + dir[0] * reach * rnd(0.2, 0.6) + rnd(-20, 20), pos[1] + dir[1] * reach * rnd(0.2, 0.6) + rnd(-20, 20), pos[2] - 200];
        const t2 = this.effects.world.trace(pos, e2);
        if (t2.fraction < 1 && t2.normal[2] > 0.5) this.later(t2.endpos, t2.normal, rnd(2.5, 4.5), 0.25 + Math.random() * 0.3);
      }
    }
  }

  later(pos, normal, size, delay) {
    if (this.pending.length > 48) return;
    this.pending.push({ at: this.time + delay, pos: [pos[0], pos[1], pos[2]], normal: [normal[0], normal[1], normal[2]], size });
  }

  // ------------------------------------------------------------- wounds
  open(o, pos, dur, level) {
    const w = {
      id: o.id, self: !!o.self, origin: o.origin, model: o.model || null, bone: null, local: new THREE.Vector3(),
      doll: null, dollP: null, dmg: o.dmg, sev: severity(o.dmg), dur, t: 0, drip: Math.random(), squirt: 0.05,
      offset: [rnd(-4, 4), rnd(-4, 4), rnd(-2, 14)],
    };
    // the bone nearest the hit point, and the hit point in its frame
    if (w.model) {
      _w.set(pos[0], pos[1], pos[2]);
      let best = Infinity;
      for (const b of boneList(w.model)) {
        const d = b.getWorldPosition(_v).distanceToSquared(_w);
        if (d < best) { best = d; w.bone = b; }
      }
      if (w.bone) w.local.copy(_w).applyMatrix4(_m.copy(w.bone.matrixWorld).invert());
    }
    // the same spot again: the wound gets worse, not another one
    const mine = this.wounds.filter((x) => x.id === o.id);
    for (const x of mine) {
      if (x.bone !== w.bone || x.local.distanceTo(w.local) > 8) continue;
      x.dmg = Math.max(x.dmg, o.dmg);
      x.sev = severity(x.dmg);
      x.dur = Math.max(x.dur - x.t, dur) + 0.4;
      x.t = 0;
      x.squirt = 0.05;
      return;
    }
    if (mine.length >= MAX_WOUNDS) {
      let weakest = mine[0];
      for (const x of mine) if (x.dur - x.t < weakest.dur - weakest.t) weakest = x;
      this.wounds.splice(this.wounds.indexOf(weakest), 1);
    }
    this.wounds.push(w);
  }

  // where a wound is now (into out)
  where(w, out) {
    if (w.dollP) return out.set(w.dollP.x[0], w.dollP.x[1], w.dollP.x[2]);
    if (w.bone) return out.copy(w.local).applyMatrix4(w.bone.matrixWorld);
    const o = w.origin();
    return out.set(o[0] + w.offset[0], o[1] + w.offset[1], o[2] + w.offset[2]);
  }

  // health went up (a pickup, regeneration): wounds close sooner
  heal(id, amount) {
    for (const w of this.wounds) if (w.id === id) w.dur = w.t + healedRemaining(w.dur - w.t, amount);
  }

  // died: a ragdoll bleeds on briefly from the same spots; otherwise the
  // wounds end with the body
  died(id, doll) {
    const rag = this.effects.ragdolls;
    for (let i = this.wounds.length - 1; i >= 0; i--) {
      const w = this.wounds[i];
      if (w.id !== id) continue;
      if (!doll || w.self || !rag?.alive(doll)) { this.wounds.splice(i, 1); continue; }
      this.where(w, _w);
      let best = Infinity;
      for (const P of doll.P) {
        const d = (P.x[0] - _w.x) ** 2 + (P.x[1] - _w.y) ** 2 + (P.x[2] - _w.z) ** 2;
        if (d < best) { best = d; w.dollP = P; }
      }
      w.doll = doll;
      w.bone = null;
      w.dur = Math.min(w.dur, w.t + DEAD_BLEED);
    }
  }

  // respawned (or left): a clean slate
  clear(id = null) {
    if (id == null) {
      this.wounds.length = 0;
      this.pending.length = 0;
      this.drops.clear();
      this.floor.clear();
    } else {
      this.wounds = this.wounds.filter((w) => w.id !== id);
    }
  }

  // one of each, far away, so the materials compile in the warm-up
  prime(far) {
    this.drops.spawn(far[0], far[1], far[2], 0, 0, 0, 0.5, 1, 1, RED, 0, 0, -Infinity);
    this.drops.spawn(far[0], far[1], far[2], 0, 0, 0, 0.5, 1, 1, RED, 0, 0, -Infinity, true);
    this.floor.add(far, [0, 0, 1], 3);
    this.floor.update(0.001);
  }

  // ------------------------------------------------------------- frame
  update(dt) {
    this.time += dt;
    const level = this.level;
    if (!level && this.lastLevel !== 0) this.clear(); // turned off: gone at once
    this.lastLevel = level;
    const world = this.effects.world;
    let selfStrength = 0;
    if (this.wounds.length) this.aimFrustum();
    const scale = bloodScale(level);
    for (let i = this.wounds.length - 1; i >= 0; i--) {
      const w = this.wounds[i];
      w.t += dt;
      const k = woundIntensity(w.t, w.dur);
      if (k <= 0 || (w.doll && !this.effects.ragdolls.alive(w.doll))) { this.wounds.splice(i, 1); continue; }
      if (w.self) selfStrength = Math.max(selfStrength, k * (0.5 + 0.5 * w.sev));
      this.bleed(w, i, k, dt, level, scale, world);
    }
    if (this.pending.length) this.landPending(level);
    this.drops.update(dt);
    this.floor.update(dt);
    this.selfTint(selfStrength);
  }

  // the camera's frustum, to skip wounds off screen
  aimFrustum() {
    const cam = this.effects.camera;
    cam.updateMatrixWorld();
    _pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_pm);
  }

  // one live wound this frame: drips, and squirts while it's strong
  bleed(w, i, k, dt, level, scale, world) {
    // not drawn / off screen / far away: keep the wound, emit nothing
    if (w.model && !w.doll && !w.model.root.visible) return;
    const pos = this.where(w, _w);
    if (!w.self) {
      _sphere.center.copy(pos);
      if (!_frustum.intersectsSphere(_sphere)) return;
      if (pos.distanceTo(PERF.cam) > FAR) return;
    }
    const load = budget(10, [pos.x, pos.y, pos.z]) / 10;
    const org = w.origin();
    const floorZ = w.doll ? pos.z - 40 : org[2] - 24;
    w.drip += dt * dripRate(w.dmg) * k * (w.self ? 0.5 : scale * load);
    while (w.drip >= 1) {
      w.drip -= 1;
      this.drip(w, i, pos, floorZ, level, world);
    }
    // squirts: a pulse out of the wound while it's still strong
    if (!w.self && k > 0.35) {
      w.squirt -= dt;
      if (w.squirt <= 0) this.squirt(w, pos, org, k, scale, load, floorZ);
    }
  }

  drip(w, i, pos, floorZ, level, world) {
    if (!w.self) {
      const s = rnd(0.9, 1.5) * (0.8 + 0.5 * w.sev);
      this.drops.spawn(pos.x + rnd(-1, 1), pos.y + rnd(-1, 1), pos.z, rnd(-15, 15), rnd(-15, 15), rnd(-10, 20), rnd(0.5, 0.9), s, s * 0.7, i % 3 ? DARK : CORE, GRAV, 0.5, floorZ);
    }
    // some drips reach the floor as a small splat
    if (level >= 2 && world && Math.random() < (w.self ? 0.6 : 0.35)) {
      const tr = world.trace([pos.x, pos.y, pos.z], [pos.x, pos.y, pos.z - 260]);
      if (tr.fraction < 1 && tr.normal[2] > 0.5) {
        const h = pos.z - tr.endpos[2];
        this.later(tr.endpos, tr.normal, rnd(2.6, 4.6) * (0.8 + 0.5 * w.sev), Math.sqrt((2 * Math.max(0, h)) / GRAV));
      }
    }
  }

  squirt(w, pos, org, k, scale, load, floorZ) {
    w.squirt = squirtGap(w.dmg) * rnd(0.8, 1.25);
    // outwards: away from the bone the wound sits on
    if (w.bone) w.bone.getWorldPosition(_n); else _n.set(org[0], org[1], org[2] + 8);
    _n.subVectors(pos, _n);
    if (_n.lengthSq() < 1e-3) _n.set(0, 0, 1);
    _n.normalize();
    const c = Math.max(1, Math.round((2 + 4 * k * w.sev) * scale * load));
    for (let j = 0; j < c; j++) {
      const sp = rnd(90, 170) * (0.6 + 0.6 * k);
      const s = rnd(0.8, 1.4) * (0.8 + 0.6 * w.sev);
      this.drops.spawn(pos.x, pos.y, pos.z, (_n.x + rnd(-0.35, 0.35)) * sp, (_n.y + rnd(-0.35, 0.35)) * sp, (_n.z + rnd(-0.2, 0.5)) * sp + 40,
        rnd(0.45, 0.8), s, s * 0.5, j % 3 ? RED : CORE, GRAV, 0.8, floorZ);
    }
  }

  // floor drops landing now
  landPending(level) {
    let n = 0;
    for (const d of this.pending) {
      if (d.at <= this.time) { if (level >= 2) this.floor.add(d.pos, d.normal, d.size); } else this.pending[n++] = d;
    }
    this.pending.length = n;
  }

  // the screen edges pulse red while you bleed (a steady faint tint with
  // reduced flashing)
  selfTint(strength) {
    const op = strength > 0 ? selfTint(strength, this.time, document.documentElement.classList.contains('reduce-flash')) : 0;
    if (!this.tint) {
      if (op <= 0) return;
      const hud = document.getElementById('hud');
      if (!hud) return;
      const el = this.tint = document.createElement('div');
      el.id = 'bleed-tint';
      el.style.cssText = 'position:absolute;inset:0;pointer-events:none;opacity:0;background:radial-gradient(ellipse at center, transparent 50%, rgba(140,0,0,.9) 100%)';
      hud.prepend(el);
    }
    if (Math.abs(op - this.tintOn) < 0.004) return;
    this.tintOn = op;
    this.tint.style.opacity = op.toFixed(3);
  }
}

// the bones a wound can sit on: head, neck, chest, belly, pelvis, upper and
// lower arms, thighs and shins
function boneList(m) {
  if (m.__bloodBones) return m.__bloodBones;
  const list = [m.head, m.neck, m.chest, m.spine, m.hips];
  for (const a of m.arms || []) list.push(a.sh, a.elbow);
  for (const l of m.legs || []) list.push(l.hip, l.knee);
  return (m.__bloodBones = list.filter(Boolean));
}
