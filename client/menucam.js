// The menu's camera drone: it flies inside the arena, circling the bot
// MenuBots.action() features (framed towards its opponent), and never
// passes through a wall. It tries a handful of orbit angles around that
// bot, traced out from the bot's own head, so every spot it picks can see
// it; it flies there on a spring with a swept collision box (sliding along
// walls, like a player), banking into its turns. A new subject, or a wall
// coming between it and the subject, is a cut to a fresh position.
import * as THREE from 'three';

const BOX_MIN = [-10, -10, -10], BOX_MAX = [10, 10, 10];
const ORBIT = 300, RISE = 140;
const TRIES = [0, 0.6, -0.6, 1.3, -1.3, Math.PI];

const _v = new THREE.Vector3(), _up = new THREE.Vector3(0, 0, 1);

const ANCHOR_HOLD = 3.5; // seconds a fixed camera holds its shot

// Fixed cameras, placed by us: from head height at the fight, rays go out in
// a ring at two pitches, and a camera sits where each one meets a wall or the
// ceiling (the swept box keeps it off the surface), like the ones mounted
// high around a broadcast arena. Spots too close to the middle are left out.
const ANCHOR_REACH = 800, ANCHOR_MIN = 250;
function placeAnchors(world, c) {
  const out = [], from = [c[0], c[1], c[2] + 40];
  for (let i = 0; i < 12; i++) {
    const a = i / 12 * Math.PI * 2;
    for (const rise of [0.2, 0.55]) {
      const dir = [Math.cos(a), Math.sin(a), rise], len = Math.hypot(...dir);
      const to = from.map((v, k) => v + dir[k] / len * ANCHOR_REACH);
      const tr = world.trace(from, to, BOX_MIN, BOX_MAX);
      if (!tr.startsolid && tr.fraction * ANCHOR_REACH >= ANCHOR_MIN) out.push([...tr.endpos]);
    }
  }
  return out;
}

export class DroneCam {
  constructor(world, cam, start) {
    this.anchors = placeAnchors(world, start); // fixed camera spots [x, y, z]
    this.hold = 0;
    this.world = world;
    this.cam = cam;
    this.pos = new THREE.Vector3(start[0], start[1], start[2] + RISE);
    this.vel = new THREE.Vector3();
    this.focus = new THREE.Vector3(start[0], start[1], start[2]); // the subject
    this.lookAt = this.focus.clone();
    this.subjectId = null;
    this.look = this.focus.clone();
    this.angle = Math.random() * Math.PI * 2;
    this.roll = 0;
    this.goal = this.pos.clone();
    this.pickT = 0;
  }

  trace(a, b) { return this.world.trace([a.x, a.y, a.z], [b.x, b.y, b.z], BOX_MIN, BOX_MAX); }
  clear(a, b) { return this.world.trace([a.x, a.y, a.z], [b.x, b.y, b.z]).fraction === 1; }

  // where to hover: an orbit point around the fight with room and a view
  pickGoal() {
    const f = this.focus;
    const from = f.clone(); // (the subject's head: every spot traced from it can see it)
    let best = null, bestScore = -Infinity;
    for (const k of TRIES) {
      const a = this.angle + k;
      const want = new THREE.Vector3(f.x + Math.cos(a) * ORBIT, f.y + Math.sin(a) * ORBIT, f.z + RISE);
      const tr = this.trace(from, want);
      if (tr.startsolid) continue;
      const p = new THREE.Vector3(...tr.endpos);
      // room to fly, a clear view of the fight, and not a sudden swing
      const score = tr.fraction * 2 + (this.clear(p, this.lookAt) ? 0.5 : 0) - Math.abs(k) * 0.25;
      if (score > bestScore) { bestScore = score; best = { p, a }; }
    }
    if (!best) return;
    // cramped: rise towards the ceiling for a view from above
    if (best.p.distanceTo(from) < ORBIT * 0.4) {
      const tr = this.trace(best.p, _v.set(best.p.x, best.p.y, best.p.z + 160));
      const up = new THREE.Vector3(...tr.endpos);
      if (!tr.startsolid && this.clear(up, f)) best.p.copy(up); // (only if the subject stays in view)
    }
    this.goal.copy(best.p);
    this.angle = best.a;
  }

