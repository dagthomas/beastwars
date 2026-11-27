// The Movement Lab's maths (client/lab.js): what PM_Accelerate does with the
// velocity and the wish direction, the best angle between them for a speed,
// the "ideal zone", friction, hop timing, a run summary and the coach's
// rules. Everything mirrors shared/pmove.js (VQ3 and ProMode), so what the
// lab teaches is what the game does. No DOM, no three.js: unit-tested
// (test/labmath.test.js).
import {
  Pmove, createPlayerState, createUserCmd, ENTITYNUM_NONE, PMF_JUMP_HELD, PMF_TIME_KNOCKBACK,
  pm_accelerate, pm_airaccelerate, pm_friction, pm_stopspeed,
  cpm_pm_accelerate, cpm_pm_friction, cpm_pm_airstopaccelerate, cpm_pm_strafeaccelerate, cpm_pm_wishspeed,
  DEFAULT_SPEED,
} from './pmove.js';

export const LAB_MSEC = 8; // 125 fps, like the game
export const LAB_DT = LAB_MSEC / 1000;
const D2R = Math.PI / 180;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------------------------------------------------------------- vectors
// The wish direction PM_AirMove / PM_WalkMove builds on flat ground:
// forward * forwardmove + right * rightmove, normalized (AngleVectors at
// pitch 0: forward = (cos yaw, sin yaw), right = (sin yaw, -cos yaw)).
export function wishDir(yawDeg, fmove, smove) {
  if (!fmove && !smove) return null;
  const c = Math.cos(yawDeg * D2R), s = Math.sin(yawDeg * D2R);
  const x = c * fmove + s * smove, y = s * fmove - c * smove;
  const l = Math.hypot(x, y);
  return l ? [x / l, y / l] : null;
}

// Signed angle (degrees) from the velocity to the wish direction:
// positive = the wish direction is to the left (counter-clockwise).
export function signedAngle(vel, wish) {
  return Math.atan2(vel[0] * wish[1] - vel[1] * wish[0], vel[0] * wish[0] + vel[1] * wish[1]) / D2R;
}

// ---------------------------------------------------------------- PM_Accelerate's inputs
// PM_CmdScale × |wishvel|: the wishspeed of a usercmd. The jump key counts
// too: holding it in the air (upmove 127) with W+A gives 261, not 320.
export function cmdWishspeed(fmove, smove, upmove = 0, speed = DEFAULT_SPEED) {
  const max = Math.max(Math.abs(fmove), Math.abs(smove), Math.abs(upmove));
  if (!max || (!fmove && !smove)) return 0;
  const total = Math.sqrt(fmove * fmove + smove * smove + upmove * upmove);
  return (speed * max / (127 * total)) * Math.hypot(fmove, smove);
}
// wishspeed and accel for a frame, as Pmove picks them. fmove / smove /
// upmove are the usercmd's (upmove as PM_CmdScale sees it: on the ground a
// held jump key is cleared); velDotWish is DotProduct(velocity, wishdir)
// (ProMode brakes harder against your motion).
export function accelParams({ promode = false, ground = false, fmove = 0, smove = 0, upmove = 0, velDotWish = 1, speed = DEFAULT_SPEED, knockback = false, ducked = false } = {}) {
  let wishspeed = cmdWishspeed(fmove, smove, upmove, speed);
  if (ground) {
    if (ducked) wishspeed = Math.min(wishspeed, speed * 0.25);
    return { wishspeed, accel: knockback ? pm_airaccelerate : promode ? cpm_pm_accelerate : pm_accelerate, kind: 'ground' };
  }
  if (!promode) return { wishspeed, accel: pm_airaccelerate, kind: 'air' };
  if (!fmove && smove) return { wishspeed: Math.min(wishspeed, cpm_pm_wishspeed), accel: cpm_pm_strafeaccelerate, kind: 'cpm-strafe' };
  return { wishspeed, accel: velDotWish < 0 ? cpm_pm_airstopaccelerate : pm_airaccelerate, kind: fmove && !smove ? 'cpm-aircontrol' : 'air' };
}

