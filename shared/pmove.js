// Player movement, a faithful port of Quake 3's bg_pmove.c + bg_slidemove.c.
//
// The frame-rate dependent behaviour of Q3 comes from two things preserved
// here: the movement step length is the (integer millisecond) client frame
// time, and the velocity is snapped to integers at the end of every frame
// (trap_SnapVector). At 125 fps (8 ms) the 6.4 u/s gravity step rounds down to
// 6, so you jump higher and further — the famous "125 fps" jump.
//
// Ported from the Quake III Arena source code, Copyright (C) 1999-2005 Id
// Software, Inc., and changed for Beastwars. GPL-2.0-or-later: see LICENSE
// and NOTICE.md.

export const PM_NORMAL = 0;
export const PM_SPECTATOR = 2;
export const PM_DEAD = 3;
export const PM_FREEZE = 4;

export const PMF_DUCKED = 1;
export const PMF_JUMP_HELD = 2;
const PMF_BACKWARDS_JUMP = 8;
const PMF_BACKWARDS_RUN = 16;
const PMF_TIME_LAND = 32;
export const PMF_TIME_KNOCKBACK = 64;
const PMF_TIME_WATERJUMP = 256;
export const PMF_RESPAWNED = 512;
const PMF_ALL_TIMES = PMF_TIME_WATERJUMP | PMF_TIME_LAND | PMF_TIME_KNOCKBACK;

export const BUTTON_ATTACK = 1;
// brush flag set by the BSP converter for SURF_NODAMAGE faces (bounce pads)
const CONTENTS_NODAMAGE = 0x40000000;
const CONTENTS_SOLID = 1;
const CONTENTS_PLAYERCLIP = 0x10000;

export const ENTITYNUM_NONE = -2;
const ENTITYNUM_WORLD = -1;

const MINS_Z = -24;
const DEFAULT_VIEWHEIGHT = 26;
const CROUCH_VIEWHEIGHT = 12;
const DEAD_VIEWHEIGHT = -16;
export const PLAYER_MINS = [-15, -15, MINS_Z];
export const PLAYER_MAXS = [15, 15, 32];

const STEPSIZE = 18;
const JUMP_VELOCITY = 270;
const OVERCLIP = 1.001;
const MIN_WALK_NORMAL = 0.7;
const MAX_CLIP_PLANES = 5;

export const pm_stopspeed = 100;
const pm_duckScale = 0.25;
export const pm_accelerate = 10;
export const pm_airaccelerate = 1;
export const pm_friction = 6;
const pm_spectatorfriction = 5;
const pm_flyaccelerate = 8;
const pm_flightfriction = 3;
const pm_wateraccelerate = 4;
const pm_waterfriction = 1;
const pm_swimScale = 0.5;
// ProMode (CPM) movement, as in CPMA / OpenArena's g_promode: air control
// when holding only forward or back, fast turning when holding only a
// strafe key, harder braking in the air, snappier ground movement, ramp
// jumps and double jumps. Used when ps.promode is set.
const cpm_pm_aircontrol = 150;
export const cpm_pm_strafeaccelerate = 70;
export const cpm_pm_wishspeed = 30;
export const cpm_pm_airstopaccelerate = 2.5;
export const cpm_pm_accelerate = 15;
export const cpm_pm_friction = 8;
const cpm_pm_jump_z = 100; // extra lift for a jump within CPM_DJUMP_TIME of the last
const CPM_DJUMP_TIME = 400;
export const CONTENTS_LAVA = 8;
export const CONTENTS_SLIME = 16;
const CONTENTS_WATER = 32;
export const MASK_WATER = CONTENTS_WATER | CONTENTS_LAVA | CONTENTS_SLIME;
const DEFAULT_GRAVITY = 800;
export const DEFAULT_SPEED = 320;

// ---------------------------------------------------------------- vectors

const DotProduct = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const VectorLength = (v) => Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
function VectorNormalize(v) {
  const len = VectorLength(v);
  if (len) { const il = 1 / len; v[0] *= il; v[1] *= il; v[2] *= il; }
  return len;
}
function VectorNormalize2(v, out) {
  const len = VectorLength(v);
  if (len) { const il = 1 / len; out[0] = v[0] * il; out[1] = v[1] * il; out[2] = v[2] * il; }
  else { out[0] = out[1] = out[2] = 0; }
  return len;
}
function CrossProduct(a, b, out) {
  out[0] = a[1] * b[2] - a[2] * b[1];
  out[1] = a[2] * b[0] - a[0] * b[2];
  out[2] = a[0] * b[1] - a[1] * b[0];
}
const copy3 = (dst, src) => { dst[0] = src[0]; dst[1] = src[1]; dst[2] = src[2]; };
const v3 = () => new Float32Array(3);

// x86 fistp in round-to-nearest-even mode, as used by trap_SnapVector.
function rint(x) {
  const r = Math.round(x);
  if (Math.abs(x % 1) === 0.5 && r % 2 !== 0) return r - 1;
  return r;
}
function SnapVector(v) { v[0] = rint(v[0]); v[1] = rint(v[1]); v[2] = rint(v[2]); }

