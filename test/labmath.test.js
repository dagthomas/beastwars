import test from 'node:test';
import assert from 'node:assert/strict';
import { CollisionWorld, boxBrush } from '../shared/collision.js';
import { Pmove, createPlayerState, createUserCmd, ENTITYNUM_NONE, PMF_JUMP_HELD, pm_airaccelerate, DEFAULT_SPEED } from '../shared/pmove.js';
import {
  LAB_MSEC, LAB_DT, wishDir, signedAngle, accelParams, accelStep, gainAt, idealAngle, minAngle, maxAngle, idealZone,
  frictionDrop, cmdWishspeed, LabSim, HopTracker, RunTracker, Coach, TutorialJudge, TUTORIAL, demoInput, DEMO_TURN_MAX,
} from '../shared/labmath.js';

const world = new CollisionWorld([boxBrush([-200000, -200000, -64], [200000, 200000, 0])]);
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} vs ${b}`);

// speed after ONE real Pmove air frame at `v` with the wish direction `deg` off the velocity
function realGain(v, deg) {
  const ps = createPlayerState();
  ps.origin = [0, 0, 6000];
  ps.velocity = [v, 0, 0];
  const cmd = createUserCmd();
  cmd.serverTime = LAB_MSEC;
  cmd.forwardmove = 127; cmd.rightmove = -127; // W+A: wishdir 45 deg left of the view
  cmd.angles[1] = deg - 45;
  Pmove({ ps, cmd, world });
  return Math.hypot(ps.velocity[0], ps.velocity[1]) - v;
}

test('wishDir follows PM_AirMove: W+A is 45 degrees left of the view', () => {
  const w = wishDir(0, 127, -127);
  near(Math.atan2(w[1], w[0]) * 180 / Math.PI, 45, 1e-9);
  const d = wishDir(90, 0, 127); // D alone: 90 degrees right
  near(d[0], 1, 1e-9); near(d[1], 0, 1e-9);
  assert.equal(wishDir(30, 0, 0), null);
  near(signedAngle([1, 0], [0, 1]), 90, 1e-9);
  near(signedAngle([1, 0], [0, -1]), -90, 1e-9);
});

test('ideal angle: closed form matches the best of a sweep, and real Pmove frames', () => {
  for (const v of [320, 400, 500, 700, 1000]) {
    const best = idealAngle(v);
    let top = -1, at = 0;
    for (let d = 0; d <= 120; d += 0.01) { const g = gainAt(v, d); if (g > top) { top = g; at = d; } }
    near(best, at, 0.02, `v=${v}`);
    // cos(best) * v sits exactly one accelspeed under the cap
    near(Math.cos(best * Math.PI / 180) * v, DEFAULT_SPEED - pm_airaccelerate * LAB_DT * DEFAULT_SPEED, 1e-6);
    // a real frame at the ideal angle beats frames a few degrees either side (rounding aside)
    const r = realGain(v, best);
    assert.ok(r >= realGain(v, best - 4) && r >= realGain(v, best + 8), `real frames at ${v}`);
  }
  assert.equal(idealAngle(200), 0); // under the cap: straight ahead
  near(idealAngle(320), 7.25, 0.01);
  near(idealAngle(500), 50.59, 0.01);
});

test('min / max angles bound the gain and the zone holds the best', () => {
  for (const v of [350, 600, 900]) {
    const lo = minAngle(v), hi = maxAngle(v);
    near(gainAt(v, lo - 0.01), 0, 1e-9);
    near(gainAt(v, hi), 0, 1e-6);
    assert.ok(gainAt(v, hi - 1) > 0 && gainAt(v, hi + 1) < 0);
    const z = idealZone(v);
    assert.ok(z.lo <= z.best && z.best <= z.hi);
    near(gainAt(v, z.hi), 0.7 * z.gain, 1e-6);
    assert.ok(z.lo >= lo);
  }
});

test('accelParams mirrors Pmove: VQ3 air, ground, ProMode strafe and braking', () => {
  assert.deepEqual(accelParams({ fmove: 127, smove: -127 }), { wishspeed: 320, accel: 1, kind: 'air' });
  assert.equal(accelParams({ ground: true, fmove: 127 }).accel, 10);
  assert.equal(accelParams({ ground: true, fmove: 127, promode: true }).accel, 15);
  assert.deepEqual(accelParams({ promode: true, smove: 127 }), { wishspeed: 30, accel: 70, kind: 'cpm-strafe' });
  assert.equal(accelParams({ promode: true, fmove: 127, smove: 127, velDotWish: -5 }).accel, 2.5);
  assert.equal(accelParams({}).wishspeed, 0);
  const s = accelStep([400, 0], [Math.cos(0.9), Math.sin(0.9)], 320, 1);
  near(s.currentspeed, 400 * Math.cos(0.9), 1e-9);
  near(s.accelspeed, 2.56, 1e-9);
  near(s.added, Math.min(2.56, 320 - s.currentspeed), 1e-9);
});

test('cmdWishspeed: PM_CmdScale counts the jump key', () => {
  near(cmdWishspeed(127, -127, 0), 320, 1e-9);
  near(cmdWishspeed(127, 0, 0), 320, 1e-9);
  near(cmdWishspeed(127, -127, 127), 320 * Math.SQRT2 / Math.sqrt(3), 1e-9); // 261.3
  assert.equal(cmdWishspeed(0, 0, 127), 0);
  assert.equal(accelParams({ fmove: 127, smove: 127, upmove: 127 }).wishspeed, cmdWishspeed(127, 127, 127));
});

test('LabSim maths with jump held in the air match a real Pmove frame', () => {
  for (const jump of [false, true]) {
    const sim = new LabSim({ world });
    sim.ps.origin = [0, 0, 5000];
    sim.ps.velocity = [400, 0, 0];
    const f = sim.step({ forward: true, left: true, jump }, 20 - 45);
    near(f.params.wishspeed, jump ? 261.28 : 320, 0.01);
    near(f.hAfter - f.hBefore, f.acc.gain, 1.0);
  }
});

test('friction: drop = max(speed, stopspeed) x friction x frametime', () => {
  near(frictionDrop(600), 600 * 6 * 0.008, 1e-9);
  near(frictionDrop(50), 100 * 6 * 0.008, 1e-9);
  near(frictionDrop(600, { promode: true }), 600 * 8 * 0.008, 1e-9);
  near(frictionDrop(0.5), 0.5, 1e-9);
});

// the same script through LabSim and through a hand-written game-style loop
function script(i) {
  const k = { forward: i > 10, left: i > 200 && (i >> 7) % 2 === 0, right: i > 200 && (i >> 7) % 2 === 1, jump: i > 180 && i % 50 < 30 };
  const yaw = i > 200 ? Math.sin(i / 60) * 70 : 0;
  return { k, yaw };
}
for (const promode of [false, true]) for (const autohop of [false, true]) {
  test(`LabSim steps exactly like Pmove (${promode ? 'ProMode' : 'VQ3'}, autohop ${autohop})`, () => {
    const sim = new LabSim({ world, promode, autohop });
    sim.reset([100, -50, 24.125], 0);
    const ps = createPlayerState();
    ps.origin.set([100, -50, 24.125]);
    const cmd = createUserCmd();
    for (let i = 0; i < 1500; i++) {
      const { k, yaw } = script(i);
      const f = sim.step(k, yaw);
      cmd.forwardmove = (k.forward ? 127 : 0) - (k.back ? 127 : 0);
      cmd.rightmove = (k.right ? 127 : 0) - (k.left ? 127 : 0);
      cmd.upmove = k.jump ? 127 : 0;
      cmd.angles[1] = yaw;
      cmd.serverTime = ps.commandTime + 8;
      ps.promode = promode;
      if (autohop && k.jump && ps.groundEntityNum !== ENTITYNUM_NONE) ps.pm_flags &= ~PMF_JUMP_HELD;
      Pmove({ ps, cmd, world });
      assert.deepEqual([...sim.ps.origin], [...ps.origin], `origin at frame ${i}`);
      assert.deepEqual([...sim.ps.velocity], [...ps.velocity], `velocity at frame ${i}`);
      assert.equal(f.groundAfter, ps.groundEntityNum !== ENTITYNUM_NONE);
    }
  });
}

test('LabSim maths: the air frame gain it predicts is what Pmove did (before rounding)', () => {
  const sim = new LabSim({ world });
  sim.ps.origin = [0, 0, 5000];
  sim.ps.velocity = [500, 0, 0];
  sim.ps.commandTime = 0;
  const yaw = idealAngle(500) - 45;
  const f = sim.step({ forward: true, left: true }, yaw);
  near(f.ideal, idealAngle(500), 1e-9);
  near(f.angle, idealAngle(500), 1e-6);
  assert.ok(f.inZone);
  near(f.hAfter - f.hBefore, f.acc.gain, 1.0); // SnapVector rounds the velocity
});

test('HopTracker: a jump on the landing frame is perfect, waiting costs friction frames', () => {
  for (const wait of [0, 4, 15]) {
    const sim = new LabSim({ world });
    const hop = new HopTracker();
    const evs = [];
    let landed = -1;
    for (let i = 0; i < 400; i++) {
      // run to the cap, jump, then press jump again `wait` ground frames after landing
      const onGround = sim.ps.groundEntityNum !== ENTITYNUM_NONE;
      let jump = i === 120;
      if (landed >= 0 && onGround && i - landed > wait) jump = true;
      const f = sim.step({ forward: true, jump }, 0);
      for (const e of hop.step(f)) { evs.push(e); if (e.type === 'land' && landed < 0) landed = i; }
    }
    const h = evs.find((e) => e.type === 'hop');
    assert.ok(h, 'a hop');
    assert.equal(h.late, wait, `late by ${wait}`);
    if (wait === 0) assert.equal(h.lost, 0);
    const land = evs.find((e) => e.type === 'land');
    assert.ok(land.height > 40 && land.height < 50, `jump height ${land.height}`);
  }
});

test('RunTracker sums up a strafe-jump run; demoInput gains speed', () => {
  const sim = new LabSim({ world, autohop: true });
  const hop = new HopTracker(), run = new RunTracker();
  const st = {};
  let summary = null, top = 0, maxTurn = 0, lastYaw = null;
  for (let i = 0; i < 125 * 8; i++) {
    const d = i < 125 * 6 ? demoInput(sim, st) : { keys: {}, yaw: st.yaw };
    // turned like a hand on a mouse: never faster than DEMO_TURN_MAX
    if (lastYaw !== null) maxTurn = Math.max(maxTurn, Math.abs(((d.yaw - lastYaw) % 360 + 540) % 360 - 180) / LAB_DT);
    lastYaw = d.yaw;
    const f = sim.step(d.keys, d.yaw);
    top = Math.max(top, f.hAfter);
    const s = run.step(f, hop.step(f));
    if (s) summary = s;
  }
  assert.ok(maxTurn <= DEMO_TURN_MAX + 1e-6, `demo turned at ${maxTurn} deg/s`);
  assert.ok(top > 700, `demo top speed ${top}`);
  assert.ok(summary, 'a run summary');
  assert.ok(summary.hops >= 5);
  assert.equal(summary.avgLate, 0);
  assert.ok(summary.zone > 0.8, `zone share ${summary.zone}`);
  near(summary.top, top, 1);
});

test('Coach: rate-limited, specific tips grounded in the frames', () => {
  const c = new Coach();
  // a late hop
  c.frame({ groundBefore: true, groundAfter: false, jumped: true, hBefore: 400, hAfter: 400 }, [{ type: 'hop', late: 5, lost: 31.4, streak: 0 }]);
  const t1 = c.next();
  assert.equal(t1.id, 'late');
  assert.match(t1.text, /5 frames late: −31 ups/);
  // a new best right after: held back by the 2 s gap
  c.frame({ groundBefore: true, groundAfter: true, hBefore: 400, hAfter: 400 }, [{ type: 'best', speed: 512 }]);
  assert.equal(c.next(), null);
  for (let i = 0; i < 260; i++) c.frame({ groundBefore: false, groundAfter: false, hBefore: 0, hAfter: 0, fmove: 127, smove: 0 });
  assert.equal(c.next().id, 'best', '...shown once the gap is over');
  // the W-only jump is judged on landing: under 330 ups it's no mistake
  for (let i = 0; i < 300; i++) c.frame({ groundBefore: true, groundAfter: true, hBefore: 0, hAfter: 0 });
  c.frame({ groundBefore: false, groundAfter: true, hBefore: 0, hAfter: 0 }, [{ type: 'land' }]);
  assert.equal(c.next(), null, 'W alone under 330 ups is not a mistake');
  // too little turn: angle well under the ideal while strafing
  const z = idealZone(500);
  for (let i = 0; i < 60; i++) c.frame({ groundBefore: false, groundAfter: false, hBefore: 500, hAfter: 500.5, fmove: 127, smove: -127, angle: z.lo - 12, ideal: z.best, zone: z, inZone: false, yaw: i * 0.5, acc: {} });
  c.frame({ groundBefore: false, groundAfter: true, hBefore: 500, hAfter: 500 }, [{ type: 'land' }]);
  const t2 = c.next();
  assert.equal(t2.id, 'under');
  assert.match(t2.text, /Turn more: you're 1[23]° under/);
  // turning the wrong way: A held (rightmove < 0) while the yaw decreases
  for (let i = 0; i < 300; i++) c.frame({ groundBefore: true, groundAfter: true, hBefore: 0, hAfter: 0 });
  for (let i = 0; i < 60; i++) c.frame({ groundBefore: false, groundAfter: false, hBefore: 500, hAfter: 499, fmove: 127, smove: -127, angle: z.hi + 10, ideal: z.best, zone: z, inZone: false, yaw: 100 - i, acc: {} });
  c.frame({ groundBefore: false, groundAfter: true, hBefore: 500, hAfter: 500 }, [{ type: 'land' }]);
  assert.equal(c.next().id, 'mismatch');
  // holding jump in the air
  for (let i = 0; i < 300; i++) c.frame({ groundBefore: true, groundAfter: true, hBefore: 0, hAfter: 0 });
  for (let i = 0; i < 60; i++) c.frame({ groundBefore: false, groundAfter: false, hBefore: 400, hAfter: 400, fmove: 127, smove: -127, upEff: 127 });
  c.frame({ groundBefore: false, groundAfter: true, hBefore: 400, hAfter: 400 }, [{ type: 'land' }]);
  assert.match(c.next().text, /261 instead of 320/);
  // ProMode: W alone is air control
  const p = new Coach({ promode: true });
  for (let i = 0; i < 40; i++) p.frame({ groundBefore: false, groundAfter: false, hBefore: 400, hAfter: 400, fmove: 127, smove: 0 });
  p.frame({ groundBefore: false, groundAfter: true, hBefore: 400, hAfter: 400 }, [{ type: 'land' }]);
  assert.match(p.next().text, /air control/);
});

test('TutorialJudge passes the steps from the real numbers', () => {
  const sim = new LabSim({ world, autohop: true });
  const hop = new HopTracker(), tut = new TutorialJudge();
  const feed = (keys, yaw) => { const f = sim.step(keys, yaw); return tut.frame(f, hop.step(f)); };
  // 1. run
  for (let i = 0; i < 250 && tut.step === 0; i++) feed({ forward: true }, 0);
  assert.equal(tut.step, 1);
  // 2-4. the demo run strafes, stays in the zone and hops on landing
  const st = {};
  for (let i = 0; i < 125 * 12 && tut.step < 4; i++) { const d = demoInput(sim, st); feed(d.keys, d.yaw); }
  assert.equal(tut.step, 4);
  // 5. circle jump from a standstill
  for (let i = 0; i < 250; i++) feed({}, 0);
  const n = Math.round(0.35 / LAB_DT);
  for (let i = 0; i < n; i++) feed({ forward: true, right: true }, -120 * i / n);
  feed({ forward: true, right: true, jump: true }, -120);
  assert.ok(tut.done, 'circle jump passed');
  assert.equal(TUTORIAL.length, 5);
});
