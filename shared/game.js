// Shared game rules: weapons, items, damage math. Numbers follow Quake 3's
// g_weapon.c / g_combat.c / bg_misc.c / g_items.c.
//
// Ported from the Quake III Arena source code, Copyright (C) 1999-2005 Id
// Software, Inc., and changed for Beastwars. GPL-2.0-or-later: see LICENSE
// and NOTICE.md.

import { AngleVectors } from './pmove.js';
import { MASK_SHOT } from './collision.js';
import { traceShot } from './hitbox.js';

export const WEAPONS = {
  gt: {
    id: 'gt', name: 'Gauntlet', short: 'Gauntlet', fireTime: 400,
    damage: 50, range: 32, infinite: true,
    startAmmo: 0, pickupAmmo: 0, boxAmmo: 0, color: 0x88aaff,
  },
  mg: {
    id: 'mg', name: 'Machinegun', short: 'MG', fireTime: 100,
    damage: 7, teamDamage: 5, spread: 200, // (MACHINEGUN_TEAM_DAMAGE: Team Deathmatch)
    startAmmo: 100, pickupAmmo: 40, boxAmmo: 50, color: 0xffe066,
  },
  sg: {
    id: 'sg', name: 'Shotgun', short: 'Shotgun', fireTime: 1000,
    pellets: 11, pelletDamage: 10, spread: 700,
    startAmmo: 10, pickupAmmo: 10, boxAmmo: 10, color: 0xffaa33,
  },
  gl: {
    id: 'gl', name: 'Grenade Launcher', short: 'Grenade', fireTime: 800,
    damage: 100, splashDamage: 100, splashRadius: 150, speed: 700, fuse: 2500,
    startAmmo: 10, pickupAmmo: 10, boxAmmo: 5, color: 0x3fb24a,
  },
  rl: {
    id: 'rl', name: 'Rocket Launcher', short: 'Rocket', fireTime: 800,
    damage: 100, splashDamage: 100, splashRadius: 120, speed: 900, lifetime: 15000,
    startAmmo: 10, pickupAmmo: 10, boxAmmo: 5, color: 0xff3322,
  },
  lg: {
    id: 'lg', name: 'Lightning Gun', short: 'Lightning', fireTime: 50,
    damage: 8, range: 768,
    startAmmo: 100, pickupAmmo: 100, boxAmmo: 60, color: 0x66ccff,
  },
  rg: {
    id: 'rg', name: 'Railgun', short: 'Railgun', fireTime: 1500,
    damage: 100, range: 8192, maxHits: 4,
    startAmmo: 10, pickupAmmo: 10, boxAmmo: 10, color: 0x40ff70,
  },
  pg: {
    id: 'pg', name: 'Plasma Gun', short: 'Plasma', fireTime: 100,
    damage: 20, splashDamage: 15, splashRadius: 20, speed: 2000, lifetime: 10000,
    startAmmo: 50, pickupAmmo: 50, boxAmmo: 30, color: 0x5aa0ff,
  },
  // The BFG: hold fire to charge it (up to `charge` ms; a tap shorter than
  // minCharge fizzles), let go to launch a big slow ball. On its way it
  // zaps every enemy in sight within zapRange with lightning, and it
  // bursts over a wide area. The charge scales damage, zaps and size
  // (bfgScale). fireTime is the cooldown after a shot.
  bfg: {
    id: 'bfg', name: 'BFG10K', short: 'BFG', fireTime: 700,
    damage: 150, splashDamage: 150, splashRadius: 300, speed: 650, lifetime: 8000,
    charge: 1000, minCharge: 0.3, zapRange: 380, zapEvery: 100, zapDamage: 6, zapTargets: 4,
    startAmmo: 5, pickupAmmo: 10, boxAmmo: 5, color: 0x60ff60,
  },
};
// how hard a BFG ball hits for its charge (0..1)
export const bfgScale = (charge) => 0.5 + 0.5 * Math.max(0, Math.min(1, charge ?? 1));
// missile weapons and the projectile kind they fire
export const MISSILE_KIND = { rl: 'rocket', gl: 'grenade', pg: 'plasma', bfg: 'bfg' };
// Q3's weapon slots 1-9
export const WEAPON_ORDER = ['gt', 'mg', 'sg', 'gl', 'rl', 'lg', 'rg', 'pg', 'bfg'];
export const DEFAULT_WEAPONS = WEAPON_ORDER.filter((w) => w !== 'bfg');
export const MAX_AMMO = 200;
export const WEAPON_DROP_TIME = 200;
export const WEAPON_RAISE_TIME = 250;
const MISSILE_PRESTEP_TIME = 50;
const ROCKET_LIFETIME = 15000;