// One PM_Accelerate on a horizontal velocity: the numbers the lab shows.
export function accelStep(vel, wish, wishspeed, accel, frametime = LAB_DT) {
  const currentspeed = vel[0] * wish[0] + vel[1] * wish[1];
  const addspeed = wishspeed - currentspeed;
  const accelspeed = accel * frametime * wishspeed;
  const added = addspeed <= 0 ? 0 : Math.min(accelspeed, addspeed);
  const nv = [vel[0] + added * wish[0], vel[1] + added * wish[1]];
  return { currentspeed, addspeed, accelspeed, added, vel: nv, gain: Math.hypot(nv[0], nv[1]) - Math.hypot(vel[0], vel[1]) };
}

// ---------------------------------------------------------------- the best angle
// Speed gained in one frame at `speed` with the wish direction `deg` off
// the velocity (smooth: no SnapVector rounding).
export function gainAt(speed, deg, { wishspeed = DEFAULT_SPEED, accel = pm_airaccelerate, frametime = LAB_DT } = {}) {
  const c = Math.cos(deg * D2R), s = Math.sin(deg * D2R);
  const add = clamp(wishspeed - speed * c, 0, accel * frametime * wishspeed);
  return Math.hypot(speed + add * c, add * s) - speed;
}
// The angle with the most gain: the projection v·cos θ sits exactly one
// accelspeed under the cap (any closer and addspeed clips the push, any
// further and the push points more sideways). Below wishspeed − accelspeed
// straight ahead is best.
export function idealAngle(speed, { wishspeed = DEFAULT_SPEED, accel = pm_airaccelerate, frametime = LAB_DT } = {}) {
  const a = accel * frametime * wishspeed;
  return speed > wishspeed - a ? Math.acos(clamp((wishspeed - a) / speed, -1, 1)) / D2R : 0;
}
// Under this angle the projection is already over the cap: no gain at all.
export function minAngle(speed, { wishspeed = DEFAULT_SPEED } = {}) {
  return speed > wishspeed ? Math.acos(clamp(wishspeed / speed, -1, 1)) / D2R : 0;
}
// Past this angle the full push no longer lengthens the velocity: |v + a·d| = |v|.
export function maxAngle(speed, { wishspeed = DEFAULT_SPEED, accel = pm_airaccelerate, frametime = LAB_DT } = {}) {
  const a = accel * frametime * wishspeed;
  return speed > 0 ? Math.acos(clamp(-a / (2 * speed), -1, 1)) / D2R : 180;
}
// The "green zone": angles that give at least `frac` of the best gain.
export function idealZone(speed, p = {}, frac = 0.7) {
  const best = idealAngle(speed, p);
  const top = gainAt(speed, best, p);
  const want = top * frac;
  const bisect = (lo, hi, rising) => {
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if ((gainAt(speed, mid, p) >= want) === rising) hi = mid; else lo = mid;
    }
    return (lo + hi) / 2;
  };
  const lo = best <= 0 ? 0 : bisect(minAngle(speed, p), best, true);
  const hi = bisect(best, 180, false);
  return { lo, hi, best, gain: top, min: minAngle(speed, p), max: maxAngle(speed, p) };
}

// ---------------------------------------------------------------- friction
// PM_Friction on the ground: drop = max(speed, stopspeed) × friction × frametime.
export function frictionDrop(speed, { promode = false, frametime = LAB_DT } = {}) {
  if (speed < 1) return speed;
  return Math.min(speed, Math.max(speed, pm_stopspeed) * (promode ? cpm_pm_friction : pm_friction) * frametime);
}

// ---------------------------------------------------------------- the lab's player
// A player on its own: usercmds built from held keys and view angles like
// client/game.js frame() (auto-hop included), run through the real Pmove
// at 125 fps. step() returns what the overlays and the coach read.
export class LabSim {
  constructor({ world, promode = false, autohop = false } = {}) {
    this.world = world;
    this.promode = promode;
    this.autohop = autohop;
    this.pads = []; // jump pads: { min, max, velocity }
    this.ps = createPlayerState();
    this.cmd = createUserCmd();
    this.reset();
  }

  reset(origin = [0, 0, 24.125], yaw = 0) {
    const ps = this.ps;
    ps.origin[0] = origin[0]; ps.origin[1] = origin[1]; ps.origin[2] = origin[2];
    ps.velocity[0] = ps.velocity[1] = ps.velocity[2] = 0;
    ps.pm_flags = 0; ps.pm_time = 0; ps.jumpTime = 0;
    ps.groundEntityNum = ENTITYNUM_NONE;
    ps.viewangles[1] = yaw;
    this.cmd.angles[1] = yaw;
    this.padTouch = false;
  }