export function AngleVectors(angles, forward, right, up) {
  let angle = angles[1] * (Math.PI * 2 / 360);
  const sy = Math.sin(angle), cy = Math.cos(angle);
  angle = angles[0] * (Math.PI * 2 / 360);
  const sp = Math.sin(angle), cp = Math.cos(angle);
  angle = angles[2] * (Math.PI * 2 / 360);
  const sr = Math.sin(angle), cr = Math.cos(angle);
  if (forward) { forward[0] = cp * cy; forward[1] = cp * sy; forward[2] = -sp; }
  if (right) {
    right[0] = -1 * sr * sp * cy + -1 * cr * -sy;
    right[1] = -1 * sr * sp * sy + -1 * cr * cy;
    right[2] = -1 * sr * cp;
  }
  if (up) {
    up[0] = cr * sp * cy + -sr * -sy;
    up[1] = cr * sp * sy + -sr * cy;
    up[2] = cr * cp;
  }
}

function PM_ClipVelocity(inv, normal, out, overbounce) {
  let backoff = DotProduct(inv, normal);
  if (backoff < 0) backoff *= overbounce;
  else backoff /= overbounce;
  out[0] = inv[0] - normal[0] * backoff;
  out[1] = inv[1] - normal[1] * backoff;
  out[2] = inv[2] - normal[2] * backoff;
}

// clip a velocity to a plane but keep its speed (so it isn't slowed going up or down a slope)
function clipKeepSpeed(v, normal) {
  const vel = VectorLength(v);
  PM_ClipVelocity(v, normal, v, OVERCLIP);
  VectorNormalize(v);
  v[0] *= vel; v[1] *= vel; v[2] *= vel;
}

// ---------------------------------------------------------------- state

export function createPlayerState() {
  return {
    origin: v3(),
    velocity: v3(),
    viewangles: [0, 0, 0],
    pm_type: PM_NORMAL,
    pm_flags: 0,
    pm_time: 0,
    gravity: DEFAULT_GRAVITY,
    speed: DEFAULT_SPEED,
    groundEntityNum: ENTITYNUM_NONE,
    groundMover: -1, // the gameplay mover (map.movers index) stood on, when on the ground (shared/movers.js)
    mins: [...PLAYER_MINS],
    maxs: [...PLAYER_MAXS],
    viewheight: DEFAULT_VIEWHEIGHT,
    commandTime: 0,
    health: 100,
    waterlevel: 0, // 0 dry, 1 feet, 2 waist, 3 head under
    watertype: 0,
    promode: false, // CPM movement
    jumpTime: 0, // ms left in which a jump is a double jump (ProMode)
  };
}

export function createUserCmd() {
  return { serverTime: 0, angles: [0, 0, 0], forwardmove: 0, rightmove: 0, upmove: 0, buttons: 0 };
}

// ---------------------------------------------------------------- pmove

// Pmove locals (pml)
function newPml() {
  return {
    forward: v3(), right: v3(), up: v3(),
    frametime: 0, msec: 0,
    walking: false, groundPlane: false,
    groundTrace: null,
    impactSpeed: 0,
    previous_origin: v3(), previous_velocity: v3(),
  };
}

class PM {
  constructor(pm) {
    this.ps = pm.ps;
    this.cmd = pm.cmd;
    this.world = pm.world;
    this.pml = newPml();
    this.events = pm.events;
    this.bodies = pm.bodies || null;
  }

  // the world, and the other players' boxes (pm.bodies: Q3's CONTENTS_BODY,
  // which players don't walk through)
  trace(start, end, mins, maxs) {
    return this.bodies ? this.world.trace(start, end, mins, maxs, this.bodies, -1) : this.world.trace(start, end, mins, maxs);
  }

  pointContents(p) { return this.world.pointContents ? this.world.pointContents(p) : 0; }

  // ------------------------------------------------ PM_SetWaterLevel
  // feet, waist and eyes in liquid: waterlevel 1, 2, 3
  setWaterLevel() {
    const ps = this.ps;
    ps.waterlevel = 0;
    ps.watertype = 0;
    const point = [ps.origin[0], ps.origin[1], ps.origin[2] + MINS_Z + 1];
    let cont = this.pointContents(point);
    if (cont & MASK_WATER) {
      const sample2 = ps.viewheight - MINS_Z;
      const sample1 = sample2 / 2;
      ps.watertype = cont;
      ps.waterlevel = 1;
      point[2] = ps.origin[2] + MINS_Z + sample1;
      cont = this.pointContents(point);
      if (cont & MASK_WATER) {
        ps.waterlevel = 2;
        point[2] = ps.origin[2] + MINS_Z + sample2;
        cont = this.pointContents(point);
        if (cont & MASK_WATER) ps.waterlevel = 3;
      }
    }
  }

  // ------------------------------------------------ PM_CheckWaterJump
  // swimming into a ledge at the surface: pop up out of the water
  checkWaterJump() {
    const ps = this.ps, pml = this.pml;
    if (ps.pm_time) return false;
    if (ps.waterlevel !== 2) return false;
    const flat = [pml.forward[0], pml.forward[1], 0];
    VectorNormalize(flat);
    const spot = [ps.origin[0] + flat[0] * 30, ps.origin[1] + flat[1] * 30, ps.origin[2] + 4];
    if (!(this.pointContents(spot) & CONTENTS_SOLID)) return false;
    spot[2] += 16;
    if (this.pointContents(spot) & (CONTENTS_SOLID | CONTENTS_PLAYERCLIP)) return false;
    // jump out of water
    ps.velocity[0] = pml.forward[0] * 200;
    ps.velocity[1] = pml.forward[1] * 200;
    ps.velocity[2] = 350;
    ps.pm_flags |= PMF_TIME_WATERJUMP;
    ps.pm_time = 2000;
    return true;
  }