export const SPAWN_HEALTH = 125; // max health + 25, like Q3
export const MAX_HEALTH = 100;
export const ARMOR_PROTECTION = 0.66;
// ProMode (CPMA) armor classes: green 1:1, yellow 2:1, red 3:1 (the share
// of damage the armor takes), what a pickup gives, and each class's cap. A
// second pickup of the class you wear adds CPM_ARMOR_TOPUP. No decay.
export const CPM_ARMOR = {
  1: { protection: 0.5, give: 50, max: 100 },
  2: { protection: 0.66, give: 100, max: 150 },
  3: { protection: 0.75, give: 150, max: 200 },
};
export const CPM_ARMOR_TOPUP = 50;
export const CPM_ARMOR_CAP = 200;
// ProMode: the mega health comes back this long after its bonus runs out
export const CPM_MEGA_RESPAWN = 20000;
export const RESPAWN_DELAY = 1700;
export const FORCE_RESPAWN = 10000;
export const GIB_HEALTH = -40;
const G_KNOCKBACK = 1000;
// ClientEvents: EV_FALL_MEDIUM / EV_FALL_FAR
export const FALL_DAMAGE = { medium: 5, far: 10 };

// Quake 3 powerups (bg_misc.c / g_active.c). 30 s each, respawn 120 s.
export const POWERUPS = {
  quad: { name: 'Quad Damage', color: 0x3a7bff, bit: 1 },
  battlesuit: { name: 'Battle Suit', color: 0xffc830, bit: 2 },
  haste: { name: 'Haste', color: 0xff9a30, bit: 4 },
  invis: { name: 'Invisibility', color: 0xc8d8ff, bit: 8 },
  regen: { name: 'Regeneration', color: 0xff3040, bit: 16 },
  flight: { name: 'Flight', color: 0xb060ff, bit: 32, duration: 60000 }, // bg_misc: item_flight 60
};
export const POWERUP_DURATION = 30000;
export const QUAD_FACTOR = 3; // g_quadfactor
export const HASTE_FACTOR = 1.3;
export function powerupBits(active) {
  let b = 0;
  for (const k of active) b |= POWERUPS[k].bit;
  return b;
}
export function powerupsFromBits(b) {
  return Object.keys(POWERUPS).filter((k) => b & POWERUPS[k].bit);
}

export const LOADOUTS = { standard: 'Gauntlet and Machinegun (Q3 style)', all: 'All enabled weapons' };

// Clean up a room's weapon settings coming from a client.
export function sanitizeWeaponSettings(weapons, loadout) {
  let list = Array.isArray(weapons) ? WEAPON_ORDER.filter((w) => weapons.includes(w)) : [...DEFAULT_WEAPONS];
  if (!list.length) list = [...DEFAULT_WEAPONS];
  return { weapons: list, loadout: typeof loadout === 'string' && Object.hasOwn(LOADOUTS, loadout) ? loadout : 'standard' };
}
export function sanitizePowerups(v) {
  return v === undefined ? true : !!v;
}

