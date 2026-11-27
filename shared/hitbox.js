// Hitboxes. Every player is hit on Quake 3's box: 30 x 30 (+-15) around
// the origin, the feet at -24, the same for every beast (no bigger box for
// a bigger beast). Only its TOP follows the beast's height (hitTop below):
// standing at the top of the head (Q3's 32 for a standard beast), crouched
// lower by Q3's 16/56 of that height, dead (a corpse) flat at Q3's -8. The
// server knows every player's appearance, so it sizes the box from the same
// shared numbers the model is built from (shared/appearance.js beastSize).
// Movement (pmove), pickups, triggers and telefrags keep the exact Q3 box.
//
// Hits are decided ONLY by that box, in every room: hitscan, gauntlet,
// missiles, splash, lag compensation (the box is rewound with the player).
// Exactly Q3's fairness for every beast, whatever its shape.
//
// The body (a capsule rig, below) is looked at only AFTER a box hit, to find
// where on the body the shot landed: the blood spray and the wound go there
// instead of onto the box's surface (bodySpot). If the shot passes through
// the box without touching a capsule (the empty corners, between the legs)
// the blood goes to the point of the body nearest to the shot: a box hit
// always bleeds, and the rig can never add a hit outside the box or take
// one away. (It used to decide hits in "Precise" rooms. Raycast against the
// real drawn models, every species, six poses: it rejected 9% of the shots
// that visibly hit the beast, and a third of what it did hit was empty air
// next to the model: the rig is one canonical beast with its own animation,
// the drawn one is not. The box misses 0.7% of visible hits.)
//
// Headshots (an optional room bonus) are decided from the box too: the shot
// enters the box in its top HEAD_ZONE (a fifth, like many Q3 mods' head
// zone). The box rewinds exactly and its top follows the beast's height, so
// the zone is where the head is drawn; the capsule head would add the rig's
// pose mismatches (it is a canonical beast, not the drawn one).
//
// The rig is ONE canonical beast for everyone, built only from state the
// server and every client share: origin, view angles (pitch tilts the head,
// chest and arms), crouch, on the ground or in the air (legs tucked), and
// velocity (run stride). The run phase comes from the position along the
// direction of travel, so it needs no clock. Every capsule stays inside the
// box (30 x 30 x the beast's height) for any yaw.

import { MASK_SHOT } from './collision.js';
import { sanitizeAppearance, beastSize } from './appearance.js';

// ------------------------------------------------------------ the box

export const HIT_HALF = 15;      // Q3 PLAYER_MINS / MAXS x, y
const HIT_BOTTOM = -24;   // the feet (Q3 MINS_Z)
export const HIT_DEAD_TOP = -8;  // Q3 player_die: maxs[2] = -8
export const HIT_MINS = [-HIT_HALF, -HIT_HALF, HIT_BOTTOM];
export const CORPSE_MINS = HIT_MINS;
export const CORPSE_MAXS = [HIT_HALF, HIT_HALF, HIT_DEAD_TOP];
// the top stays near Q3's (32 standing, 16 crouched) whatever the sliders do
export const STAND_TOP_MIN = 16, STAND_TOP_MAX = 40;
export const DUCK_TOP_MIN = 8, DUCK_TOP_MAX = 24;

function computeTops(appearance) {
  const z = beastSize(sanitizeAppearance(appearance));
  const stand = Math.min(STAND_TOP_MAX, Math.max(STAND_TOP_MIN, z.topZ));
  const duck = Math.min(stand, DUCK_TOP_MAX, Math.max(DUCK_TOP_MIN, z.topZ - z.duckDrop));
  return { stand: Math.round(stand * 10) / 10, duck: Math.round(duck * 10) / 10 };
}
const topsCache = new WeakMap();
const DEFAULT_TOPS = computeTops(null);
// The hitbox's top over the origin, standing and crouched, for a beast:
// deterministic from the appearance alone, so the server and the clients
// agree (a standard beast gets exactly Q3's 32 / 16).
export function hitTops(appearance) {
  if (!appearance || typeof appearance !== 'object') return DEFAULT_TOPS;
  let t = topsCache.get(appearance);
  if (!t) { t = computeTops(appearance); topsCache.set(appearance, t); }
  return t;
}
export const hitTop = (appearance, duck) => (duck ? hitTops(appearance).duck : hitTops(appearance).stand);
// a body's hit box in world space
export function hitBox(o, top) {
  return {
    min: [o[0] - HIT_HALF, o[1] - HIT_HALF, o[2] + HIT_BOTTOM],
    max: [o[0] + HIT_HALF, o[1] + HIT_HALF, o[2] + top],
  };
}