  // ------------------------------------------------ PM_WaterJumpMove
  waterJumpMove() {
    const ps = this.ps;
    this.stepSlideMove(true);
    ps.velocity[2] -= ps.gravity * this.pml.frametime;
    if (ps.velocity[2] < 0) {
      // cancel as soon as we are falling down again
      ps.pm_flags &= ~PMF_ALL_TIMES;
      ps.pm_time = 0;
    }
  }

  // ------------------------------------------------ PM_WaterMove
  waterMove() {
    const ps = this.ps, pml = this.pml, cmd = this.cmd;
    if (this.checkWaterJump()) { this.waterJumpMove(); return; }
    this.friction();
    const scale = this.cmdScale(cmd);
    const wishvel = [0, 0, 0];
    if (!scale) wishvel[2] = -60; // sink towards bottom
    else this.swimWish(wishvel, scale);
    const wishdir = [...wishvel];
    let wishspeed = VectorNormalize(wishdir);
    if (wishspeed > ps.speed * pm_swimScale) wishspeed = ps.speed * pm_swimScale;
    this.accelerate(wishdir, wishspeed, pm_wateraccelerate);
    // make sure we can go up slopes easily under water
    if (pml.groundPlane && DotProduct(ps.velocity, pml.groundTrace.normal) < 0) clipKeepSpeed(ps.velocity, pml.groundTrace.normal);
    this.slideMove(false);
  }

  // swimming and flight: the view's own forward and right (pitch included), upmove straight up
  swimWish(wishvel, scale) {
    const pml = this.pml, cmd = this.cmd;
    for (let i = 0; i < 3; i++) wishvel[i] = scale * pml.forward[i] * cmd.forwardmove + scale * pml.right[i] * cmd.rightmove;
    wishvel[2] += scale * cmd.upmove;
  }

  event(name, data) { this.events.push(data ? { type: name, ...data } : { type: name }); }

  // ------------------------------------------------ PM_Friction
  friction() {
    const ps = this.ps, pml = this.pml;
    const vel = ps.velocity;
    const vec = [vel[0], vel[1], vel[2]];
    if (pml.walking) vec[2] = 0; // ignore slope movement

    const speed = VectorLength(vec);
    if (speed < 1) {
      vel[0] = 0; vel[1] = 0; // allow sinking underwater
      return;
    }

    let drop = 0;
    // apply ground friction (not while swimming)
    if (ps.waterlevel <= 1 && pml.walking && !(ps.pm_flags & PMF_TIME_KNOCKBACK)) {
      const control = speed < pm_stopspeed ? pm_stopspeed : speed;
      drop += control * (ps.promode ? cpm_pm_friction : pm_friction) * pml.frametime;
    }
    // apply water friction even if just wading
    if (ps.waterlevel) drop += speed * pm_waterfriction * ps.waterlevel * pml.frametime;
    // apply flying friction (flight powerup)
    if (ps.flight) drop += speed * pm_flightfriction * pml.frametime;
    if (ps.pm_type === PM_SPECTATOR) drop += speed * pm_spectatorfriction * pml.frametime;

    let newspeed = speed - drop;
    if (newspeed < 0) newspeed = 0;
    newspeed /= speed;
    vel[0] *= newspeed; vel[1] *= newspeed; vel[2] *= newspeed;
  }

  // ------------------------------------------------ PM_Accelerate
  accelerate(wishdir, wishspeed, accel) {
    const ps = this.ps;
    const currentspeed = DotProduct(ps.velocity, wishdir);
    const addspeed = wishspeed - currentspeed;
    if (addspeed <= 0) return;
    let accelspeed = accel * this.pml.frametime * wishspeed;
    if (accelspeed > addspeed) accelspeed = addspeed;
    ps.velocity[0] += accelspeed * wishdir[0];
    ps.velocity[1] += accelspeed * wishdir[1];
    ps.velocity[2] += accelspeed * wishdir[2];
  }

  // ------------------------------------------------ PM_CmdScale
  cmdScale(cmd) {
    let max = Math.abs(cmd.forwardmove);
    if (Math.abs(cmd.rightmove) > max) max = Math.abs(cmd.rightmove);
    if (Math.abs(cmd.upmove) > max) max = Math.abs(cmd.upmove);
    if (!max) return 0;
    const total = Math.sqrt(cmd.forwardmove * cmd.forwardmove +
      cmd.rightmove * cmd.rightmove + cmd.upmove * cmd.upmove);
    return this.ps.speed * max / (127.0 * total);
  }

  // ------------------------------------------------ PM_CheckJump
  checkJump() {
    const ps = this.ps, pml = this.pml;
    if (ps.pm_flags & PMF_RESPAWNED) return false; // don't allow jump until all buttons are up
    if (this.cmd.upmove < 10) return false; // not holding jump
    // must wait for jump to be released
    if (ps.pm_flags & PMF_JUMP_HELD) {
      this.cmd.upmove = 0; // clear upmove so cmdscale doesn't lower running speed
      return false;
    }
    pml.groundPlane = false; // jumping away
    pml.walking = false;
    ps.pm_flags |= PMF_JUMP_HELD;
    ps.groundEntityNum = ENTITYNUM_NONE;
    if (ps.promode) {
      // ramp jump: running up a slope keeps its climb; a jump soon after
      // the last one (stairs, crates) gets the double-jump lift
      ps.velocity[2] = Math.max(0, ps.velocity[2]) + JUMP_VELOCITY;
      if (ps.jumpTime > 0) ps.velocity[2] += cpm_pm_jump_z;
      ps.jumpTime = CPM_DJUMP_TIME;
    } else ps.velocity[2] = JUMP_VELOCITY;
    this.event('jump');
    if (this.cmd.forwardmove >= 0) ps.pm_flags &= ~PMF_BACKWARDS_JUMP;
    else ps.pm_flags |= PMF_BACKWARDS_JUMP;
    return true;
  }