// What a player spawns with. Q3 gives the gauntlet and the machine gun with
// 100 bullets; if the host disabled those we fall back to the first enabled.
// Rocket Arena and Clan Arena: every enabled weapon with the ammo of
// CPMA's mode configs (modes/sample/RA3.cfg, modes/PUBCA.cfg: "ammo MG SG
// GL RL LG RG PG BFG"); no BFG in either ("items -BFG"), nothing to pick up
const ARENA_AMMO = {
  ra: { mg: 200, sg: 100, gl: 20, rl: 50, lg: 150, rg: 50, pg: 100, bfg: 0 },
  ca: { mg: 200, sg: 50, gl: 35, rl: 50, lg: 150, rg: 15, pg: 125, bfg: 0 },
};

export function spawnLoadout(settings) {
  const enabled = settings.weapons && settings.weapons.length ? settings.weapons : DEFAULT_WEAPONS;
  const ammo = {};
  for (const w of WEAPON_ORDER) ammo[w] = 0;
  const arena = ARENA_AMMO[settings.mode];
  if (arena) settings = { ...settings, loadout: 'all' };
  let weapons;
  if (arena) weapons = enabled.filter((w) => WEAPONS[w].infinite || arena[w] > 0);
  else if (settings.loadout === 'all') weapons = [...enabled];
  else {
    weapons = enabled.includes('gt') ? ['gt'] : [];
    const gun = enabled.includes('mg') ? 'mg' : enabled.find((w) => w !== 'gt');
    if (gun) weapons.push(gun);
  }
  for (const w of weapons) ammo[w] = arena && !WEAPONS[w].infinite ? arena[w] : WEAPONS[w].startAmmo;
  // best weapon in hand when spawning with everything
  const weapon = settings.loadout === 'all'
    ? BEST_WEAPONS.find((w) => weapons.includes(w))
    : weapons[weapons.length - 1];
  return { weapons, ammo, weapon };
}
// auto-switch preference (best first)
export const BEST_WEAPONS = ['rl', 'lg', 'rg', 'pg', 'bfg', 'sg', 'gl', 'mg', 'gt'];

// Item definitions. `respawn` in ms (Q3 FFA defaults).
export const ITEMS = {
  weapon_mg: { kind: 'weapon', weapon: 'mg', respawn: 5000, name: 'Machinegun' },
  weapon_sg: { kind: 'weapon', weapon: 'sg', respawn: 5000, name: 'Shotgun' },
  weapon_gl: { kind: 'weapon', weapon: 'gl', respawn: 5000, name: 'Grenade Launcher' },
  weapon_rl: { kind: 'weapon', weapon: 'rl', respawn: 5000, name: 'Rocket Launcher' },
  weapon_lg: { kind: 'weapon', weapon: 'lg', respawn: 5000, name: 'Lightning Gun' },
  weapon_rg: { kind: 'weapon', weapon: 'rg', respawn: 5000, name: 'Railgun' },
  weapon_pg: { kind: 'weapon', weapon: 'pg', respawn: 5000, name: 'Plasma Gun' },
  weapon_bfg: { kind: 'weapon', weapon: 'bfg', respawn: 5000, name: 'BFG10K' },
  ammo_mg: { kind: 'ammo', weapon: 'mg', respawn: 40000, name: 'Bullets' },
  ammo_sg: { kind: 'ammo', weapon: 'sg', respawn: 40000, name: 'Shells' },
  ammo_gl: { kind: 'ammo', weapon: 'gl', respawn: 40000, name: 'Grenades' },
  ammo_rl: { kind: 'ammo', weapon: 'rl', respawn: 40000, name: 'Rockets' },
  ammo_lg: { kind: 'ammo', weapon: 'lg', respawn: 40000, name: 'Lightning' },
  ammo_rg: { kind: 'ammo', weapon: 'rg', respawn: 40000, name: 'Slugs' },
  ammo_pg: { kind: 'ammo', weapon: 'pg', respawn: 40000, name: 'Cells' },
  ammo_bfg: { kind: 'ammo', weapon: 'bfg', respawn: 40000, name: 'BFG Ammo' },
  health_small: { kind: 'health', amount: 5, max: 200, respawn: 35000, name: '5 Health' },
  health: { kind: 'health', amount: 25, max: 100, respawn: 35000, name: '25 Health' },
  health_large: { kind: 'health', amount: 50, max: 100, respawn: 35000, name: '50 Health' },
  health_mega: { kind: 'health', amount: 100, max: 200, respawn: 35000, name: 'Mega Health' },
  armor_shard: { kind: 'armor', amount: 5, respawn: 25000, name: 'Armor Shard' },
  armor_green: { kind: 'armor', amount: 25, tier: 1, respawn: 25000, name: 'Green Armor' },
  armor_yellow: { kind: 'armor', amount: 50, tier: 2, respawn: 25000, name: 'Yellow Armor' },
  armor_red: { kind: 'armor', amount: 100, tier: 3, respawn: 25000, name: 'Red Armor' },
  powerup_quad: { kind: 'powerup', powerup: 'quad', respawn: 120000, name: 'Quad Damage' },
  powerup_battlesuit: { kind: 'powerup', powerup: 'battlesuit', respawn: 120000, name: 'Battle Suit' },
  powerup_haste: { kind: 'powerup', powerup: 'haste', respawn: 120000, name: 'Haste' },
  powerup_invis: { kind: 'powerup', powerup: 'invis', respawn: 120000, name: 'Invisibility' },
  powerup_regen: { kind: 'powerup', powerup: 'regen', respawn: 120000, name: 'Regeneration' },
  powerup_flight: { kind: 'powerup', powerup: 'flight', respawn: 120000, name: 'Flight' },
};