  // the nearest fixed camera that sees the subject, or null
  anchorFor(f) {
    let best = null, bd = 900;
    for (const a of this.anchors) {
      const p = _v.set(a[0], a[1], a[2]);
      const d = p.distanceTo(f);
      if (d < bd && d > 120 && this.clear(p, f)) { bd = d; best = p.clone(); }
    }
    return best;
  }

  cut() {
    // every other cut goes to a fixed camera when one has the shot
    const anchor = (this.cuts = (this.cuts || 0) + 1) % 2 ? this.anchorFor(this.focus) : null;
    this.hold = anchor ? ANCHOR_HOLD : 0;
    if (anchor) this.goal.copy(anchor);
    else this.pickGoal();
    this.pos.copy(this.goal);
    this.vel.set(0, 0, 0);
    this.look.copy(this.lookAt);
    this.blockedT = 0;
  }

  update(dt, shot) {
    dt = Math.min(dt, 0.05);
    const s = shot.subject, l = shot.look;
    if (shot.id !== this.subjectId) {
      // a new subject: jump straight to it rather than fly through walls
      this.subjectId = shot.id;
      this.focus.set(s[0], s[1], s[2]);
      this.lookAt.set(l[0], l[1], l[2]);
      this.cut();
    }
    // follow the subject closely (it's in view, so this stays in open air)
    this.focus.lerp(_v.set(s[0], s[1], s[2]), 1 - Math.exp(-dt * 10));
    this.lookAt.lerp(_v.set(l[0], l[1], l[2]), 1 - Math.exp(-dt * 6));
    this.angle += dt * 0.35; // keep circling
    if (this.hold > 0) this.hold -= dt; // a fixed camera: stay put
    else if ((this.pickT -= dt) <= 0) { this.pickT = 0.12; this.pickGoal(); }
    // a wall between us and the subject, or left far behind: cut, like a
    // broadcast switching cameras, instead of filming a wall
    const blocked = !this.clear(this.pos, this.focus);
    this.blockedT = blocked ? (this.blockedT || 0) + dt : 0;
    if (this.blockedT > 0.25 || this.pos.distanceTo(this.focus) > 900) this.cut();
    // fly: a damped spring towards the goal, swept against the world
    const k = 9, damp = 2 * Math.sqrt(k);
    this.vel.addScaledVector(_v.subVectors(this.goal, this.pos), k * dt).addScaledVector(this.vel, -damp * dt);
    const next = this.pos.clone().addScaledVector(this.vel, dt);
    const tr = this.trace(this.pos, next);
    if (tr.startsolid) {
      // wedged (e.g. spawned in a wall): pop back to the fight
      this.pos.set(this.focus.x, this.focus.y, this.focus.z + 40);
      this.vel.set(0, 0, 0);
    } else {
      this.pos.set(...tr.endpos);
      if (tr.fraction < 1) { // slide along the wall
        const n = _v.set(...tr.normal);
        this.vel.addScaledVector(n, -this.vel.dot(n));
      }
    }
    // look at the fight, banking into the turn
    this.look.lerp(this.lookAt, 1 - Math.exp(-dt * 5));
    const cam = this.cam;
    cam.position.copy(this.pos);
    cam.up.copy(_up);
    cam.lookAt(this.look);
    const right = _v.set(1, 0, 0).applyQuaternion(cam.quaternion);
    const bank = THREE.MathUtils.clamp(-this.vel.dot(right) * 0.0009, -0.35, 0.35);
    this.roll += (bank - this.roll) * Math.min(1, dt * 4);
    cam.rotateZ(this.roll);
  }
}