  // ------------------------------------------------ PM_SlideMove
  slideMove(gravity) {
    const ps = this.ps, pml = this.pml;
    const numbumps = 4;
    const planes = [];
    const primal_velocity = [ps.velocity[0], ps.velocity[1], ps.velocity[2]];
    const endVelocity = [0, 0, 0];
    const clipVelocity = [0, 0, 0];
    const endClipVelocity = [0, 0, 0];
    const dir = [0, 0, 0];
    const end = [0, 0, 0];

    if (gravity) {
      copy3(endVelocity, ps.velocity);
      endVelocity[2] -= ps.gravity * pml.frametime;
      ps.velocity[2] = (ps.velocity[2] + endVelocity[2]) * 0.5;
      primal_velocity[2] = endVelocity[2];
      if (pml.groundPlane) {
        // slide along the ground plane
        PM_ClipVelocity(ps.velocity, pml.groundTrace.normal, ps.velocity, OVERCLIP);
      }
    }

    let time_left = pml.frametime;

    // never turn against the ground plane
    if (pml.groundPlane) planes.push([...pml.groundTrace.normal]);
    // never turn against original velocity
    const vn = [0, 0, 0];
    VectorNormalize2(ps.velocity, vn);
    planes.push(vn);

    let bumpcount;
    for (bumpcount = 0; bumpcount < numbumps; bumpcount++) {
      // calculate position we are trying to move to
      end[0] = ps.origin[0] + ps.velocity[0] * time_left;
      end[1] = ps.origin[1] + ps.velocity[1] * time_left;
      end[2] = ps.origin[2] + ps.velocity[2] * time_left;

      // see if we can make it there
      const trace = this.trace(ps.origin, end, ps.mins, ps.maxs);

      if (trace.allsolid) {
        // entity is completely trapped in another solid
        ps.velocity[2] = 0; // don't build up falling damage, but allow sideways acceleration
        return true;
      }

      if (trace.fraction > 0) {
        // actually covered some distance
        copy3(ps.origin, trace.endpos);
      }

      if (trace.fraction === 1) break; // moved the entire distance

      time_left -= time_left * trace.fraction;

      if (planes.length >= MAX_CLIP_PLANES) {
        // this shouldn't really happen
        ps.velocity[0] = ps.velocity[1] = ps.velocity[2] = 0;
        return true;
      }

      // if this is the same plane we hit before, nudge velocity
      // out along it, which fixes some epsilon issues with
      // non-axial planes
      let i;
      for (i = 0; i < planes.length; i++) {
        if (DotProduct(trace.normal, planes[i]) > 0.99) {
          ps.velocity[0] += trace.normal[0];
          ps.velocity[1] += trace.normal[1];
          ps.velocity[2] += trace.normal[2];
          break;
        }
      }
      if (i < planes.length) continue;
      planes.push([...trace.normal]);

      // modify velocity so it parallels all of the clip planes
      const numplanes = planes.length;
      for (i = 0; i < numplanes; i++) {
        const into = DotProduct(ps.velocity, planes[i]);
        if (into >= 0.1) continue; // move doesn't interact with the plane

        // see how hard we are hitting things
        if (-into > pml.impactSpeed) pml.impactSpeed = -into;

        // slide along the plane
        PM_ClipVelocity(ps.velocity, planes[i], clipVelocity, OVERCLIP);
        // slide along the plane
        PM_ClipVelocity(endVelocity, planes[i], endClipVelocity, OVERCLIP);

        // see if there is a second plane that the new move enters
        for (let j = 0; j < numplanes; j++) {
          if (j === i) continue;
          if (DotProduct(clipVelocity, planes[j]) >= 0.1) continue; // move doesn't interact

          // try clipping the move to the plane
          PM_ClipVelocity(clipVelocity, planes[j], clipVelocity, OVERCLIP);
          PM_ClipVelocity(endClipVelocity, planes[j], endClipVelocity, OVERCLIP);

          // see if it goes back into the first clip plane
          if (DotProduct(clipVelocity, planes[i]) >= 0) continue;

          // slide the original velocity along the crease
          CrossProduct(planes[i], planes[j], dir);
          VectorNormalize(dir);
          let d = DotProduct(dir, ps.velocity);
          clipVelocity[0] = dir[0] * d; clipVelocity[1] = dir[1] * d; clipVelocity[2] = dir[2] * d;

          CrossProduct(planes[i], planes[j], dir);
          VectorNormalize(dir);
          d = DotProduct(dir, endVelocity);
          endClipVelocity[0] = dir[0] * d; endClipVelocity[1] = dir[1] * d; endClipVelocity[2] = dir[2] * d;

          // see if there is a third plane the the new move enters
          for (let k = 0; k < numplanes; k++) {
            if (k === i || k === j) continue;
            if (DotProduct(clipVelocity, planes[k]) >= 0.1) continue;
            // stop dead at a triple plane interaction
            ps.velocity[0] = ps.velocity[1] = ps.velocity[2] = 0;
            return true;
          }
        }

        // if we have fixed all interactions, try another move
        copy3(ps.velocity, clipVelocity);
        copy3(endVelocity, endClipVelocity);
        break;
      }
    }

    if (gravity) copy3(ps.velocity, endVelocity);

    // don't change velocity if in a timer (FIXME: is this correct?)
    if (ps.pm_time) {
      ps.velocity[0] = primal_velocity[0];
      ps.velocity[1] = primal_velocity[1];
      ps.velocity[2] = primal_velocity[2];
    }

    return bumpcount !== 0;
  }