export const ITEM_MINS = [-15, -15, -15];
export const ITEM_MAXS = [15, 15, 15];

// Q_random / Q_crandom from q_math.c — deterministic so clients and the
// server agree on the shotgun pattern.
function makeRng(seed) {
  let s = seed >>> 0;
  const random = () => {
    s = (Math.imul(69069, s) + 1) >>> 0;
    return (s & 0xffff) / 0x10000;
  };
  return { random, crandom: () => 2.0 * (random() - 0.5) };
}

// Muzzle point like CalcMuzzlePoint: eye position pushed 14 units forward.
export function muzzlePoint(origin, viewheight, angles) {
  const forward = [0, 0, 0], right = [0, 0, 0], up = [0, 0, 0];
  AngleVectors(angles, forward, right, up);
  const m = [
    origin[0] + forward[0] * 14,
    origin[1] + forward[1] * 14,
    origin[2] + viewheight + forward[2] * 14,
  ];
  return { muzzle: m, forward, right, up };
}

// A bullet's far end: 8192 * 16 ahead, pushed r along right and u along up
const spreadEnd = (muzzle, forward, right, up, r, u) => [
  muzzle[0] + forward[0] * 8192 * 16 + right[0] * r + up[0] * u,
  muzzle[1] + forward[1] * 8192 * 16 + right[1] * r + up[1] * u,
  muzzle[2] + forward[2] * 8192 * 16 + right[2] * r + up[2] * u,
];

// End points of every shotgun pellet (ShotgunPattern).
export function shotgunPattern(muzzle, forward, right, up, seed) {
  const rng = makeRng(seed);
  const ends = [];
  const w = WEAPONS.sg;
  for (let i = 0; i < w.pellets; i++) {
    const r = rng.crandom() * w.spread * 16;
    const u = rng.crandom() * w.spread * 16;
    ends.push(spreadEnd(muzzle, forward, right, up, r, u));
  }
  return ends;
}

// Machine gun bullet end point (Bullet_Fire): random point in a disc.
export function machinegunEnd(muzzle, forward, right, up, seed) {
  const rng = makeRng(seed);
  const spread = WEAPONS.mg.spread;
  const a = rng.random() * Math.PI * 2;
  const u = Math.sin(a) * rng.crandom() * spread * 16;
  const r = Math.cos(a) * rng.crandom() * spread * 16;
  return spreadEnd(muzzle, forward, right, up, r, u);
}

