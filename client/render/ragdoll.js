// Verlet ragdolls for dead beasts. When a player dies (without gibbing), the
// animated model is swapped for its own body parts driven by a small
// particle skeleton on the same bones as the model: a rigid pelvis and rib
// cage joined by a spine that bends and twists within limits, a neck and
// head, arms, legs with hinged knees and flexing ankles, and a tail chain.
// For the first moments the arms reach out to break the fall. Particles are integrated with gravity, collided
// against the map's brushes with box traces, and held together by distance
// constraints (Jakobsen style). Each body part follows a frame built from
// the particles of its bone, so meshes bend at the joints instead of the
// whole body bouncing around as one stiff block.
import * as THREE from 'three';

const GRAVITY = 800;
const STEP = 1 / 60;
const ITER = 5;
const LIFE = 12;      // seconds a corpse stays
const SINK = 1.6;     // then sinks through the floor over this long
const MAX_DOLLS = 10;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// joint radii for collision: torso wide, hands, feet and tails small
const RADIUS = {
  hipL: 6, hipR: 6, spine: 6.5, shL: 6, shR: 6, neck: 4, head: 5.5,
  elbowL: 3, elbowR: 3, handL: 2.5, handR: 2.5, kneeL: 3, kneeR: 3,
  ankleL: 2.5, ankleR: 2.5, toeL: 2, toeR: 2,
};
const REFLEX = 0.7; // seconds the arms reach out to break the fall

export class Ragdolls {
  constructor(scene, effects) {
    this.scene = scene;
    this.effects = effects;
    this.dolls = [];
    this.acc = 0;
  }

  get world() { return this.effects.world; }