  // ------------------------------------------------ PM_StepSlideMove
  stepSlideMove(gravity) {
    const ps = this.ps;
    const start_o = [ps.origin[0], ps.origin[1], ps.origin[2]];
    const start_v = [ps.velocity[0], ps.velocity[1], ps.velocity[2]];

    if (!this.slideMove(gravity)) return; // we got exactly where we wanted to go first try

    const down = [start_o[0], start_o[1], start_o[2] - STEPSIZE];
    let trace = this.trace(start_o, down, ps.mins, ps.maxs);
    // never step up when you still have up velocity
    if (ps.velocity[2] > 0 && (trace.fraction === 1.0 || trace.normal[2] < 0.7)) return;

    const up = [start_o[0], start_o[1], start_o[2] + STEPSIZE];

    // test the player position if they were a stepheight higher
    trace = this.trace(start_o, up, ps.mins, ps.maxs);
    if (trace.allsolid) return; // can't step up

    const stepSize = trace.endpos[2] - start_o[2];
    // try slidemove from this position
    copy3(ps.origin, trace.endpos);
    copy3(ps.velocity, start_v);

    this.slideMove(gravity);

    // push down the final amount
    const down2 = [ps.origin[0], ps.origin[1], ps.origin[2] - stepSize];
    trace = this.trace(ps.origin, down2, ps.mins, ps.maxs);
    if (!trace.allsolid) copy3(ps.origin, trace.endpos);
    if (trace.fraction < 1.0) PM_ClipVelocity(ps.velocity, trace.normal, ps.velocity, OVERCLIP);

    const delta = ps.origin[2] - start_o[2];
    if (delta > 2) this.event('step', { delta });
  }

  // ------------------------------------------------ PM_WalkMove
  walkMove() {
    const ps = this.ps, pml = this.pml;

    if (ps.waterlevel > 2 && DotProduct(pml.forward, pml.groundTrace.normal) > 0) {
      // begin swimming
      this.waterMove();
      return;
    }

    if (this.checkJump()) {
      // jumped away
      if (ps.waterlevel > 1) this.waterMove();
      else this.airMove();
      return;
    }

    this.friction();

    const fmove = this.cmd.forwardmove;
    const smove = this.cmd.rightmove;
    const scale = this.cmdScale(this.cmd);

    // project moves down to flat plane
    pml.forward[2] = 0;
    pml.right[2] = 0;

    // project the forward and right directions onto the ground plane
    PM_ClipVelocity(pml.forward, pml.groundTrace.normal, pml.forward, OVERCLIP);
    PM_ClipVelocity(pml.right, pml.groundTrace.normal, pml.right, OVERCLIP);
    VectorNormalize(pml.forward);
    VectorNormalize(pml.right);

    const wishdir = [0, 0, 0];
    for (let i = 0; i < 3; i++) wishdir[i] = pml.forward[i] * fmove + pml.right[i] * smove;
    let wishspeed = VectorNormalize(wishdir);
    wishspeed *= scale;

    // clamp the speed lower if ducking
    if (ps.pm_flags & PMF_DUCKED) {
      if (wishspeed > ps.speed * pm_duckScale) wishspeed = ps.speed * pm_duckScale;
    }

    // clamp the speed lower if wading or walking on the bottom
    if (ps.waterlevel) {
      const waterScale = 1 - (1 - pm_swimScale) * (ps.waterlevel / 3);
      if (wishspeed > ps.speed * waterScale) wishspeed = ps.speed * waterScale;
    }

    // when a player gets hit, they temporarily lose full control
    const accelerate = (ps.pm_flags & PMF_TIME_KNOCKBACK) ? pm_airaccelerate : ps.promode ? cpm_pm_accelerate : pm_accelerate;
    this.accelerate(wishdir, wishspeed, accelerate);

    if (ps.pm_flags & PMF_TIME_KNOCKBACK) ps.velocity[2] -= ps.gravity * pml.frametime;

    // slide along the ground plane, without losing speed going up or down a slope
    clipKeepSpeed(ps.velocity, pml.groundTrace.normal);

    // don't do anything if standing still
    if (!ps.velocity[0] && !ps.velocity[1]) return;

    this.stepSlideMove(false);
  }