// Initial missile trajectory (fire_rocket / fire_grenade): trDelta snapped
// to integers, trTime pushed back by the missile prestep. Grenades are
// aimed slightly upwards and fall with gravity.
// Dropped weapons (TossClientItems / LaunchItem / G_BounceItem): thrown
// 150 forward and 200 (+-50) up, bouncing at half speed until it rests on
// the floor. Simulated once when dropped; the result is a list of
// [ms, x, y, z] keyframes that server and clients both play back.
export const DROP_TIME = 30000;            // dropped items vanish after this
const DROP_MINS = [-12, -12, -24];         // rests at the same height as map items
const DROP_MAXS = [12, 12, 12];
export function simulateDrop(world, origin, yaw, rnd = Math.random) {
  const y = yaw * Math.PI / 180;
  const v = [Math.cos(y) * 150, Math.sin(y) * 150, 200 + (rnd() * 2 - 1) * 50];
  let p = [origin[0], origin[1], origin[2]];
  // start inside the level even if the body is against a wall
  if (world.trace(p, p, DROP_MINS, DROP_MAXS).startsolid) p = [p[0], p[1], p[2] + 16];
  const keys = [[0, ...p]];
  const dt = 0.05;
  for (let t = dt; t < 4; t += dt) {
    v[2] -= 800 * dt;
    const np = [p[0] + v[0] * dt, p[1] + v[1] * dt, p[2] + v[2] * dt];
    const tr = world.trace(p, np, DROP_MINS, DROP_MAXS);
    if (tr.startsolid) break;
    p = [tr.endpos[0], tr.endpos[1], tr.endpos[2]];
    if (tr.fraction < 1) {
      const n = tr.normal;
      const d = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
      for (let k = 0; k < 3; k++) v[k] = (v[k] - 2 * d * n[k]) * 0.5;
      // G_BounceItem: stop once it's slow on a floor
      if (n[2] > 0.7 && v[2] < 40) { keys.push([Math.round(t * 1000), ...p]); return keys; }
    }
    keys.push([Math.round(t * 1000), ...p]);
  }
  return keys;
}
export function dropPosition(keys, ms) {
  if (ms <= 0) return keys[0].slice(1);
  for (let i = 1; i < keys.length; i++) {
    if (keys[i][0] >= ms) {
      const a = keys[i - 1], b = keys[i];
      const f = (ms - a[0]) / Math.max(1, b[0] - a[0]);
      return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f];
    }
  }
  return keys[keys.length - 1].slice(1);
}

export function missileTrajectory(kind, muzzle, forward, time) {
  let dir = forward;
  let s = missileWeapon(kind).speed;
  if (kind === 'grenade') {
    dir = [forward[0], forward[1], forward[2] + 0.2];
    const l = Math.hypot(dir[0], dir[1], dir[2]);
    dir = dir.map((v) => v / l);
  }
  return {
    type: kind === 'grenade' ? 'gravity' : 'linear',
    base: [...muzzle],
    delta: [Math.round(dir[0] * s), Math.round(dir[1] * s), Math.round(dir[2] * s)],
    time: time - MISSILE_PRESTEP_TIME,
  };
}

const DEFAULT_GRAVITY = 800;

export function evalTrajectory(tr, time, out = [0, 0, 0]) {
  if (tr.type === 'still') { out[0] = tr.base[0]; out[1] = tr.base[1]; out[2] = tr.base[2]; return out; }
  const dt = (time - tr.time) * 0.001;
  out[0] = tr.base[0] + tr.delta[0] * dt;
  out[1] = tr.base[1] + tr.delta[1] * dt;
  out[2] = tr.base[2] + tr.delta[2] * dt;
  if (tr.type === 'gravity') out[2] -= 0.5 * DEFAULT_GRAVITY * dt * dt;
  return out;
}