  // model: AnimalModel at the moment of death; vel: initial body velocity
  spawn(model, vel = [0, 0, 0], kick = null) {
    if (!this.world) return false;
    const rig = model.ragdollRig();
    if (!rig) return false;
    const names = Object.keys(rig.joints);
    const idx = {};
    const P = names.map((n, i) => {
      idx[n] = i;
      const x = [...rig.joints[n]];
      return { n, x, o: [...x], r: RADIUS[n] ?? (n.startsWith('tail') ? 1.5 : 3), hit: false };
    });
    this.settleStart(P);

    // initial motion: body velocity plus a tumble so a push to the chest
    // topples the body over the feet instead of sliding it
    const kv = kick || [0, 0, 0];
    const kl = len(kv);
    const upper = new Set(['head', 'neck', 'shL', 'shR', 'elbowL', 'elbowR', 'handL', 'handR']);
    const lower = new Set(['ankleL', 'ankleR', 'toeL', 'toeR', 'kneeL', 'kneeR']);
    const back = [-Math.cos(model.root.rotation.z), -Math.sin(model.root.rotation.z), 0];
    for (const p of P) {
      let v = [vel[0] + kv[0], vel[1] + kv[1], vel[2] + kv[2]];
      if (upper.has(p.n)) {
        // topple: with a kick, along it; without, fall backwards a little
        const dir = kl > 20 ? kv.map((c) => c / kl) : back;
        const s = kl > 20 ? Math.min(260, kl * 0.35) : 70;
        v = [v[0] + dir[0] * s, v[1] + dir[1] * s, v[2] + dir[2] * s * 0.3];
      } else if (lower.has(p.n) && kl > 20) {
        v = [v[0] - kv[0] * 0.15, v[1] - kv[1] * 0.15, v[2]];
      }
      // a touch of randomness so limbs don't move in lockstep
      for (let k = 0; k < 3; k++) v[k] += (Math.random() - 0.5) * 50;
      const sp = len(v);
      if (sp > 1400) v = v.map((c) => c * 1400 / sp);
      p.o = [p.x[0] - v[0] * STEP, p.x[1] - v[1] * STEP, p.x[2] - v[2] * STEP];
    }

    // constraints: [a, b, rest, kind, stiffness, max] kind 0 = rigid,
    // 1 = min distance only, 2 = kept between rest (min) and max
    const C = [];
    const has = (...n) => n.every((k) => k in idx);
    const dist = (a, b) => len(sub(P[idx[a]].x, P[idx[b]].x));
    const rigid = (a, b, s = 1) => { if (has(a, b)) C.push([idx[a], idx[b], dist(a, b), 0, s]); };
    const atLeast = (a, b, f) => { if (has(a, b)) C.push([idx[a], idx[b], dist(a, b) * f, 1, 1]); };
    const range = (a, b, lo, hi) => { if (has(a, b)) { const d0 = dist(a, b); C.push([idx[a], idx[b], d0 * lo, 2, 1, d0 * hi]); } };
    if (has('spine')) {
      // pelvis and rib cage are rigid; the spine between them bends and twists a bit
      for (const [a, b] of [['hipL', 'hipR'], ['hipL', 'spine'], ['hipR', 'spine'], ['shL', 'shR'], ['shL', 'spine'], ['shR', 'spine']]) rigid(a, b);
      range('shL', 'hipL', 0.8, 1.06); range('shR', 'hipR', 0.8, 1.06);
      range('shL', 'hipR', 0.86, 1.08); range('shR', 'hipL', 0.86, 1.08);
    } else {
      const torso = ['hipL', 'hipR', 'shL', 'shR'];
      for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) rigid(torso[i], torso[j]);
    }
    if (has('neck')) {
      rigid('neck', 'shL'); rigid('neck', 'shR'); rigid('neck', 'spine');
      rigid('neck', 'head');
      range('head', 'shL', 0.8, 1.12); range('head', 'shR', 0.8, 1.12); // nods and turns, within reason
    } else {
      rigid('head', 'shL'); rigid('head', 'shR');
    }
    atLeast('head', 'hipL', 0.9); atLeast('head', 'hipR', 0.9); // doesn't fold into the chest
    const H = []; // knee hinges: [hip, knee, ankle, sign]
    for (const s of ['L', 'R']) {
      const foot = has('ankle' + s) ? 'ankle' + s : 'foot' + s;
      rigid('sh' + s, 'elbow' + s); rigid('elbow' + s, 'hand' + s);
      rigid('hip' + s, 'knee' + s); rigid('knee' + s, foot);
      rigid(foot, 'toe' + s); range('knee' + s, 'toe' + s, 0.8, 1.12); // the ankle flexes a little
      // an arm or leg can bend, not fold flat onto itself
      if (has('sh' + s, 'elbow' + s, 'hand' + s)) {
        const armLen = dist('sh' + s, 'elbow' + s) + dist('elbow' + s, 'hand' + s);
        C.push([idx['sh' + s], idx['hand' + s], armLen * 0.4, 1, 1]);
      }
      if (has('hip' + s, 'knee' + s, foot)) {
        const legLen = dist('hip' + s, 'knee' + s) + dist('knee' + s, foot);
        C.push([idx['hip' + s], idx[foot], legLen * 0.45, 1, 1]);
        H.push([idx['hip' + s], idx['knee' + s], idx[foot], 0]);
      }
      // keep limbs out of the body
      const o = s === 'L' ? 'R' : 'L';
      atLeast('knee' + s, 'hip' + o, 0.8);
      atLeast('elbow' + s, 'sh' + o, 0.75);
      atLeast(foot, 'sh' + s, 0.75);
    }
    // tail: a chain hanging off the pelvis that bends but doesn't fold
    if (has('tail0')) {
      rigid('tail0', 'hipL'); rigid('tail0', 'hipR'); rigid('tail0', 'spine');
      for (let i = 0; has('tail' + (i + 1)); i++) {
        rigid('tail' + i, 'tail' + (i + 1));
        atLeast('tail' + i, 'tail' + (i + 2), 0.7);
      }
      if (has('tail1')) { atLeast('tail1', 'hipL', 0.8); atLeast('tail1', 'hipR', 0.8); }
    }
    // which way each knee bends, from the pose at death (knees point forward)
    for (const h of H) h[3] = this.kneeSide(P, idx, h);