  // keys: { forward, back, left, right, jump, crouch }, yaw / pitch in degrees
  step(keys, yaw, pitch = 0) {
    const ps = this.ps, cmd = this.cmd;
    cmd.forwardmove = (keys.forward ? 127 : 0) - (keys.back ? 127 : 0);
    cmd.rightmove = (keys.right ? 127 : 0) - (keys.left ? 127 : 0);
    cmd.upmove = keys.jump ? 127 : keys.crouch ? -127 : 0;
    cmd.buttons = 0;
    cmd.angles[0] = pitch; cmd.angles[1] = yaw; cmd.angles[2] = 0;
    cmd.serverTime = ps.commandTime + LAB_MSEC;
    ps.promode = this.promode;
    const groundBefore = ps.groundEntityNum !== ENTITYNUM_NONE;
    if (this.autohop && keys.jump && groundBefore) ps.pm_flags &= ~PMF_JUMP_HELD;
    const jumpHeld = !!(ps.pm_flags & PMF_JUMP_HELD);
    const ducked = !!(ps.pm_flags & 1); // PMF_DUCKED
    const knockback = !!(ps.pm_flags & PMF_TIME_KNOCKBACK);
    const velBefore = [ps.velocity[0], ps.velocity[1], ps.velocity[2]];
    const fmove = cmd.forwardmove, smove = cmd.rightmove;
    const events = Pmove({ ps, cmd, world: this.world });
    const jumped = events.some((e) => e.type === 'jump');
    // jump pads (like the menu's bots: a touch sets the velocity)
    let pad = null;
    if (this.pads.length) {
      const o = ps.origin;
      pad = this.pads.find((p) => o[0] + 15 > p.min[0] && o[0] - 15 < p.max[0] && o[1] + 15 > p.min[1] && o[1] - 15 < p.max[1] && o[2] + 32 > p.min[2] && o[2] - 24 < p.max[2]) || null;
      if (pad && !this.padTouch) { ps.velocity[0] = pad.velocity[0]; ps.velocity[1] = pad.velocity[1]; ps.velocity[2] = pad.velocity[2]; ps.groundEntityNum = ENTITYNUM_NONE; }
      this.padTouch = !!pad;
    }
    const groundAfter = ps.groundEntityNum !== ENTITYNUM_NONE;
    // the PM_Accelerate this frame ran (air after a jump, else where we stood)
    const ground = groundBefore && !jumped;
    const wish = wishDir(yaw, fmove, smove);
    const hv = [velBefore[0], velBefore[1]];
    const hBefore = Math.hypot(hv[0], hv[1]);
    const hAfter = Math.hypot(ps.velocity[0], ps.velocity[1]);
    let acc = null, ideal = null, zone = null, angle = null, params = null;
    // the upmove PM_CmdScale saw: on the ground a held (blocked) jump is cleared
    const upEff = ground && keys.jump ? 0 : keys.jump ? 127 : keys.crouch ? -127 : 0;
    if (wish) {
      params = accelParams({ promode: this.promode, ground, fmove, smove, upmove: upEff, velDotWish: hv[0] * wish[0] + hv[1] * wish[1], knockback, ducked });
      // on the ground friction runs first, then the push
      let v = hv;
      if (ground && !knockback) { const d = frictionDrop(hBefore, { promode: this.promode }); const k = hBefore > 0 ? (hBefore - d) / hBefore : 0; v = [hv[0] * k, hv[1] * k]; }
      acc = accelStep(v, wish, params.wishspeed, params.accel);
      zone = idealZone(hBefore, params);
      ideal = zone.best;
      if (hBefore > 1) angle = signedAngle(hv, wish);
    }
    return {
      groundBefore, groundAfter, jumped, jumpHeld, pad: !!pad, knockback,
      fmove, smove, upmove: keys.jump ? 127 : 0, upEff, yaw,
      velBefore, vel: [ps.velocity[0], ps.velocity[1], ps.velocity[2]], hBefore, hAfter,
      origin: [ps.origin[0], ps.origin[1], ps.origin[2]],
      wish, params, acc, zone, ideal, angle,
      inZone: zone && angle != null && !ground ? Math.abs(angle) >= zone.lo - 0.01 && Math.abs(angle) <= zone.hi + 0.01 : false,
      friction: ground && !knockback ? frictionDrop(hBefore, { promode: this.promode }) : 0,
    };
  }
}