  // ------------------------------------------------ PM_AirMove
  airMove() {
    const ps = this.ps, pml = this.pml;
    this.friction();

    const fmove = this.cmd.forwardmove;
    const smove = this.cmd.rightmove;
    const scale = this.cmdScale(this.cmd);

    // project moves down to flat plane
    pml.forward[2] = 0;
    pml.right[2] = 0;
    VectorNormalize(pml.forward);
    VectorNormalize(pml.right);

    const wishdir = [0, 0, 0];
    for (let i = 0; i < 2; i++) wishdir[i] = pml.forward[i] * fmove + pml.right[i] * smove;
    wishdir[2] = 0;
    let wishspeed = VectorNormalize(wishdir);
    wishspeed *= scale;

    if (ps.promode) {
      // CPM: brake hard against your motion, turn fast on a strafe key
      // alone, steer with forward / back alone (air control)
      const wishspeed2 = wishspeed;
      let accel = DotProduct(ps.velocity, wishdir) < 0 ? cpm_pm_airstopaccelerate : pm_airaccelerate;
      if (!fmove && smove) {
        if (wishspeed > cpm_pm_wishspeed) wishspeed = cpm_pm_wishspeed;
        accel = cpm_pm_strafeaccelerate;
      }
      this.accelerate(wishdir, wishspeed, accel);
      if (fmove && !smove) this.airControl(wishdir, wishspeed2);
    } else {
      // not on ground, so little effect on velocity
      this.accelerate(wishdir, wishspeed, pm_airaccelerate);
    }

    // we may have a ground plane that is very steep, even
    // though we don't have a groundentity
    // slide along the steep plane
    if (pml.groundPlane) PM_ClipVelocity(ps.velocity, pml.groundTrace.normal, ps.velocity, OVERCLIP);

    this.stepSlideMove(true);
  }

  // ------------------------------------------------ CPM_PM_Aircontrol
  // bend the horizontal velocity towards where you look, keeping its speed
  airControl(wishdir, wishspeed) {
    const ps = this.ps, v = ps.velocity;
    if (!wishspeed) return;
    const zspeed = v[2];
    v[2] = 0;
    const speed = VectorNormalize(v);
    const dot = DotProduct(v, wishdir);
    const k = 32 * cpm_pm_aircontrol * dot * dot * this.pml.frametime;
    if (dot > 0) { // no turning while slowing down
      v[0] = v[0] * speed + wishdir[0] * k;
      v[1] = v[1] * speed + wishdir[1] * k;
      VectorNormalize(v);
    }
    v[0] *= speed; v[1] *= speed;
    v[2] = zspeed;
  }

  // ------------------------------------------------ PM_FlyMove (spectator)
  flyMove() {
    const ps = this.ps, pml = this.pml;
    this.friction();
    const scale = this.cmdScale(this.cmd);
    const wishvel = [0, 0, 0];
    if (!scale) {
      wishvel[0] = wishvel[1] = wishvel[2] = 0;
    } else {
      for (let i = 0; i < 3; i++) {
        wishvel[i] = scale * pml.forward[i] * this.cmd.forwardmove + scale * pml.right[i] * this.cmd.rightmove;
      }
      wishvel[2] += scale * this.cmd.upmove;
    }
    const wishdir = [...wishvel];
    const wishspeed = VectorNormalize(wishdir);
    this.accelerate(wishdir, wishspeed, 8.0);
    // noclip style flight for spectators
    ps.origin[0] += ps.velocity[0] * pml.frametime;
    ps.origin[1] += ps.velocity[1] * pml.frametime;
    ps.origin[2] += ps.velocity[2] * pml.frametime;
  }

  // ------------------------------------------------ PM_FlyMove (flight powerup)
  // Only used with the flight powerup: fly with collision, jump rises and
  // crouch sinks (spectators use flyMove above, which ignores walls).
  flightMove() {
    const cmd = this.cmd;
    this.friction();
    const scale = this.cmdScale(cmd);
    const wishvel = [0, 0, 0];
    if (scale) this.swimWish(wishvel, scale);
    const wishdir = [...wishvel];
    const wishspeed = VectorNormalize(wishdir);
    this.accelerate(wishdir, wishspeed, pm_flyaccelerate);
    this.stepSlideMove(false);
  }

  // ------------------------------------------------ PM_CrashLand
  crashLand() {
    const ps = this.ps, pml = this.pml;
    // calculate the exact velocity on landing
    const dist = ps.origin[2] - pml.previous_origin[2];
    const vel = pml.previous_velocity[2];
    const acc = -ps.gravity;
    const a = acc / 2;
    const b = vel;
    const c = -dist;
    const den = b * b - 4 * a * c;
    if (den < 0) return;
    const t = (-b - Math.sqrt(den)) / (2 * a);
    let delta = vel + t * acc;
    delta = delta * delta * 0.0001;
    // never take falling damage if completely underwater
    if (ps.waterlevel === 3) return;
    // reduce falling damage if there is standing water
    if (ps.waterlevel === 2) delta *= 0.25;
    if (ps.waterlevel === 1) delta *= 0.5;
    if (ps.pm_flags & PMF_DUCKED) delta *= 2;
    if (delta < 1) return;
    // SURF_NODAMAGE (bounce pads) never hurt or crunch
    const nodamage = this.pml.groundTrace && this.pml.groundTrace.brush && (this.pml.groundTrace.brush.contents & CONTENTS_NODAMAGE);
    let fall = null;
    if (!nodamage) {
      if (delta > 60) fall = 'far';
      else if (delta > 40 && ps.health > 0) fall = 'medium';
    }
    this.event('land', { delta, fall });
  }