    // body parts follow frames; remember each part's frame at death
    const pieces = rig.pieces.map((pc) => {
      const f0 = this.frame(P, idx, pc, null);
      const inv0 = f0.m.clone().invert();
      pc.obj.matrixAutoUpdate = false;
      this.scene.add(pc.obj);
      return { ...pc, inv0, lastZ: f0.z };
    });
    // the rig references joints by name; resolve to indices once
    const doll = { P, C, H, idx, pieces, life: 0, still: 0, asleep: false, sink: 0, marks: 0 };
    this.dolls.push(doll);
    this.place(doll);
    while (this.dolls.length > MAX_DOLLS) this.remove(this.dolls[0]);
    return doll;
  }

  alive(d) { return this.dolls.includes(d); }

  // particles may start slightly inside the floor (feet) or a wall: shrink
  // their collision box or lift them until they are free
  settleStart(P) {
    const w = this.world;
    for (const p of P) {
      let ok = false;
      for (let lift = 0; lift <= 12 && !ok; lift += 3) {
        const x = [p.x[0], p.x[1], p.x[2] + lift];
        for (const r of [p.r, p.r * 0.5, 0.5]) {
          const tr = w.trace(x, x, [-r, -r, -r], [r, r, r]);
          if (!tr.startsolid) { p.r = r; p.x = x; ok = true; break; }
        }
      }
      if (!ok) p.r = 0; // hopeless: don't collide it at all
      p.o = [...p.x];
    }
  }

  // Body axes from the pelvis: right (hipL -> hipR), up, forward.
  axes(P, idx) {
    const hl = P[idx.hipL].x, hr = P[idx.hipR].x;
    const top = idx.spine !== undefined ? P[idx.spine].x : mid(P[idx.shL].x, P[idx.shR].x);
    const right = norm(sub(hr, hl));
    const up = norm(sub(top, mid(hl, hr)));
    return { right, up, fwd: norm(cross(up, right)) };
  }

  // +1 when the knee sits on the forward side of its bend plane, -1 behind
  kneeSide(P, idx, [a, b, c]) {
    const { right, fwd } = this.axes(P, idx);
    const line = sub(P[c].x, P[a].x);
    const bend = norm(cross(line, right));
    const s = Math.sign(dot(bend, fwd)) || 1;
    const t = dot(sub(P[b].x, P[a].x), line) / (dot(line, line) || 1);
    const o = sub(P[b].x, [P[a].x[0] + line[0] * t, P[a].x[1] + line[1] * t, P[a].x[2] + line[2] * t]);
    // a nearly straight leg bends the anatomical way
    if (len(o) < 0.4) return s;
    return Math.sign(dot(o, bend)) || s;
  }

  // Knees are hinges: push one that bends backwards back through straight.
  hinges(d) {
    if (!d.H.length) return;
    const P = d.P;
    const { right } = this.axes(P, d.idx);
    for (const [a, b, c, sgn] of d.H) {
      const A = P[a].x, K = P[b].x, F = P[c].x;
      const line = sub(F, A);
      const ll = dot(line, line) || 1;
      const t = dot(sub(K, A), line) / ll;
      const o = sub(K, [A[0] + line[0] * t, A[1] + line[1] * t, A[2] + line[2] * t]);
      const bend = norm(cross(line, right)).map((v) => v * sgn);
      const v = dot(o, bend);
      if (v >= 0.3) continue;
      const push = 0.3 - v;
      for (let k = 0; k < 3; k++) {
        K[k] += bend[k] * push * 0.7;
        A[k] -= bend[k] * push * 0.15;
        F[k] -= bend[k] * push * 0.15;
      }
    }
  }

  // Protective reflex for the first moments: hands reach forward and down.
  reflex(d) {
    const k = 1 - d.age / REFLEX;
    if (k <= 0 || !('handL' in d.idx)) return;
    const P = d.P, { up, fwd } = this.axes(P, d.idx);
    for (const s of ['L', 'R']) {
      const sh = P[d.idx['sh' + s]].x, h = P[d.idx['hand' + s]];
      const want = [sh[0] + fwd[0] * 12 - up[0] * 6, sh[1] + fwd[1] * 12 - up[1] * 6, sh[2] + fwd[2] * 12 - up[2] * 6 - 4];
      for (let i = 0; i < 3; i++) h.x[i] += (want[i] - h.x[i]) * 0.05 * k;
    }
  }

  remove(d) {
    // (the pieces' geometry is their own: merged when the rig was taken)
    for (const pc of d.pieces) { this.scene.remove(pc.obj); pc.obj.traverse((o) => o.geometry?.dispose()); }
    const i = this.dolls.indexOf(d);
    if (i >= 0) this.dolls.splice(i, 1);
  }

  clear() { for (const d of [...this.dolls]) this.remove(d); }

  // explosions shove nearby corpses around
  impulse(pos, radius, strength) {
    for (const d of this.dolls) {
      let touched = false;
      for (const p of d.P) {
        const dv = sub(p.x, pos);
        const l = len(dv);
        if (l > radius) continue;
        const s = strength * (1 - l / radius) * STEP / Math.max(l, 1);
        p.o[0] -= dv[0] * s; p.o[1] -= dv[1] * s; p.o[2] -= dv[2] * s + strength * 0.25 * (1 - l / radius) * STEP;
        touched = true;
      }
      if (touched) { d.asleep = false; d.still = 0; d.age = 0; }
    }
  }

  update(dt) {
    if (!this.dolls.length) return;
    this.acc = Math.min(this.acc + dt, STEP * 4);
    let steps = 0;
    while (this.acc >= STEP) {
      this.acc -= STEP;
      steps++;
      for (const d of this.dolls) if (!d.asleep) this.step(d);
    }
    for (let i = this.dolls.length - 1; i >= 0; i--) {
      const d = this.dolls[i];
      d.life += dt;
      if (d.life > LIFE) {
        d.sink = Math.min(1, (d.life - LIFE) / SINK);
        if (d.sink >= 1) { this.remove(d); continue; }
      }
      if (steps || d.sink) this.place(d);
    }
  }

  step(d) {
    const w = this.world, P = d.P;
    const g = GRAVITY * STEP * STEP;
    let moved = 0;
    // integrate; damping grows with age so bodies wedged on an edge, where
    // constraints and collisions keep nudging each other, calm down
    d.age = (d.age || 0) + STEP;
    const damp = d.age < 3 ? 0.995 : 0.9;
    for (const p of P) {
      const vx = (p.x[0] - p.o[0]) * damp, vy = (p.x[1] - p.o[1]) * damp, vz = (p.x[2] - p.o[2]) * damp;
      p.o = p.x;
      p.x = [p.x[0] + vx, p.x[1] + vy, p.x[2] + vz - g];
      p.hit = null;
      this.collide(p, p.o, true, d);
    }
    this.reflex(d);
    // constraints
    for (let it = 0; it < ITER; it++) {
      for (const c of d.C) {
        const a = P[c[0]], b = P[c[1]];
        const dx = b.x[0] - a.x[0], dy = b.x[1] - a.x[1], dz = b.x[2] - a.x[2];
        const l = Math.hypot(dx, dy, dz) || 1e-6;
        let rest = c[2];
        if (c[3] === 1) { if (l >= rest) continue; } else if (c[3] === 2) { if (l <= c[5] && l >= rest) continue; if (l > c[5]) rest = c[5]; }
        const diff = (l - rest) / l * 0.5 * c[4];
        a.x[0] += dx * diff; a.x[1] += dy * diff; a.x[2] += dz * diff;
        b.x[0] -= dx * diff; b.x[1] -= dy * diff; b.x[2] -= dz * diff;
      }
      this.hinges(d);
    }
    // constraint corrections must not push particles through walls
    for (const p of P) {
      const safe = p.safe;
      this.collide(p, safe, false, d);
      // ground friction: kill most of the sliding while in contact
      if (p.hit) {
        const n = p.hit;
        const v = sub(p.x, p.o);
        const vn = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
        const f = n[2] > 0.6 ? 0.55 : 0.2;
        const nv = [(v[0] - vn * n[0]) * (1 - f), (v[1] - vn * n[1]) * (1 - f), (v[2] - vn * n[2]) * (1 - f)];
        // bounce a little off the surface
        if (vn < 0) for (let k = 0; k < 3; k++) nv[k] -= vn * n[k] * 0.15;
        p.o = [p.x[0] - nv[0], p.x[1] - nv[1], p.x[2] - nv[2]];
      }
      moved = Math.max(moved, len(sub(p.x, p.o)));
    }
    // go to sleep once it has come to rest
    if (moved < 0.1) { d.still += STEP; if (d.still > 0.6) d.asleep = true; } else d.still = 0;
    if (d.age > 7) d.asleep = true; // whatever is still creeping by now can freeze
  }

  // move particle p from `from` to its current x, stopping at geometry
  collide(p, from, integrating, d) {
    if (p.r <= 0) { p.safe = [...p.x]; return; }
    const r = p.r;
    const box = [[-r, -r, -r], [r, r, r]];
    let tr = this.world.trace(from, p.x, box[0], box[1]);
    if (tr.startsolid) {
      // wedged in geometry: climb out upwards, else stay put. Never accept
      // the move, or the body sinks through the floor.
      let freed = false;
      for (let lift = 2; lift <= 24 && !freed; lift += 2) {
        const up = [from[0], from[1], from[2] + lift];
        if (!this.world.trace(up, up, box[0], box[1]).startsolid) { from = up; freed = true; }
      }
      if (!freed) { p.x = [...from]; p.o = [...from]; p.safe = [...from]; return; }
      tr = this.world.trace(from, p.x, box[0], box[1]);
      if (tr.startsolid) { p.x = [...from]; p.o = [...from]; p.safe = [...from]; return; }
    }
    if (tr.fraction < 1) {
      const n = tr.normal;
      if (integrating) {
        const impact = -((p.x[0] - p.o[0]) * n[0] + (p.x[1] - p.o[1]) * n[1] + (p.x[2] - p.o[2]) * n[2]) / STEP;
        if (impact > 280 && d.marks < 4 && (p.n === 'head' || p.n.startsWith('sh') || p.n.startsWith('hip'))) {
          d.marks++;
          this.effects.mark(tr.endpos, n, 8 + Math.min(14, impact / 40));
          this.effects.blood(tr.endpos, [0x8a1010], 3);
        }
      }
      p.x = [tr.endpos[0] + n[0] * 0.05, tr.endpos[1] + n[1] * 0.05, tr.endpos[2] + n[2] * 0.05];
      p.hit = n;
    }
    p.safe = [...p.x]; // a copy: the constraint solver moves p.x in place
  }

  // frame of a bone: origin at a, x along a->b, z from the reference vector
  frame(P, idx, pc, lastZ) {
    const pos = (n) => (Array.isArray(n) ? mid(P[idx[n[0]]].x, P[idx[n[1]]].x) : P[idx[n]].x);
    const a = pos(pc.a), b = pos(pc.b);
    let x = sub(b, a);
    const xl = len(x) || 1;
    x = x.map((c) => c / xl);
    // reference: the body's side axis, falling back to its up axis when the
    // bone lines up with it
    const side = sub(P[idx.shR].x, P[idx.shL].x);
    const hipSide = sub(P[idx.hipR].x, P[idx.hipL].x);
    const ref = pc.ref === 'hips' ? hipSide : side;
    let z = cross(x, ref);
    let zl = len(z) / (len(ref) || 1);
    if (zl < 0.3) {
      const up = sub(mid(P[idx.shL].x, P[idx.shR].x), mid(P[idx.hipL].x, P[idx.hipR].x));
      const z2 = cross(x, up);
      const w = (0.3 - zl) / 0.3;
      const z2l = len(z2) || 1, z1l = len(z) || 1;
      z = [z[0] / z1l * (1 - w) + z2[0] / z2l * w, z[1] / z1l * (1 - w) + z2[1] / z2l * w, z[2] / z1l * (1 - w) + z2[2] / z2l * w];
      zl = len(z);
      if (zl < 1e-4 && lastZ) z = lastZ;
    }
    const zn = len(z) || 1;
    z = z.map((c) => c / zn);
    const y = cross(z, x);
    const m = new THREE.Matrix4().set(
      x[0], y[0], z[0], a[0],
      x[1], y[1], z[1], a[1],
      x[2], y[2], z[2], a[2],
      0, 0, 0, 1,
    );
    return { m, z };
  }

  place(d) {
    const sinkZ = d.sink * 40;
    for (const pc of d.pieces) {
      const f = this.frame(d.P, d.idx, pc, pc.lastZ);
      pc.lastZ = f.z;
      if (sinkZ) f.m.elements[14] -= sinkZ;
      pc.obj.matrix.multiplyMatrices(f.m, pc.inv0);
      pc.obj.matrixWorldNeedsUpdate = true;
    }
  }
}