// ---------------------------------------------------------------- hops
// Counts the ground frames between landing and the next jump (each one
// runs PM_Friction) and measures the jump. Feed it LabSim.step() frames.
export class HopTracker {
  constructor() { this.reset(); }
  reset() { this.air = false; this.groundFrames = 0; this.landSpeed = null; this.takeoffZ = 0; this.peakZ = 0; this.airFrames = 0; this.streak = 0; }
  step(f) {
    const out = [];
    if (f.groundBefore && f.jumped) {
      // a jump: on the landing frame (0 ground frames) friction never ran
      if (this.landSpeed != null && this.groundFrames <= 62) {
        const lost = Math.max(0, this.landSpeed - f.hBefore);
        this.streak = this.groundFrames === 0 ? this.streak + 1 : 0;
        out.push({ type: 'hop', late: this.groundFrames, lost, landSpeed: this.landSpeed, takeoff: f.hAfter, streak: this.streak });
      } else { this.streak = 0; out.push({ type: 'start', takeoff: f.hAfter }); }
      this.air = true; this.takeoffZ = f.origin[2]; this.peakZ = f.origin[2]; this.airFrames = 0; this.landSpeed = null; this.groundFrames = 0;
      return out;
    }
    if (!f.groundAfter) {
      if (!this.air) { this.air = true; this.takeoffZ = f.origin[2]; this.peakZ = f.origin[2]; this.airFrames = 0; this.landSpeed = null; }
      this.airFrames++;
      if (f.origin[2] > this.peakZ) this.peakZ = f.origin[2];
      return out;
    }
    if (this.air) {
      this.air = false;
      this.landSpeed = f.hAfter;
      this.groundFrames = 0;
      out.push({ type: 'land', speed: f.hAfter, height: this.peakZ - this.takeoffZ, airFrames: this.airFrames + 1 });
      return out;
    }
    if (f.groundBefore) {
      this.groundFrames++;
      if (this.groundFrames === 63) this.streak = 0;
    }
    return out;
  }
}

// ---------------------------------------------------------------- a run
// From the first jump until back on the ground for half a second: top
// speed, hop timing and the share of air frames spent in the green zone.
export class RunTracker {
  constructor() { this.run = null; this.last = null; }
  step(f, events) {
    for (const e of events) {
      if ((e.type === 'start' || e.type === 'hop') && !this.run) this.run = { frames: 0, top: f.hAfter, startSpeed: f.hBefore, hops: [], airFrames: 0, zoneFrames: 0, dist: 0, ground: 0 };
      if (e.type === 'hop' && this.run) this.run.hops.push(e.late);
    }
    const run = this.run;
    if (!run) return null;
    run.frames++;
    run.top = Math.max(run.top, f.hAfter);
    run.dist += f.hAfter * LAB_DT;
    if (!f.groundAfter && f.wish && !f.groundBefore) { run.airFrames++; if (f.inZone) run.zoneFrames++; }
    run.ground = f.groundAfter ? run.ground + 1 : 0;
    if (run.ground >= 63 || (f.groundAfter && f.hAfter < 30)) {
      this.run = null;
      if (run.hops.length < 2) return null; // just a jump, not a run
      const n = run.hops.length;
      const summary = {
        seconds: run.frames * LAB_DT, top: run.top, startSpeed: run.startSpeed, hops: n,
        avgLate: run.hops.reduce((a, b) => a + b, 0) / n,
        perfect: run.hops.filter((x) => x === 0).length / n,
        zone: run.airFrames ? run.zoneFrames / run.airFrames : 0,
        distance: run.dist,
      };
      this.last = summary;
      return summary;
    }
    return null;
  }
}