export function evalTrajectoryDelta(tr, time) {
  if (tr.type === 'still') return [0, 0, 0];
  const dt = (time - tr.time) * 0.001;
  const v = [tr.delta[0], tr.delta[1], tr.delta[2]];
  if (tr.type === 'gravity') v[2] -= DEFAULT_GRAVITY * dt;
  return v;
}

// Railgun: trace through up to maxHits bodies (weapon_railgun_fire unlinks
// each hit entity and traces again). Returns {end, normal, hitWorld, hits}.
export function railTrace(world, muzzle, forward, bodies, passId) {
  const w = WEAPONS.rg;
  const end = [muzzle[0] + forward[0] * w.range, muzzle[1] + forward[1] * w.range, muzzle[2] + forward[2] * w.range];
  const remaining = [...bodies];
  const hits = [], parts = [], points = [];
  let tr;
  for (;;) {
    // nearest first: each pass stops at the closest box left
    tr = traceShot(world, muzzle, end, remaining, passId);
    if (tr.entityNum < 0) break;
    hits.push(tr.entityNum);
    parts.push(tr.part);
    points.push([...tr.endpos]);
    remaining.splice(remaining.findIndex((b) => b.id === tr.entityNum), 1);
    if (hits.length >= w.maxHits) {
      tr = world.trace(muzzle, end, undefined, undefined, null, -1, MASK_SHOT); // the slug carries on to the wall
      break;
    }
  }
  return { end: [...tr.endpos], normal: [...tr.normal], hitWorld: tr.fraction < 1, hits, parts, points };
}

// One simulation step of a missile (G_RunMissile / G_BounceMissile), shared
// by the server and the owner's client-side prediction.
// m: {kind, tr, pos, lastT, born}. Returns null, {explode, pos, hit} or {bounce}.
export function stepMissile(m, t, world, bodies, ownerId) {
  const next = evalTrajectory(m.tr, t);
  // missiles hit the Q3 box like every shot, and (as in Q3 / Unlagged) are
  // not rewound: lag compensation is for hitscan
  const tr = traceShot(world, m.pos, next, bodies, ownerId, true);
  if (tr.fraction < 1 || tr.startsolid) {
    if (tr.entityNum >= 0) return { explode: true, pos: [...tr.endpos], hit: tr.entityNum, part: tr.part };
    if (m.kind === 'grenade' && !tr.allsolid) {
      // reflect the velocity at the moment of impact and lose 35% (EF_BOUNCE_HALF)
      const hitTime = m.lastT + (t - m.lastT) * tr.fraction;
      const vel = evalTrajectoryDelta(m.tr, hitTime);
      const n = tr.normal;
      const dot = vel[0] * n[0] + vel[1] * n[1] + vel[2] * n[2];
      const nv = [(vel[0] - 2 * dot * n[0]) * 0.65, (vel[1] - 2 * dot * n[1]) * 0.65, (vel[2] - 2 * dot * n[2]) * 0.65];
      if (n[2] > 0.2 && Math.hypot(nv[0], nv[1], nv[2]) < 40) {
        m.pos = [...tr.endpos];
        m.tr = { type: 'still', base: [...tr.endpos], delta: [0, 0, 0], time: t };
      } else {
        m.pos = [tr.endpos[0] + n[0], tr.endpos[1] + n[1], tr.endpos[2] + n[2]];
        m.tr = { type: 'gravity', base: [...m.pos], delta: nv.map(Math.round), time: t };
      }
      m.lastT = t;
      if (t - m.born >= WEAPONS.gl.fuse) return { explode: true, pos: m.pos, hit: null };
      return { bounce: true };
    }
    return { explode: true, pos: [...tr.endpos], hit: null };
  }
  m.pos = next;
  m.lastT = t;
  if (m.kind === 'grenade' && t - m.born >= WEAPONS.gl.fuse) return { explode: true, pos: m.pos, hit: null };
  if (t - m.born > (missileWeapon(m.kind).lifetime || ROCKET_LIFETIME)) return { explode: true, pos: m.pos, hit: null };
  return null;
}