// The room's `hitboxes` setting is kept for old configs and clients, but it
// no longer changes what hits: it says where the blood goes. 'precise' (the
// default): on the body (bodySpot); 'classic': on the box's surface where
// the shot entered. Anything else: the default.
export const sanitizeHitboxes = (v) => (v === 'classic' ? 'classic' : 'precise');
// the headshot zone: the top fifth of the box (standing or crouched)
export const HEAD_ZONE = 0.2;
export const inHeadZone = (min, max, z) => z >= max[2] - HEAD_ZONE * (max[2] - min[2]) - 1e-6;
// the optional headshot bonus: hitscan weapons only
export const HEADSHOT_FACTOR = 1.5;
export const HEADSHOT_WEAPONS = new Set(['mg', 'sg', 'lg', 'rg']);

export const PART = { head: 0, torso: 1, pelvis: 2, legL: 3, legR: 4, armL: 5, armR: 6 };
export const CAPSULES = 7;
export const RIG_STRIDE = 7; // floats per capsule: ax ay az bx by bz r
export const newRig = () => new Float64Array(CAPSULES * RIG_STRIDE);

// the Q3 player box (PLAYER_MINS / maxs): the rig fits inside a cylinder of
// radius BOX_HALF, so it fits the box at any yaw
const BOX_HALF = 15, BOX_BOTTOM = -24, TOP_STAND = 32, TOP_DUCK = 16;
const STRIDE_LEN = 80;   // units per full run cycle
const RUN_SPEED = 320;   // full stride at run speed
const STEP_REACH = 8;    // how far a foot swings forward / back
const STEP_LIFT = 5;     // how high the swinging foot lifts

// Local shapes: x forward, y left, z up, relative to the origin. The radii
// are generous (the limbs touch, the torso nearly fills the box): the rig
// only has to drop the empty corners of the box, not trace the fur. Each
// part is [ax, ay, az, bx, by, bz, r] and a pivot plus how much of the view
// pitch it follows (the head looks, the arms aim, the chest leans a little).
const STAND = {
  top: TOP_STAND,
  head: [0, 0, 23, 5, 0, 22, 8], headPivot: [0, 0, 17], headTilt: 0.7,
  torso: [-1, 0, 3, 2, 0, 13, 12], torsoPivot: [0, 0, 2], torsoTilt: 0.25,
  pelvis: [-2, 4, -4, -2, -4, -4, 10],
  hip: [0, 6.5, -7], foot: [0, 6.5, -20], legR: 6,
  footAir: [3, 6.5, -15],
  shoulder: [1, 8, 14], hand: [9, 4, 9], armR: 5.5, armTilt: 0.8,
};
const DUCK = {
  top: TOP_DUCK,
  head: [2, 0, 9, 7, 0, 8, 8], headPivot: [2, 0, 4], headTilt: 0.7,
  torso: [-3, 0, -8, 3, 0, 1, 12], torsoPivot: [0, 0, -8], torsoTilt: 0.25,
  pelvis: [-5, 4, -13, -5, -4, -13, 10],
  hip: [-3, 6.5, -13], foot: [5, 6.5, -20], legR: 6,
  footAir: [5, 6.5, -17],
  shoulder: [3, 8, 2], hand: [11, 4, -2], armR: 5.5, armTilt: 0.8,
};

