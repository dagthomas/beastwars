// The menu's treadmill: shows off the beast's legs. Now and then obstacles
// materialize and slide in under the running beast, which stays on the
// spot: steps and ramps it runs over (the foot IK plants each foot on them
// through ground()), crates it jumps, stone archways it ducks under. Every
// so often it stops for a breather: looks around, turns for a look behind,
// then runs on. Heights are relative to the pedestal top; x/y are the
// preview scene's, the beast at the origin facing along its yaw.
import * as THREE from 'three';

const BASE = -24;      // pedestal top: the feet are 24 below the model root
const HALF = 78;       // obstacles appear this far ahead, vanish this far behind
const WIDTH = 30;      // obstacle width
const RUN = 110;       // jogging speed (the obstacles slide by at it)
const GRAVITY = 800;

// a wedge: up and over, peak in the middle
function rampGeometry(len, h, w) {
  const s = new THREE.Shape();
  s.moveTo(-len / 2, 0); s.lineTo(0, h); s.lineTo(len / 2, 0); s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: w, bevelEnabled: false });
  g.rotateX(Math.PI / 2);
  g.translate(0, w / 2, 0);
  return g;
}

const MAT = {
  step: new THREE.MeshLambertMaterial({ color: 0x3a3f46, flatShading: true }),
  edge: new THREE.MeshBasicMaterial({ color: 0xff8a2a }),
  ramp: new THREE.MeshLambertMaterial({ color: 0x4a4f58, flatShading: true }),
  crate: new THREE.MeshLambertMaterial({ color: 0x9a6a36, flatShading: true }),
  stone: new THREE.MeshLambertMaterial({ color: 0x6a625a, flatShading: true }),
  trim: new THREE.MeshLambertMaterial({ color: 0x3a3f46, flatShading: true }),
};

export class Treadmill {
  constructor(scene) {
    this.group = new THREE.Group();
    scene.add(this.group);
    this.obs = [];
    this.speed = 0;
    this.gap = 0;
    this.queued = 0;
    this.courseT = 3; // first course soon after the menu opens
    this.z = 0; this.vz = 0; this.air = false;
    this.mode = 'run'; this.modeT = 10;
    this.turn = 0; this.turnTo = 0; // body turned away from the running heading (radians)
    this.look = null;                // where the head looks while idling, else the mouse
    this.plan = []; this.planT = 0;
    this.fireT = 3; this.firing = 0;
    this.yaw = 0;
  }

  spawn(pick = null) {
    const r = Math.random();
    const kind = pick || (r < 0.35 ? 'step' : r < 0.6 ? 'ramp' : r < 0.82 ? 'crate' : 'arch');
    const o = { kind, u: HALF - 4, len: 22, h: 0, mesh: new THREE.Group() };
    if (kind === 'step') {
      o.h = 7 + Math.random() * 5; o.len = 16 + Math.random() * 12;
      const b = new THREE.Mesh(new THREE.BoxGeometry(o.len, WIDTH - 4, o.h), MAT.step);
      b.position.z = BASE + o.h / 2;
      const e = new THREE.Mesh(new THREE.BoxGeometry(1, WIDTH - 3.6, 1), MAT.edge);
      e.position.set(o.len / 2, 0, BASE + o.h);
      o.mesh.add(b, e);
    } else if (kind === 'ramp') {
      o.h = 10 + Math.random() * 4; o.len = 36 + Math.random() * 12;
      const m = new THREE.Mesh(rampGeometry(o.len, o.h, WIDTH - 4), MAT.ramp);
      m.position.z = BASE;
      o.mesh.add(m);
    } else if (kind === 'crate') {
      o.h = 18 + Math.random() * 4; o.len = 14;
      const b = new THREE.Mesh(new THREE.BoxGeometry(o.len, 16, o.h), MAT.crate);
      b.position.z = BASE + o.h / 2;
      o.mesh.add(b);
    } else {
      // a stone archway to duck under: two pillars and a heavy slab, its
      // underside clear above the beast (it still ducks, for show)
      o.len = 16;
      const clear = 62, slab = 12, pillar = 10;
      for (const sd of [-1, 1]) {
        const p = new THREE.Mesh(new THREE.BoxGeometry(o.len, pillar, clear), MAT.stone);
        p.position.set(0, sd * (WIDTH / 2 + pillar / 2 + 1), BASE + clear / 2);
        o.mesh.add(p);
      }
      const top = new THREE.Mesh(new THREE.BoxGeometry(o.len + 4, WIDTH + pillar * 2 + 6, slab), MAT.stone);
      top.position.z = BASE + clear + slab / 2;
      const trim = new THREE.Mesh(new THREE.BoxGeometry(o.len + 4.4, WIDTH + pillar * 2 + 6.4, 2), MAT.trim);
      trim.position.z = BASE + clear + 1;
      o.mesh.add(top, trim);
    }
    this.group.add(o.mesh);
    this.obs.push(o);
  }