// ---------------------------------------------------------------- the coach
// Watches the frames and the hops and picks one short, specific tip at a
// time (rate-limited). Air frames are judged when you land, so the tips
// describe the jump you just made.
const TIP_GAP = 2.0; // seconds between tips
const REPEAT_GAP = 9; // the same tip again
export class Coach {
  constructor({ promode = false } = {}) {
    this.promode = promode;
    this.t = 0;
    this.lastTip = -99;
    this.said = new Map();
    this.queue = [];
    this.resetJump();
    this.groundRun = 0;
    this.heldJump = 0;
  }
  resetJump() { this.j = { frames: 0, upHeld: 0, strafe: 0, under: 0, over: 0, dev: 0, zone: 0, wOnly: 0, sideOnly: 0, none: 0, mismatch: 0, turnFrames: 0, lose: 0, start: null, end: null, maxSpeed: 0 }; this.prevYaw = null; }
  push(id, text, tone = 'info', prio = 1) {
    if (this.t - (this.said.get(id) ?? -99) < REPEAT_GAP) return;
    this.queue = this.queue.filter((q) => q.id !== id);
    this.queue.push({ id, text, tone, prio, at: this.t });
  }
  // f: a LabSim.step() frame, events: HopTracker events
  frame(f, events = []) {
    this.t += LAB_DT;
    if (!f.groundBefore && !f.groundAfter) this.airFrame(f);
    this.groundHabits(f);
    for (const e of events) this.hear(e);
  }
  // an air frame, counted towards the jump's verdict (judgeJump on landing)
  airFrame(f) {
    const j = this.j;
    j.frames++;
    if (j.start == null) j.start = f.hBefore;
    j.end = f.hAfter;
    j.maxSpeed = Math.max(j.maxSpeed, f.hAfter);
    if (f.upEff > 0 && (f.fmove || f.smove)) j.upHeld++;
    if (!f.fmove && !f.smove) j.none++;
    else if (f.fmove > 0 && !f.smove) j.wOnly++;
    else if (!f.fmove && f.smove) j.sideOnly++;
    if (f.smove && f.angle != null && f.hBefore > 280 && f.zone) this.strafeFrame(f);
    this.prevYaw = f.yaw;
  }
  // a strafing air frame: how far off the ideal angle, and which way the mouse turns
  strafeFrame(f) {
    const j = this.j;
    j.strafe++;
    const a = Math.abs(f.angle);
    if (f.inZone) j.zone++;
    else if (a < f.zone.lo) j.under++;
    else j.over++;
    j.dev += a - f.ideal;
    if (f.acc && f.hAfter < f.hBefore - 0.01) j.lose++;
    // the mouse should turn the way the strafe key pushes: A (rightmove
    // < 0) turns the wish direction left, so the view should turn left
    // (yaw increasing), D the other way
    if (this.prevYaw != null) {
      const dy = ((f.yaw - this.prevYaw + 540) % 360) - 180;
      if (Math.abs(dy) > 0.02) { j.turnFrames++; if (Math.sign(dy) === Math.sign(f.smove)) j.mismatch++; }
    }
  }
  // ground habits
  groundHabits(f) {
    if (f.groundBefore && f.groundAfter) {
      this.groundRun = f.fmove && f.hAfter > 300 ? this.groundRun + 1 : 0;
      if (this.groundRun === 250) this.push('cap', 'On the ground you top out at 320. Jump and strafe in the air to go faster', 'info', 1);
      this.heldJump = f.upmove && f.jumpHeld ? this.heldJump + 1 : 0;
      if (this.heldJump === 6) this.push('held', 'Let go of jump between hops: holding it won’t jump again (or turn on auto-hop in the lab panel)', 'warn', 3);
    } else { this.groundRun = 0; this.heldJump = 0; }
  }
  // a HopTracker event
  hear(e) {
    if (e.type === 'land') this.judgeJump();
    if (e.type === 'hop') {
      if (e.late >= 2) this.push('late', `Jumped ${e.late} frames late: −${Math.round(e.lost)} ups to friction`, e.late > 6 ? 'bad' : 'warn', 4);
      else if (e.streak >= 5 && e.streak % 5 === 0) this.push('streak', `${e.streak} perfect hops in a row: friction never touched you`, 'good', 2);
    }
    if (e.type === 'best') this.push('best', `Nice! New best: ${Math.round(e.speed)} ups`, 'good', 5);
  }
  judgeJump() {
    const j = this.j, P = this.promode;
    const pct = (n) => Math.round((n / Math.max(1, j.frames)) * 100);
    if (j.frames >= 20) {
      if (j.none > j.frames * 0.5) this.push('nokeys', 'No keys in the air = no acceleration: hold W+A or W+D and turn the mouse', 'warn', 3);
      else if (j.wOnly > j.frames * 0.5 && j.maxSpeed > 330) {
        this.push('wonly', P
          ? 'ProMode: W alone in the air is air control. It steers, but adds no speed: hold W+A or W+D to gain'
          : 'W alone in the air points the blue line where you look: over 320 that adds nothing. Hold A or D with it and turn', 'warn', 3);
      } else if (P && j.sideOnly > j.frames * 0.5 && j.maxSpeed > 330) {
        this.push('sideonly', 'ProMode: A or D alone turns hard (strafe accel 70, capped at 30 ups): great for corners. W+A / W+D builds speed', 'info', 2);
      } else if (j.upHeld > j.frames * 0.6 && j.maxSpeed > 300) {
        this.push('jumphold', 'Let go of jump in the air: PM_CmdScale counts the jump key, so W+A pushes with 261 instead of 320. Press it again just before you land', 'warn', 3);
      } else if (j.strafe >= 15) {
        const mean = j.dev / j.strafe;
        if (j.turnFrames >= 10 && j.mismatch > j.turnFrames * 0.6) this.push('mismatch', 'Turn the mouse the way you strafe: A with the mouse going left, D going right', 'bad', 4);
        else if (j.zone >= j.strafe * 0.7) this.push('zone', `Great angle: ${pct(j.zone)}% of that jump in the green zone`, 'good', 1);
        else if (j.under > j.over && mean < -3) this.push('under', `Turn more: you're ${Math.round(-mean)}° under the ideal angle`, 'warn', 3);
        else if (j.over > j.under && (j.lose > j.strafe * 0.3 || mean > 6)) this.push('over', `Too much turn: ${Math.round(mean)}° past the ideal${j.lose ? ', speed is dropping' : ''}`, 'warn', 3);
      }
    }
    this.resetJump();
  }
  // the tip to show now, if any (one every TIP_GAP seconds)
  next() {
    if (!this.queue.length || this.t - this.lastTip < TIP_GAP) return null;
    // the most important, then the newest; old ones go stale
    this.queue = this.queue.filter((q) => this.t - q.at < 4);
    if (!this.queue.length) return null;
    this.queue.sort((a, b) => b.prio - a.prio || b.at - a.at);
    const tip = this.queue.shift();
    this.lastTip = this.t;
    this.said.set(tip.id, this.t);
    return tip;
  }
}