// Damage / splash parameters for a missile kind
export function missileWeapon(kind) {
  return kind === 'grenade' ? WEAPONS.gl : kind === 'plasma' ? WEAPONS.pg : kind === 'bfg' ? WEAPONS.bfg : WEAPONS.rl;
}

// Gauntlet (CheckGauntletAttack): a short trace; returns the hit body id or -1.
export function gauntletTrace(world, muzzle, forward, bodies, passId, range = WEAPONS.gt.range) {
  const end = [muzzle[0] + forward[0] * range, muzzle[1] + forward[1] * range, muzzle[2] + forward[2] * range];
  return traceShot(world, muzzle, end, bodies, passId).entityNum;
}

// Splash damage points for a body box (G_RadiusDamage). Returns 0 if out
// of range, else {points, dir} where dir is the (unnormalized) knockback
// direction with the Q3 +24 lift.
export function radiusDamage(origin, bodyOrigin, mins, maxs, damage, radius) {
  const v = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const absmin = bodyOrigin[i] + mins[i];
    const absmax = bodyOrigin[i] + maxs[i];
    if (origin[i] < absmin) v[i] = absmin - origin[i];
    else if (origin[i] > absmax) v[i] = origin[i] - absmax;
    else v[i] = 0;
  }
  const dist = Math.hypot(v[0], v[1], v[2]);
  if (dist >= radius) return null;
  const points = Math.floor(damage * (1.0 - dist / radius));
  const dir = [bodyOrigin[0] - origin[0], bodyOrigin[1] - origin[1], bodyOrigin[2] - origin[2] + 24];
  return { points, dir };
}

// Knockback is Q3's g_knockback everywhere, except Rocket Arena: there
// explosions shove harder (rockets most, with a bigger blast too) and
// plasma keeps Q3's value so plasma climbing behaves as in Q3.
const RA_KNOCKBACK = { rl: 1.8, gl: 1.35, bfg: 1.2 };
const RA_ROCKET = { splashRadius: 160 };
export const splashRadiusFor = (w, mode) => (mode === 'ra' && w.id === 'rl' ? RA_ROCKET.splashRadius : w.splashRadius);
export const knockbackScale = (mod, mode) => (mode === 'ra' ? RA_KNOCKBACK[mod] || 1 : 1);

// Knockback velocity (G_Damage). `dir` need not be normalized.
export function knockbackVelocity(dir, damage, scale = 1) {
  let knockback = damage;
  if (knockback > 200) knockback = 200;
  knockback *= scale;
  if (knockback <= 0) return null;
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  if (!len) return null;
  const s = G_KNOCKBACK * knockback / 200 / len;
  let t = knockback * 2;
  if (t < 50) t = 50;
  if (t > 200) t = 200;
  return { kvel: [dir[0] * s, dir[1] * s, dir[2] * s], time: t };
}

// Jump pad launch velocity (AimAtTarget in g_trigger.c).
export function jumpPadVelocity(padCenter, target, gravity = 800) {
  const height = target[2] - padCenter[2];
  const time = Math.sqrt(height / (0.5 * gravity));
  const dir = [target[0] - padCenter[0], target[1] - padCenter[1], 0];
  const dist = Math.hypot(dir[0], dir[1]);
  const v = [0, 0, time * gravity];
  if (dist > 0) {
    v[0] = dir[0] / dist * (dist / time);
    v[1] = dir[1] / dist * (dist / time);
  }
  return v;
}

export function boxesOverlap(aMin, aMax, bMin, bMax) {
  return aMin[0] <= bMax[0] && aMax[0] >= bMin[0] &&
    aMin[1] <= bMax[1] && aMax[1] >= bMin[1] &&
    aMin[2] <= bMax[2] && aMax[2] >= bMin[2];
}