  // ------------------------------------------------ PM_CorrectAllSolid
  correctAllSolid() {
    const ps = this.ps, pml = this.pml;
    const point = [0, 0, 0];
    // jitter around
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (let k = -1; k <= 1; k++) {
          point[0] = ps.origin[0] + i;
          point[1] = ps.origin[1] + j;
          point[2] = ps.origin[2] + k;
          let trace = this.trace(point, point, ps.mins, ps.maxs);
          if (!trace.allsolid) {
            point[0] = ps.origin[0];
            point[1] = ps.origin[1];
            point[2] = ps.origin[2] - 0.25;
            trace = this.trace(ps.origin, point, ps.mins, ps.maxs);
            pml.groundTrace = trace;
            return true;
          }
        }
      }
    }
    ps.groundEntityNum = ENTITYNUM_NONE;
    pml.groundPlane = false;
    pml.walking = false;
    return false;
  }

  // ------------------------------------------------ PM_GroundTraceMissed
  groundTraceMissed() {
    const ps = this.ps, pml = this.pml;
    ps.groundEntityNum = ENTITYNUM_NONE;
    pml.groundPlane = false;
    pml.walking = false;
  }

  // ------------------------------------------------ PM_GroundTrace
  groundTrace() {
    const ps = this.ps, pml = this.pml;
    const point = [ps.origin[0], ps.origin[1], ps.origin[2] - 0.25];
    let trace = this.trace(ps.origin, point, ps.mins, ps.maxs);
    pml.groundTrace = trace;

    // do something corrective if the trace starts in a solid...
    if (trace.allsolid) {
      if (!this.correctAllSolid()) return;
      trace = pml.groundTrace;
    }

    // if the trace didn't hit anything, we are in free fall
    if (trace.fraction === 1.0) {
      this.groundTraceMissed();
      pml.groundPlane = false;
      pml.walking = false;
      return;
    }

    // check if getting thrown off the ground
    if (ps.velocity[2] > 0 && DotProduct(ps.velocity, trace.normal) > 10) {
      ps.groundEntityNum = ENTITYNUM_NONE;
      pml.groundPlane = false;
      pml.walking = false;
      return;
    }

    // slopes that are too steep will not be considered onground
    if (trace.normal[2] < MIN_WALK_NORMAL) {
      ps.groundEntityNum = ENTITYNUM_NONE;
      pml.groundPlane = true;
      pml.walking = false;
      return;
    }

    pml.groundPlane = true;
    pml.walking = true;

    if (ps.groundEntityNum === ENTITYNUM_NONE) {
      // just hit the ground
      this.crashLand();
      // Deviation from Q3: if we landed inside the ground epsilon without
      // the slide move touching the floor, velocity still points into the
      // ground and PM_WalkMove's slope normalisation would flip a vertical
      // fall into an upward bounce. Clip it like a real impact would.
      if (DotProduct(ps.velocity, trace.normal) < 0) {
        PM_ClipVelocity(ps.velocity, trace.normal, ps.velocity, OVERCLIP);
      }
      // don't do landing time if we were just going down a slope
      if (pml.previous_velocity[2] < -200) {
        // don't allow another jump for a little while
        ps.pm_flags |= PMF_TIME_LAND;
        ps.pm_time = 250;
      }
    }

    ps.groundEntityNum = ENTITYNUM_WORLD;
    // (Q3 keeps the entity number; ours: the mover under us, for riding it)
    ps.groundMover = trace.brush && trace.brush.mover != null ? trace.brush.mover : -1;
  }

  // ------------------------------------------------ PM_CheckDuck
  checkDuck() {
    const ps = this.ps;
    ps.mins[0] = -15; ps.mins[1] = -15;
    ps.maxs[0] = 15; ps.maxs[1] = 15;
    ps.mins[2] = MINS_Z;

    if (ps.pm_type === PM_DEAD) {
      ps.maxs[2] = -8;
      ps.viewheight = DEAD_VIEWHEIGHT;
      return;
    }

    if (this.cmd.upmove < 0) {
      // duck
      ps.pm_flags |= PMF_DUCKED;
    } else if (ps.pm_flags & PMF_DUCKED) {
      // stand up if possible
      ps.maxs[2] = 32;
      const trace = this.trace(ps.origin, ps.origin, ps.mins, ps.maxs);
      if (!trace.allsolid) ps.pm_flags &= ~PMF_DUCKED;
    }

    if (ps.pm_flags & PMF_DUCKED) {
      ps.maxs[2] = 16;
      ps.viewheight = CROUCH_VIEWHEIGHT;
    } else {
      ps.maxs[2] = 32;
      ps.viewheight = DEFAULT_VIEWHEIGHT;
    }
  }

  // ------------------------------------------------ PM_DeadMove
  deadMove() {
    const ps = this.ps;
    if (!this.pml.walking) return;
    // extra friction
    const forward = VectorLength(ps.velocity) - 20;
    if (forward <= 0) {
      ps.velocity[0] = ps.velocity[1] = ps.velocity[2] = 0;
    } else {
      VectorNormalize(ps.velocity);
      ps.velocity[0] *= forward; ps.velocity[1] *= forward; ps.velocity[2] *= forward;
    }
  }

  // ------------------------------------------------ PM_DropTimers
  dropTimers() {
    const ps = this.ps;
    if (ps.jumpTime > 0) ps.jumpTime = Math.max(0, ps.jumpTime - this.pml.msec);
    if (ps.pm_time) {
      if (this.pml.msec >= ps.pm_time) {
        ps.pm_flags &= ~PMF_ALL_TIMES;
        ps.pm_time = 0;
      } else {
        ps.pm_time -= this.pml.msec;
      }
    }
  }

  // ------------------------------------------------ PmoveSingle
  single() {
    const ps = this.ps, pml = this.pml, cmd = this.cmd;

    // clear the respawned flag if attack is cleared
    if (ps.health > 0 && !(cmd.buttons & BUTTON_ATTACK)) ps.pm_flags &= ~PMF_RESPAWNED;

    // determine the time
    pml.msec = cmd.serverTime - ps.commandTime;
    if (pml.msec < 1) pml.msec = 1;
    else if (pml.msec > 200) pml.msec = 200;
    ps.commandTime = cmd.serverTime;

    // save old org in case we get stuck
    copy3(pml.previous_origin, ps.origin);
    // save old velocity for crashlanding
    copy3(pml.previous_velocity, ps.velocity);

    pml.frametime = pml.msec * 0.001;

    // update the viewangles (PM_UpdateViewAngles)
    if (ps.pm_type !== PM_DEAD && ps.pm_type !== PM_FREEZE) {
      let pitch = cmd.angles[0];
      if (pitch > 89) pitch = 89;
      else if (pitch < -89) pitch = -89;
      ps.viewangles[0] = pitch;
      ps.viewangles[1] = cmd.angles[1];
      ps.viewangles[2] = cmd.angles[2];
    }

    AngleVectors(ps.viewangles, pml.forward, pml.right, pml.up);

    if (cmd.upmove < 10) {
      // not holding jump
      ps.pm_flags &= ~PMF_JUMP_HELD;
    }

    if (ps.pm_type >= PM_DEAD) {
      cmd.forwardmove = 0;
      cmd.rightmove = 0;
      cmd.upmove = 0;
    }

    if (ps.pm_type === PM_SPECTATOR) {
      this.checkDuck();
      this.flyMove();
      this.dropTimers();
      return;
    }

    if (ps.pm_type === PM_FREEZE) return; // no movement at all

    // set watertype, and waterlevel
    this.setWaterLevel();
    pml.previous_waterlevel = ps.waterlevel;

    // set mins, maxs, and viewheight
    this.checkDuck();

    // set groundentity
    this.groundTrace();

    if (ps.pm_type === PM_DEAD) this.deadMove();

    this.dropTimers();

    if (ps.flight) {
      // flight powerup doesn't allow jump and has different friction
      this.flightMove();
    } else if (ps.pm_flags & PMF_TIME_WATERJUMP) {
      this.waterJumpMove();
    } else if (ps.waterlevel > 1) {
      // swimming
      this.waterMove();
    } else if (pml.walking) {
      // walking on ground
      this.walkMove();
    } else {
      // airborne
      this.airMove();
    }

    // set groundentity, watertype, and waterlevel
    this.groundTrace();
    this.setWaterLevel();

    // snap some parts of playerstate to save network bandwidth
    SnapVector(ps.velocity);
  }
}