// ---------------------------------------------------------------- the tutorial
// Five steps, each passed by the real numbers.
export const TUTORIAL = [
  { id: 'run', title: 'Run', text: 'Hold forward (W). On the ground you speed up to 320 ups and no further: that’s wishspeed, the cap PM_Accelerate works against.', goal: 'Run at 320 for half a second' },
  { id: 'strafe', title: 'Jump and strafe-turn', text: 'Jump, then hold W+A and turn the mouse left (or W+D and right). Watch the blue wish line lead the orange velocity: the gap is where the speed comes from.', goal: 'Gain 15 ups in one jump' },
  { id: 'zone', title: 'Stay in the green', text: 'The best angle grows with speed. Keep the blue line inside the green arc: too little turn adds nothing, too much pushes sideways.', goal: '1.5 s in the green zone' },
  { id: 'hop', title: 'Jump on landing', text: 'Press jump the moment you land, and let go once you’re up: on the landing frame friction never runs, and every ground frame after it takes 4.8% of your speed (VQ3).', goal: '3 hops within 1 frame, over 400 ups' },
  { id: 'circle', title: 'Circle jump', text: 'From a standstill: hold W+A (or W+D) and sweep the mouse about 90° over a third of a second, then jump out of the curve. The ground acceleration bends you past 320 before you leave the floor.', goal: 'Leave the ground at 360+ ups from a standstill' },
];
// tutorial progress: feed frames and hop events; returns true when the
// current step is passed
export class TutorialJudge {
  constructor() { this.step = 0; this.resetStep(); }
  resetStep() { this.capFrames = 0; this.zoneFrames = 0; this.jumpStart = null; this.goodHops = 0; this.still = 0; this.startT = null; this.t = 0; }
  frame(f, events = []) {
    this.t += LAB_DT;
    const id = TUTORIAL[this.step]?.id;
    if (!id) return false;
    let pass = false;
    if (id === 'run') {
      this.capFrames = f.groundAfter && f.hAfter >= 317 ? this.capFrames + 1 : 0;
      pass = this.capFrames >= 62;
    } else if (id === 'strafe') {
      for (const e of events) if (e.type === 'start' || e.type === 'hop') this.jumpStart = e.takeoff;
      if (this.jumpStart != null && !f.groundAfter && f.hAfter - this.jumpStart >= 15) pass = true;
      if (f.groundAfter && !f.jumped) this.jumpStart = null;
    } else if (id === 'zone') {
      if (f.inZone && f.hBefore > 300) this.zoneFrames++;
      pass = this.zoneFrames >= 188;
    } else if (id === 'hop') {
      for (const e of events) if (e.type === 'hop') this.goodHops = e.late <= 1 && e.takeoff >= 400 ? this.goodHops + 1 : 0;
      pass = this.goodHops >= 3;
    } else if (id === 'circle') {
      // a standstill (half a second under 30 ups), then the circle jump
      if (f.groundAfter && f.hAfter < 30) { this.still++; this.startT = null; } else { if (this.still >= 62 && this.startT == null) this.startT = this.t; this.still = 0; }
      for (const e of events) {
        if (e.type !== 'start' && e.type !== 'hop') continue;
        if (this.startT != null && this.t - this.startT < 2.5 && e.takeoff >= 360) pass = true;
        this.startT = null;
      }
    }
    if (pass) { this.step++; this.resetStep(); }
    return pass;
  }
  get done() { return this.step >= TUTORIAL.length; }
}