// pose: { o: [x, y, z], a: [pitch, yaw] (degrees, Q3: pitch > 0 looks down),
//         duck, gr (on the ground), v: [vx, vy, vz], top (the box's top) }
// Fills `out` (newRig()) with world-space capsules and returns it.
export function buildRig(pose, out = newRig()) {
  const S = pose.duck ? DUCK : STAND;
  // the rig is authored for Q3's box; a beast's box stretches it from the feet up
  RTOP = pose.top ?? S.top;
  ZK = (RTOP - BOX_BOTTOM) / (S.top - BOX_BOTTOM);
  const o = pose.o, a = pose.a || ZERO2, v = pose.v || ZERO3;
  let pitch = a[0] || 0;
  pitch = ((pitch + 180) % 360 + 360) % 360 - 180;
  if (pitch > 90) pitch = 90; else if (pitch < -90) pitch = -90;
  const yaw = (a[1] || 0) * DEG;
  const cy = Math.cos(yaw), sy = Math.sin(yaw);

  // run cycle: stride from horizontal speed, phase from the distance along
  // the direction of travel (both from the shared state)
  const hs = Math.hypot(v[0], v[1]);
  let amp = 0, phase = 0, fx = 0, fy = 0;
  if (pose.gr && hs > 20) {
    amp = Math.min(1, hs / RUN_SPEED);
    const ux = v[0] / hs, uy = v[1] / hs;
    phase = ((o[0] * ux + o[1] * uy) / STRIDE_LEN) * Math.PI * 2;
    fx = ux * cy + uy * sy;    // travel direction in the local frame
    fy = -ux * sy + uy * cy;
  }
  const swing = Math.sin(phase) * STEP_REACH * amp, lift = Math.cos(phase) * STEP_LIFT * amp;

  let k = 0;
  // head, chest: tilt about their pivots with the view pitch
  k = tilted(out, k, S.head, S.headPivot, pitch * S.headTilt * DEG, S.head[6]);
  k = tilted(out, k, S.torso, S.torsoPivot, pitch * S.torsoTilt * DEG, S.torso[6]);
  k = put(out, k, S.pelvis[0], S.pelvis[1], S.pelvis[2], S.pelvis[3], S.pelvis[4], S.pelvis[5], S.pelvis[6]);
  // legs: hip to foot; in the air the feet tuck up, running they swing
  for (let side = 1; side >= -1; side -= 2) {
    const hx = S.hip[0], hy = S.hip[1] * side, hz = S.hip[2];
    let ex, ey, ez;
    if (!pose.gr) { ex = S.footAir[0]; ey = S.footAir[1] * side; ez = S.footAir[2]; } else {
      const sw = swing * side, up = Math.max(0, lift * side);
      ex = S.foot[0] + fx * sw; ey = S.foot[1] * side + fy * sw; ez = S.foot[2] + up;
    }
    k = put(out, k, hx, hy, hz, ex, ey, ez, S.legR);
  }
  // arms: shoulder to hand, aiming with the view
  const ap = pitch * S.armTilt * DEG, cp = Math.cos(ap), sp = Math.sin(ap);
  for (let side = 1; side >= -1; side -= 2) {
    const sx = S.shoulder[0], sz = S.shoulder[2];
    const dx = S.hand[0] - sx, dz = S.hand[2] - sz;
    k = put(out, k, sx, S.shoulder[1] * side, sz, sx + dx * cp + dz * sp, S.hand[1] * side, sz - dx * sp + dz * cp, S.armR);
  }

  // local -> world: yaw about z, then the origin
  for (let i = 0; i < CAPSULES; i++) {
    const b = i * RIG_STRIDE;
    for (let e = 0; e < 6; e += 3) {
      const x = out[b + e], y = out[b + e + 1];
      out[b + e] = o[0] + x * cy - y * sy;
      out[b + e + 1] = o[1] + x * sy + y * cy;
      out[b + e + 2] += o[2];
    }
  }
  return out;
}

const DEG = Math.PI / 180;
const ZERO2 = [0, 0], ZERO3 = [0, 0, 0];