  // floor height (0 = the pedestal) under a point, u along the beast's heading
  heightAt(u, v = 0) {
    if (Math.abs(v) > WIDTH / 2) return 0;
    let h = 0;
    for (const o of this.obs) {
      if (o.kind === 'arch') continue; // (walked under, not on)
      const d = Math.abs(u - o.u);
      if (d > o.len / 2) continue;
      h = Math.max(h, o.kind === 'ramp' ? o.h * (1 - d / (o.len / 2)) : o.h);
    }
    return h;
  }

  // for the model's foot IK: the floor under a scene point
  ground = (x, y) => {
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    return BASE + this.heightAt(x * c + y * s, x * s - y * c);
  };

  // A breather: stop, look one way and the other, turn around for a look,
  // glance up, face forward again, then run on. Each step: [start (s after
  // stopping), what to do]; the order and angles vary.
  idlePlan() {
    const side = Math.random() < 0.5 ? 1 : -1;
    const around = side * (1.9 + Math.random() * 1.1);
    const steps = [
      [0.4, { look: { yaw: side * 0.9, pitch: 0.05 } }],
      [1.5, { look: { yaw: -side * 0.8, pitch: -0.05 } }],
      [2.5, { turn: around, look: { yaw: 0, pitch: 0.1 } }],
      [3.7, { look: { yaw: -side * 0.6, pitch: 0.3 } }],
      [4.7, { turn: 0, look: null }],
      [5.8, { run: true }],
    ];
    if (Math.random() < 0.4) steps.splice(2, 2, [2.5, { look: { yaw: 0, pitch: 0.35 } }], [3.4, { look: null }]); // sometimes just a look up
    return steps;
  }

  idle(dt) {
    if (this.speed > 8) return; // still slowing down
    this.planT += dt;
    while (this.plan.length && this.planT >= this.plan[0][0]) {
      const a = this.plan.shift()[1];
      if ('look' in a) this.look = a.look;
      if ('turn' in a) this.turnTo = a.turn;
      if (a.run) { this.mode = 'run'; this.modeT = 10 + Math.random() * 6; this.turnTo = 0; this.look = null; }
    }
  }

  // advance the obstacles and the beast's moves; returns the model update input
  update(dt, yaw) {
    this.yaw = yaw;
    this.group.rotation.z = yaw;
    // run for a while, then a breather
    if (this.mode === 'run' && (this.modeT -= dt) <= 0) {
      this.mode = 'rest';
      this.plan = this.idlePlan();
      this.planT = 0;
    }
    if (this.mode === 'rest') this.idle(dt);
    this.turn += (this.turnTo - this.turn) * Math.min(1, dt * 2.2);
    const want = this.mode === 'run' ? RUN : 0;
    this.speed += (want - this.speed) * Math.min(1, dt * 1.2); // ease in and out
    const step = this.speed * dt;
    // obstacles slide back and dissolve at the far end
    for (const o of this.obs) o.u -= step;
    for (const o of this.obs.filter((x) => x.u < -HALF + 4)) {
      this.group.remove(o.mesh);
      o.mesh.traverse((m) => { if (m.isMesh) m.geometry.dispose(); });
    }
    this.obs = this.obs.filter((o) => o.u >= -HALF + 4);
    // mostly nothing: now and then a short course of 1-3 obstacles
    if (this.mode === 'run') {
      if (!this.queued && (this.courseT -= dt) <= 0) { this.queued = 1 + Math.floor(Math.random() * 3); this.gap = 0; }
      if (this.queued && (this.gap -= step) <= 0) {
        this.spawn();
        this.gap = 110 + Math.random() * 80;
        if (--this.queued === 0) this.courseT = 8 + Math.random() * 8;
      }
    }
    for (const o of this.obs) {
      o.mesh.position.x = o.u;
      const k = Math.min(1, (HALF - Math.abs(o.u)) / 14); // materialize / dissolve
      o.mesh.scale.setScalar(Math.max(0.001, k));
    }
    // jump crates coming up (and now and then just for fun)
    const under = Math.max(this.heightAt(-6), this.heightAt(0), this.heightAt(6));
    const crate = this.obs.some((o) => o.kind === 'crate' && o.u > 8 && o.u < 22);
    if (!this.air && (crate || (this.speed > 80 && Math.random() < dt * 0.02))) { this.air = true; this.vz = 245; } // clears a crate by a little
    if (this.air) {
      this.vz -= GRAVITY * dt;
      this.z += this.vz * dt;
      if (this.vz < 0 && this.z <= under) { this.z = under; this.air = false; }
    } else {
      this.z += (under - this.z) * Math.min(1, dt * 14); // up the steps
    }
    // duck under archways
    const ducked = !this.air && this.obs.some((o) => o.kind === 'arch' && Math.abs(o.u) < 22);
    // short bursts of fire while running
    if ((this.fireT -= dt) <= 0) { this.firing = 0.5 + Math.random() * 0.7; this.fireT = 6 + Math.random() * 6; }
    this.firing = Math.max(0, this.firing - dt);
    return {
      turn: this.turn, look: this.look,
      speed: this.speed, forwardSpeed: this.speed, sideSpeed: 0, vz: this.air ? this.vz : 0,
      onGround: !this.air, ducked, firing: this.firing > 0 && !this.air, ground: this.ground,
    };
  }
}