// How fast the demo's "hand" can turn the view: a quick but human flick of
// the mouse (deg/s), and how hard it can speed up or slow down a turn
// (deg/s^2). It steers toward the ideal yaw like a hand would, never
// snapping there in one frame.
export const DEMO_TURN_MAX = 300;
const DEMO_TURN_ACCEL = 2400;

// A demo strafe-jumper (the explainer's script): forward + strafe toward
// `side`, the wish direction aimed at the ideal angle off the velocity,
// the view turned there at a human hand's pace (DEMO_TURN_*).
// Returns { keys, yaw } for LabSim.step().
export function demoInput(sim, st) {
  const ps = sim.ps;
  const ground = ps.groundEntityNum !== ENTITYNUM_NONE;
  const vx = ps.velocity[0], vy = ps.velocity[1], v = Math.hypot(vx, vy);
  st.side ??= 1; st.jumps ??= 0; st.was ??= true; st.yaw ??= ps.viewangles[1];
  if (ground && !st.was) { st.jumps++; if (st.jumps % 2 === 0) st.side = -st.side; }
  st.was = ground;
  if (v < 300) {
    // build up: run along the current heading, jump at the cap
    return { keys: { forward: true }, yaw: st.yaw };
  }
  const velYaw = Math.atan2(vy, vx) / D2R;
  const theta = Math.max(idealAngle(v) * 1.05, ground ? 18 : 0);
  const wishYaw = velYaw + st.side * theta;
  const target = wishYaw - st.side * 45;
  // turn toward it: keep up with the target's own sweep (the velocity
  // turning as it gains), plus a correction for how far off the view is,
  // within the hand's top speed and acceleration. (A side switch is a jump
  // in the target, not a sweep: the correction swings the view over.)
  st.turn ??= 0; st.target ??= target; st.sweep ??= 0;
  const step = ((target - st.target) % 360 + 540) % 360 - 180;
  if (Math.abs(step) < 5) st.sweep += (step / LAB_DT - st.sweep) * 0.2;
  st.target = target;
  const off = ((target - st.yaw) % 360 + 540) % 360 - 180;
  const want = Math.max(-DEMO_TURN_MAX, Math.min(DEMO_TURN_MAX, st.sweep + off * 12));
  const dw = DEMO_TURN_ACCEL * LAB_DT;
  st.turn += Math.max(-dw, Math.min(dw, want - st.turn));
  st.yaw += st.turn * LAB_DT;
  return { keys: { forward: true, left: st.side > 0, right: st.side < 0, jump: ground }, yaw: st.yaw };
}