// PM_SetWaterLevel for code outside pmove (the server's world effects)
export function waterLevelAt(world, origin, viewheight = DEFAULT_VIEWHEIGHT) {
  if (!world.pointContents) return { level: 0, type: 0 };
  const p = [origin[0], origin[1], origin[2] + MINS_Z + 1];
  let cont = world.pointContents(p);
  if (!(cont & MASK_WATER)) return { level: 0, type: 0 };
  const type = cont;
  const sample2 = viewheight - MINS_Z;
  p[2] = origin[2] + MINS_Z + sample2 / 2;
  if (!(world.pointContents(p) & MASK_WATER)) return { level: 1, type };
  p[2] = origin[2] + MINS_Z + sample2;
  return { level: world.pointContents(p) & MASK_WATER ? 3 : 2, type };
}

// Pmove: can be called by either the server or the client.
// pm = { ps, cmd, world, events? }
export function Pmove(pm) {
  const ps = pm.ps;
  const cmd = pm.cmd;
  pm.events = pm.events || [];
  const finalTime = cmd.serverTime;
  // other players block (pm.bodies: { id, min, max }), except any we're
  // already inside (spawned or teleported onto them): we walk out of those
  if (pm.bodies?.length) {
    const o = ps.origin, mn = ps.mins || [-15, -15, -24], mx = ps.maxs || [15, 15, 32];
    pm.bodies = pm.bodies.filter((b) => !(b.min[0] < o[0] + mx[0] && b.max[0] > o[0] + mn[0] && b.min[1] < o[1] + mx[1] && b.max[1] > o[1] + mn[1] && b.min[2] < o[2] + mx[2] && b.max[2] > o[2] + mn[2]));
    if (!pm.bodies.length) pm.bodies = null;
  }

  if (finalTime < ps.commandTime) return pm.events; // should not happen
  if (finalTime > ps.commandTime + 1000) ps.commandTime = finalTime - 1000;

  // chop the move up if it is too long, to prevent framerate
  // dependent behavior
  while (ps.commandTime !== finalTime) {
    let msec = finalTime - ps.commandTime;
    if (msec > 66) msec = 66;
    const sub = { ...pm, cmd: { ...cmd, angles: cmd.angles, serverTime: ps.commandTime + msec } };
    const m = new PM(sub);
    m.single();
    if (ps.pm_flags & PMF_JUMP_HELD) cmd.upmove = 20;
  }
  return pm.events;
}