// a part rotated by `ang` (radians, pitch-down positive) about a pivot in x/z
function tilted(out, k, P, pv, ang, r) {
  const c = Math.cos(ang), s = Math.sin(ang);
  const ax = P[0] - pv[0], az = P[2] - pv[2], bx = P[3] - pv[0], bz = P[5] - pv[2];
  return put(out, k,
    pv[0] + ax * c + az * s, P[1], pv[2] - ax * s + az * c,
    pv[0] + bx * c + bz * s, P[4], pv[2] - bx * s + bz * c, r);
}

// store one capsule, its end points pulled in so it stays in the box
let ZK = 1, RTOP = TOP_STAND;
function put(out, k, ax, ay, az, bx, by, bz, r) {
  az = BOX_BOTTOM + (az - BOX_BOTTOM) * ZK;
  bz = BOX_BOTTOM + (bz - BOX_BOTTOM) * ZK;
  const lim = BOX_HALF - r, lo = BOX_BOTTOM + r, hi = Math.max(lo, RTOP - r);
  let d = Math.hypot(ax, ay);
  if (d > lim) { ax *= lim / d; ay *= lim / d; }
  d = Math.hypot(bx, by);
  if (d > lim) { bx *= lim / d; by *= lim / d; }
  out[k] = ax; out[k + 1] = ay; out[k + 2] = Math.min(hi, Math.max(lo, az));
  out[k + 3] = bx; out[k + 4] = by; out[k + 5] = Math.min(hi, Math.max(lo, bz));
  out[k + 6] = r;
  return k + RIG_STRIDE;
}

// Where a bot (or anyone) should aim to hit the body: the chest's middle
// (top: the body's box top, hitTop; Q3's by default).
export function aimPoint(o, duck, out = [0, 0, 0], top) {
  const S = duck ? DUCK : STAND;
  const z = (S.torso[2] + S.torso[5]) / 2;
  out[0] = o[0]; out[1] = o[1];
  out[2] = o[2] + (top == null ? z : BOX_BOTTOM + (z - BOX_BOTTOM) * (top - BOX_BOTTOM) / (S.top - BOX_BOTTOM));
  return out;
}

// ------------------------------------------------------------ ray tests

// First hit of the ray s + t*d (d a unit vector, 0 <= t <= maxT) on one
// capsule; -1 if none. A start inside the capsule hits at 0.
function capsuleT(sx, sy, sz, dx, dy, dz, maxT, R, b) {
  const ax = R[b], ay = R[b + 1], az = R[b + 2], r = R[b + 6];
  const bax = R[b + 3] - ax, bay = R[b + 4] - ay, baz = R[b + 5] - az;
  const oax = sx - ax, oay = sy - ay, oaz = sz - az;
  const baba = bax * bax + bay * bay + baz * baz;
  const baoa = bax * oax + bay * oay + baz * oaz;
  const r2 = r * r;
  // inside already?
  const h = baba > 0 ? Math.max(0, Math.min(1, baoa / baba)) : 0;
  const qx = oax - bax * h, qy = oay - bay * h, qz = oaz - baz * h;
  if (qx * qx + qy * qy + qz * qz <= r2) return 0;
  const bard = bax * dx + bay * dy + baz * dz;
  const rdoa = dx * oax + dy * oay + dz * oaz;
  const oaoa = oax * oax + oay * oay + oaz * oaz;
  // the side of the cylinder, between the caps
  const A = baba - bard * bard;
  if (A > 1e-9) {
    const B = baba * rdoa - baoa * bard;
    const C = baba * oaoa - baoa * baoa - r2 * baba;
    const disc = B * B - A * C;
    if (disc < 0) return -1; // misses the infinite cylinder, so the caps too
    const t = (-B - Math.sqrt(disc)) / A;
    const y = baoa + t * bard;
    if (y > 0 && y < baba) return t >= 0 && t <= maxT ? t : -1;
  }
  // the end caps
  let best = -1;
  for (let e = 0; e < 2; e++) {
    const cx = e ? oax - bax : oax, cy = e ? oay - bay : oay, cz = e ? oaz - baz : oaz;
    const B = dx * cx + dy * cy + dz * cz;
    const C = cx * cx + cy * cy + cz * cz - r2;
    const disc = B * B - C;
    if (disc < 0) continue;
    const t = -B - Math.sqrt(disc);
    if (t >= 0 && t <= maxT && (best < 0 || t < best)) best = t;
  }
  return best;
}

// Nearest capsule of a rig hit by the segment start -> start + d*len
// (d unit), before `maxT`. Returns the distance or -1; HIT.part and
// HIT.normal describe the hit.
const HIT = { part: -1, normal: [0, 0, 0] };
export function rayRig(rig, sx, sy, sz, dx, dy, dz, maxT) {
  let best = -1, part = -1;
  for (let i = 0; i < CAPSULES; i++) {
    const t = capsuleT(sx, sy, sz, dx, dy, dz, best >= 0 ? best : maxT, rig, i * RIG_STRIDE);
    if (t >= 0 && (best < 0 || t < best)) { best = t; part = i; }
  }
  HIT.part = part;
  if (best >= 0) {
    // surface normal: away from the capsule's axis
    const b = part * RIG_STRIDE;
    const px = sx + dx * best, py = sy + dy * best, pz = sz + dz * best;
    const bax = rig[b + 3] - rig[b], bay = rig[b + 4] - rig[b + 1], baz = rig[b + 5] - rig[b + 2];
    const baba = bax * bax + bay * bay + baz * baz;
    const h = baba > 0 ? Math.max(0, Math.min(1, ((px - rig[b]) * bax + (py - rig[b + 1]) * bay + (pz - rig[b + 2]) * baz) / baba)) : 0;
    let nx = px - rig[b] - bax * h, ny = py - rig[b + 1] - bay * h, nz = pz - rig[b + 2] - baz * h;
    const l = Math.hypot(nx, ny, nz);
    if (l > 1e-6) { nx /= l; ny /= l; nz /= l; } else { nx = -dx; ny = -dy; nz = -dz; }
    HIT.normal[0] = nx; HIT.normal[1] = ny; HIT.normal[2] = nz;
  }
  return best;
}

// Segment start + f*(end - start) vs an AABB: entry fraction in [0, maxF],
// or -1 (the slab test; a start inside the box enters at 0).
export function segmentBox(start, end, min, max, maxF = 1) {
  let t0 = 0, t1 = maxF;
  for (let k = 0; k < 3; k++) {
    const s = start[k], d = end[k] - start[k];
    if (Math.abs(d) < 1e-12) {
      if (s < min[k] || s > max[k]) return -1;
      continue;
    }
    let a = (min[k] - s) / d, b = (max[k] - s) / d;
    if (a > b) { const x = a; a = b; b = x; }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    if (t0 > t1) return -1;
  }
  return t0;
}

const RIG = newRig();

// A shot trace (hitscan, gauntlet, missiles): world, movers and the bodies'
// Q3 boxes, nearest first, the same in every room. The result is a
// CollisionWorld trace (endpos: where the shot entered the box) plus `part`
// (-1: bodySpot finds where on the body it landed, afterwards).
// (`boxOnly` is accepted for old callers: everything is the box now.)
export function traceShot(world, start, end, bodies, passId = -1, boxOnly = false) { // eslint-disable-line no-unused-vars
  const tr = world.trace(start, end, undefined, undefined, bodies, passId, MASK_SHOT);
  tr.part = -1;
  return tr;
}

// Where a shot that hit a body's box landed on the body itself, for blood
// and wounds: the first capsule the segment start -> end meets or, when it
// slips through the box between them, the point of the body nearest to the
// shot (on the surface of the closest capsule, facing the shot). A body
// without a pose (a corpse) gives `fallback` (the box entry point).
// Returns out = { pos, normal, part, exact } (exact: a capsule was hit; false
// for the nearest-point fallback). Only ever run on a confirmed box hit.
export function bodySpot(body, start, end, fallback, out = { pos: [0, 0, 0], normal: [0, 0, 0], part: -1, exact: false }) {
  out.part = -1; out.exact = false;
  const dx = end[0] - start[0], dy = end[1] - start[1], dz = end[2] - start[2];
  const len = Math.hypot(dx, dy, dz) || 1;
  const ux = dx / len, uy = dy / len, uz = dz / len;
  if (!body?.pose) {
    out.pos[0] = fallback[0]; out.pos[1] = fallback[1]; out.pos[2] = fallback[2];
    out.normal[0] = -ux; out.normal[1] = -uy; out.normal[2] = -uz;
    return out;
  }
  buildRig(body.pose, RIG);
  const t = rayRig(RIG, start[0], start[1], start[2], ux, uy, uz, len);
  if (t >= 0) {
    out.pos[0] = start[0] + ux * t; out.pos[1] = start[1] + uy * t; out.pos[2] = start[2] + uz * t;
    out.normal[0] = HIT.normal[0]; out.normal[1] = HIT.normal[1]; out.normal[2] = HIT.normal[2];
    out.part = HIT.part; out.exact = true;
    return out;
  }
  // a near miss inside the box: the capsule whose surface comes closest to the shot
  let best = Infinity;
  for (let i = 0; i < CAPSULES; i++) {
    const b = i * RIG_STRIDE, r = RIG[b + 6];
    const gap = segSeg(start[0], start[1], start[2], dx, dy, dz,
      RIG[b], RIG[b + 1], RIG[b + 2], RIG[b + 3] - RIG[b], RIG[b + 4] - RIG[b + 1], RIG[b + 5] - RIG[b + 2]) - r;
    if (gap >= best) continue;
    best = gap;
    out.part = i;
    // from the axis towards the shot's closest point, out to the surface
    let nx = SS.px - SS.qx, ny = SS.py - SS.qy, nz = SS.pz - SS.qz;
    const l = Math.hypot(nx, ny, nz);
    if (l > 1e-6) { nx /= l; ny /= l; nz /= l; } else { nx = -ux; ny = -uy; nz = -uz; }
    out.pos[0] = SS.qx + nx * r; out.pos[1] = SS.qy + ny * r; out.pos[2] = SS.qz + nz * r;
    out.normal[0] = nx; out.normal[1] = ny; out.normal[2] = nz;
  }
  return out;
}

// closest points of the segments p + s*d1 and q + t*d2 (s, t in [0, 1]):
// returns their distance; the points are left in SS (p*: first, q*: second)
const SS = { px: 0, py: 0, pz: 0, qx: 0, qy: 0, qz: 0 };
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
function segSeg(p0, p1, p2, d10, d11, d12, q0, q1, q2, d20, d21, d22) {
  const r0 = p0 - q0, r1 = p1 - q1, r2 = p2 - q2;
  const a = d10 * d10 + d11 * d11 + d12 * d12, e = d20 * d20 + d21 * d21 + d22 * d22;
  const f = d20 * r0 + d21 * r1 + d22 * r2;
  let s, t;
  if (a <= 1e-12 && e <= 1e-12) { s = 0; t = 0; } else if (a <= 1e-12) { s = 0; t = clamp01(f / e); } else {
    const c = d10 * r0 + d11 * r1 + d12 * r2;
    if (e <= 1e-12) { t = 0; s = clamp01(-c / a); } else {
      const b = d10 * d20 + d11 * d21 + d12 * d22, den = a * e - b * b;
      s = den > 1e-12 ? clamp01((b * f - c * e) / den) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = clamp01(-c / a); } else if (t > 1) { t = 1; s = clamp01((b - c) / a); }
    }
  }
  SS.px = p0 + d10 * s; SS.py = p1 + d11 * s; SS.pz = p2 + d12 * s;
  SS.qx = q0 + d20 * t; SS.qy = q1 + d21 * t; SS.qz = q2 + d22 * t;
  return Math.hypot(SS.px - SS.qx, SS.py - SS.qy, SS.pz - SS.qz);
}
