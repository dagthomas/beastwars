// Bots, ported from the Quake 3 bot AI (code/game/ai_dmq3.c, ai_main.c,
// ai_dmnet.c and botlib/be_ai_goal.c). A BotController drives one player in
// a Room exactly like a remote client would: it simulates its own movement
// with the Q3 pmove and sends 'st' / 'fire' / 'respawn' messages through
// room.onMessage, so all game rules apply unchanged. Runs on the Node
// server and inside the browser's solo worker alike.
//
// What follows Q3:
//  - characteristics per skill (reaction time, aim accuracy/skill per
//    weapon, view factor/max change, attack skill, jumper, croucher, fire
//    throttle, alertness), the knobs Q3's bot character files set
//  - BotFindEnemy: sight range from alertness, a view cone that widens with
//    distance, 360 degrees when hurt or the target is shooting, ignoring
//    enemies that look away when the bot would rather retreat
//  - BotAimAtEnemy: enemy velocity sampled every 0.5 s, accuracy penalty
//    for direction changes, projectile lead (movement prediction at high aim
//    skill), aiming at the feet with splash weapons, random error scaled by
//    (1 - accuracy)
//  - BotChangeViewAngles: view turns at (angle diff x view factor), capped
//    by the max change per second
//  - BotCheckAttack: reaction time, fire throttle, gauntlet range, fov
//    check, clear line, no firing splash weapons into a nearby wall
//  - BotAttackMove: strafing that flips at random, closing or backing off
//    around the ideal attack distance, jumps and crouches from the jumper /
//    croucher characteristics
//  - BotAggression / BotWantsToRetreat / BotWantsToChase and the fight /
//    retreat / chase / seek nodes
//  - BotChooseLTGItem: item weight divided by the travel time to it, with
//    avoid times after a goal is taken
//  - routing over a reachability graph (shared/nav.js) in place of AAS
//
// Ported from the Quake III Arena source code, Copyright (C) 1999-2005 Id
// Software, Inc., and changed for Beastwars. GPL-2.0-or-later: see LICENSE
// and NOTICE.md.

import { MASK_SHOT } from './collision.js';
import { aimPoint, hitTop, hitBox } from './hitbox.js';
import {
  Pmove, createPlayerState, createUserCmd, ENTITYNUM_NONE, PM_NORMAL, PM_DEAD,
  PMF_TIME_KNOCKBACK, PMF_JUMP_HELD, PMF_DUCKED,
} from './pmove.js';
import { WEAPONS, ITEMS, MISSILE_KIND, HASTE_FACTOR, MAX_AMMO, boxesOverlap } from './game.js';
import { getNav, LINK_JUMP, LINK_PLAT } from './nav.js';
import { restWorld, POS1 } from './movers.js';
import { sameTeam, ctfGoal, thawGoal } from './modes.js';

export const BOT_NAMES = ['Grizzle', 'Vex', 'Bristle', 'Nibbles', 'Sable', 'Tusko', 'Quill', 'Rook', 'Mako', 'Pip', 'Brutus', 'Juniper', 'Fennec', 'Ozzy', 'Marrow', 'Kiki'];
export const BOT_SKILLS = ['Easy', 'Normal', 'Hard', 'Nightmare'];

// Characteristics by skill, named after chars.h. Q3 interpolates these from
// the bot's character file by skill level; these sit in the same ranges.
const CHARACTERS = [
  { reaction: 0.9, aimAccuracy: 0.25, aimSkill: 0.2, viewFactor: 0.25, viewMaxChange: 150, attackSkill: 0.15, jumper: 0.1, croucher: 0.3, fireThrottle: 0.35, alertness: 0.25 },
  { reaction: 0.55, aimAccuracy: 0.5, aimSkill: 0.5, viewFactor: 0.45, viewMaxChange: 260, attackSkill: 0.45, jumper: 0.35, croucher: 0.15, fireThrottle: 0.65, alertness: 0.5 },
  { reaction: 0.3, aimAccuracy: 0.72, aimSkill: 0.82, viewFactor: 0.7, viewMaxChange: 450, attackSkill: 0.75, jumper: 0.6, croucher: 0.1, fireThrottle: 0.85, alertness: 0.8 },
  { reaction: 0.12, aimAccuracy: 0.9, aimSkill: 0.97, viewFactor: 0.95, viewMaxChange: 900, attackSkill: 1, jumper: 0.85, croucher: 0.05, fireThrottle: 1, alertness: 1 },
];
// CHARACTERISTIC_AIM_ACCURACY_<weapon>, relative to the base accuracy
const WEAPON_ACCURACY = { gt: 1, mg: 1, sg: 1.1, gl: 0.8, rl: 0.9, lg: 0.95, rg: 0.85, pg: 1, bfg: 1 };
// CHARACTERISTIC_AIM_SKILL_<weapon>: only projectile weapons have one
const WEAPON_AIM_SKILL = { gl: 0.9, rl: 1, pg: 1, bfg: 1 };

const THINK_MS = 100;         // bot_thinktime
const IDEAL_ATTACKDIST = 140;
const VIEWHEIGHT = 26;
const MINS = [-15, -15, -24];
const MAXS = [15, 15, 32];

const rad = (d) => d * Math.PI / 180;
const deg = (r) => r * 180 / Math.PI;
const angleMod = (a) => ((a % 360) + 360) % 360;
const angDiff = (a, b) => ((b - a) % 360 + 540) % 360 - 180; // b - a in [-180, 180)
const random = Math.random;
const crandom = () => 2 * (Math.random() - 0.5);
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function vectoangles(v) {
  const yaw = deg(Math.atan2(v[1], v[0]));
  const pitch = -deg(Math.atan2(v[2], Math.hypot(v[0], v[1])));
  return [pitch, angleMod(yaw)];
}
function inFieldOfVision(view, fov, angles) {
  for (let i = 0; i < 2; i++) if (Math.abs(angDiff(view[i], angles[i])) > fov * 0.5) return false;
  return true;
}

// Q3's fuzzy weapon weights reduced to what the default weight files do:
// preference by range (ammo is checked separately)
function weaponWeight(w, dist) {
  switch (w) {
    case 'gt': return dist < 80 ? 30 : 1;
    case 'mg': return 40;
    case 'sg': return dist < 250 ? 100 : dist < 500 ? 45 : 15;
    case 'gl': return dist > 150 && dist < 600 ? 55 : 20;
    case 'rl': return dist < 120 ? 30 : 90;
    case 'lg': return dist < 700 ? 95 : 5;
    case 'rg': return dist > 300 ? 100 : 60;
    case 'pg': return dist < 600 ? 80 : 40;
    case 'bfg': return dist < 150 ? 20 : 110;
    default: return 0;
  }
}

export class BotController {
  constructor(room, player, client, skillLevel = 1) {
    this.room = room;
    this.p = player;
    this.client = client;
    this.skill = Math.max(0, Math.min(3, skillLevel | 0));
    this.c = CHARACTERS[this.skill];
    this.ps = createPlayerState();
    this.cmd = createUserCmd();
    this.spawnCount = -1;
    this.acc = 0;
    this.now = 0;
    this.nextThink = 0;
    this.cid = 1;
    this.tp = 0;
    this.lgOn = false;
    this.respawnAt = 0;
    this.padTouch = new Set();
    this.resetState();
  }

  resetState() {
    this.enemy = null;
    this.enemySightTime = 0;
    this.enemyVisibleTime = 0;
    this.enemyVisible = false;
    this.lastEnemyOrigin = null;
    this.enemyPositionTime = 0;
    this.enemyVelocity = [0, 0, 0];
    this.enemyOrigin = [0, 0, 0];
    this.chaseUntil = 0;
    this.aimTarget = null;
    this.ideal = [0, this.cmd.angles[1] || 0];
    this.node = 'seek';
    this.goal = null;
    this.route = null;
    this.routeI = 0;
    this.routeT = 0;
    this.avoid = new Map(); // item index -> time until which it's avoided
    this.stuck = { t: this.now, pos: [0, 0, 0], since: 0 };
    this.moveDir = null;
    this.jumpNow = false;
    this.crouch = false;
    this.flyUp = 0;
    this.strafeRight = false;
    this.attackStrafeTime = 0;
    this.attackCrouchUntil = 0;
    this.attackJumpUntil = 0;
    this.throttleWait = 0;
    this.throttleShoot = 0;
    this.wantFire = false;
    this.lastHealth = 100;
    this.weaponChangeTime = 0;
    this.teleportTime = 0;
    this.weapon = this.p.w;
    this.nextFire = 0;
  }

  // knockback sent by the room (same message a real client gets)
  onKick(v, t) {
    const ps = this.ps;
    ps.velocity[0] += v[0]; ps.velocity[1] += v[1]; ps.velocity[2] += v[2];
    if (!ps.pm_time) { ps.pm_time = t; ps.pm_flags |= PMF_TIME_KNOCKBACK; }
  }

  send(msg) { this.room.onMessage(this.client, msg); }

  // the reachability graph, once it's built
  get nav() {
    const nav = getNav(this.room.map, this.navWorld());
    return nav.ready ? nav : null;
  }

  // the graph is built with plats down and walk-up doors open (movers.js)
  navWorld() {
    const w = this.room.world;
    return w.base ? restWorld(this.room.map, w.base, { doors: 'nav' }) : w;
  }

  tick(t, dtMs) {
    const p = this.p, ps = this.ps;
    this.now = t;
    // build the graph a slice at a time (shared by every bot on the map):
    // one slice per room tick, not one per bot, so the tick stays short
    const nav = getNav(this.room.map, this.navWorld());
    if (!nav.ready && nav.slicedAt !== t) { nav.slicedAt = t; nav.step(3); }

    if (p.spawnCount !== this.spawnCount) {
      // (re)spawned by the room: take its position
      this.spawnCount = p.spawnCount;
      ps.origin[0] = p.o[0]; ps.origin[1] = p.o[1]; ps.origin[2] = p.o[2];
      ps.velocity.fill(0);
      ps.pm_type = PM_NORMAL; ps.pm_flags = 0; ps.pm_time = 0; ps.health = 100;
      ps.groundEntityNum = ENTITYNUM_NONE;
      this.cmd.angles = [0, p.a[1], 0];
      this.resetState();
      this.respawnAt = 0;
    }
    if (p.dead) {
      ps.pm_type = PM_DEAD;
      this.lgOn = false;
      if (!this.respawnAt) this.respawnAt = t + 1800 + random() * 1400;
      if (t >= this.respawnAt) { this.respawnAt = t + 1000; this.send({ type: 'respawn' }); }
      return;
    }
    if (this.room.intermissionUntil) return;

    if (t >= this.nextThink) {
      this.nextThink = t + THINK_MS;
      this.think(t, THINK_MS / 1000);
    }
    // ride the plat under us, get shoved by a door (G_MoverPush); a mover
    // we can't be pushed out of the way of is blocked by us
    const movers = this.room.movers;
    if (movers) {
      const b = movers.pushPlayer(ps);
      if (b >= 0) this.room.moverBlocked(p, b);
    }
    // physics in 8 ms steps, like a 125 fps client
    this.acc += dtMs;
    while (this.acc >= 8) {
      this.acc -= 8;
      this.changeViewAngles(0.008);
      this.steer();
      const cmd = this.cmd;
      cmd.serverTime = ps.commandTime + 8;
      ps.speed = p.powerups?.haste > t ? 320 * HASTE_FACTOR : 320;
      ps.flight = p.powerups?.flight > t;
      ps.promode = !!this.room.settings.promode;
      Pmove({ ps, cmd, world: this.room.world, bodies: this.room.moveBodies(p.id) });
      this.touchTriggers(t);
    }
    if (ps.origin[2] < -4000) this.send({ type: 'fall', kind: 'far' });
    this.fireLogic(t);
    this.send({
      type: 'st', n: p.spawnCount,
      o: [ps.origin[0], ps.origin[1], ps.origin[2]], v: [ps.velocity[0], ps.velocity[1], ps.velocity[2]],
      a: [this.cmd.angles[0], this.cmd.angles[1]], fl: ps.pm_flags & PMF_DUCKED ? 1 : 0,
      gr: ps.groundEntityNum !== ENTITYNUM_NONE ? 1 : 0, w: this.weapon, lg: this.lgOn ? 1 : 0, tp: this.tp, ct: t,
    });
  }

  touchTriggers(t) {
    const ps = this.ps, map = this.room.map;
    const pmin = [ps.origin[0] + MINS[0], ps.origin[1] + MINS[1], ps.origin[2] + MINS[2]];
    const pmax = [ps.origin[0] + MAXS[0], ps.origin[1] + MAXS[1], ps.origin[2] + MAXS[2]];
    (map.jumppads || []).forEach((pad, i) => {
      const touching = boxesOverlap(pmin, pmax, pad.min, pad.max);
      if (touching && !this.padTouch.has(i)) {
        if (pad.aimed) ps.velocity.set(pad.velocity);
        else {
          const sp = Math.hypot(ps.velocity[0], ps.velocity[1]);
          const want = Math.min(450, Math.hypot(pad.velocity[0], pad.velocity[1]));
          if (sp > 10) { const k = Math.max(sp, want) / sp; ps.velocity[0] *= k; ps.velocity[1] *= k; } else { ps.velocity[0] = ps.velocity[1] = 0; }
          ps.velocity[2] = pad.velocity[2];
        }
        ps.groundEntityNum = ENTITYNUM_NONE;
      }
      if (touching) this.padTouch.add(i); else this.padTouch.delete(i);
    });
    for (const tp of map.teleports || []) {
      if (!boxesOverlap(pmin, pmax, tp.min, tp.max)) continue;
      ps.origin[0] = tp.dest[0]; ps.origin[1] = tp.dest[1]; ps.origin[2] = tp.dest[2];
      const y = rad(tp.yaw);
      ps.velocity[0] = Math.cos(y) * 400; ps.velocity[1] = Math.sin(y) * 400; ps.velocity[2] = 0;
      ps.pm_time = 160; ps.pm_flags |= PMF_TIME_KNOCKBACK;
      this.cmd.angles[1] = tp.yaw;
      this.ideal[1] = tp.yaw;
      this.tp++;
      this.teleportTime = t;
      this.route = null; // replan from the destination
      break;
    }
  }

  eye(o = this.ps.origin) { return [o[0], o[1], o[2] + VIEWHEIGHT]; }

  // BotEntityVisible: inside the view cone and a clear line to the body
  visible(q, fov) {
    const e = this.eye();
    const target = [q.o[0], q.o[1], q.o[2] + 8];
    if (fov < 360 && !inFieldOfVision(this.cmd.angles, fov, vectoangles(sub(target, e)))) return false;
    const w = this.room.world;
    if (w.trace(e, target, undefined, undefined, null, -1, MASK_SHOT).fraction === 1) return true;
    // head peeking over cover
    return w.trace(e, [q.o[0], q.o[1], q.o[2] + VIEWHEIGHT], undefined, undefined, null, -1, MASK_SHOT).fraction === 1;
  }

  isShooting(q, t) { return q.lg || (q.lastFire && t - q.lastFire < 500); }

  // ------------------------------------------------------------ inventory
  hasWeapon(w) {
    const p = this.p;
    return p.weapons.has(w) && (WEAPONS[w].infinite || p.ammo[w] > 0);
  }

  // BotAggression (ai_dmq3.c)
  aggression(enemy) {
    const p = this.p, ps = this.ps;
    const has = (w, n) => p.weapons.has(w) && (p.ammo[w] || 0) > n;
    if (p.powerups?.quad > this.now) {
      if (this.weapon !== 'gt' || (enemy && Math.hypot(enemy.o[0] - ps.origin[0], enemy.o[1] - ps.origin[1]) < 80)) return 70;
    }
    if (enemy && enemy.o[2] - ps.origin[2] > 200) return 0;
    if (p.health < 60) return 0;
    if (p.health < 80 && p.armor < 40) return 0;
    if (has('bfg', 7)) return 100;
    if (has('rg', 5)) return 95;
    if (has('lg', 50)) return 90;
    if (has('rl', 5)) return 90;
    if (has('pg', 40)) return 85;
    if (has('gl', 10)) return 80;
    if (has('sg', 10)) return 50;
    return 0;
  }
  wantsToRetreat(enemy) { return this.aggression(enemy) < 50; }
  wantsToChase(enemy) { return this.aggression(enemy) > 50; }

  // ------------------------------------------------------------ brain
  think(t, thinktime) {
    const p = this.p, ps = this.ps;
    this.findEnemy(t);
    const enemy = this.enemy;
    if (enemy) {
      this.enemyVisible = this.visible(enemy, 360);
      if (this.enemyVisible) {
        this.enemyVisibleTime = t;
        this.lastEnemyOrigin = [...enemy.o];
      }
    } else {
      this.enemyVisible = false;
    }

    // the AINode_* state machine: fight, retreat, chase or seek
    if (enemy && this.enemyVisible) {
      // a flag carrier never stops to duel: it runs home, shooting back
      this.node = this.wantsToRetreat(enemy) || this.p.carrying ? 'retreat' : 'fight';
      this.chaseUntil = 0;
    } else if (enemy && this.node !== 'chase' && t - this.enemyVisibleTime < 400 && this.wantsToChase(enemy)) {
      // lost sight: go to where it was last seen, for up to 10 seconds
      this.node = 'chase';
      this.chaseUntil = t + 10000;
      this.goal = { origin: this.lastEnemyOrigin, item: -1, until: this.chaseUntil };
      this.route = null;
    } else if (this.node === 'chase' && enemy && t < this.chaseUntil) {
      // keep chasing
    } else {
      if (enemy && t - this.enemyVisibleTime > 3000) this.enemy = null;
      if (this.node === 'chase') this.goal = null;
      this.node = 'seek';
    }

    // BotChooseBestFightWeapon
    const dist = this.enemy ? len(sub(this.enemy.o, ps.origin)) : 500;
    const want = this.chooseWeapon(dist);
    if (want !== this.weapon) {
      this.weapon = want;
      this.weaponChangeTime = t;
      this.nextFire = Math.max(this.nextFire, t + 450); // the weapon switch
    }

    // aim at the enemy, or look where we're going
    this.aimTarget = null;
    if (this.enemy && (this.enemyVisible || this.node === 'chase')) this.aimAtEnemy(t);

    // move
    this.moveDir = null;
    this.crouch = false;
    if (this.node === 'fight') {
      this.attackMove(t, thinktime, this.enemy, dist);
    } else {
      // seek, or retreat: keep collecting items while shooting back
      if (this.node !== 'chase') this.seekGoal(t);
      else if (this.lastEnemyOrigin && len(sub(this.lastEnemyOrigin, ps.origin)) < 48) this.chaseUntil = t; // nobody here
      this.moveToGoal(t);
      this.waypoint(true);
    }
    if (!this.aimTarget) {
      const d = this.headingNow();
      if (d) this.ideal = [0, deg(Math.atan2(d[1], d[0]))];
    }
    // flight powerup: rise to enemies above, sink to goals below
    if (ps.flight) {
      const tz = this.enemy && this.enemyVisible ? this.enemy.o[2] : this.goal?.origin[2] ?? ps.origin[2];
      this.flyUp = tz > ps.origin[2] + 40 ? 1 : tz < ps.origin[2] - 40 ? -1 : 0;
    }

    this.checkAttack(t);
    this.lastHealth = p.health;
  }

  // BotFindEnemy
  findEnemy(t) {
    const p = this.p, ps = this.ps, room = this.room;
    const cur = this.enemy && !this.enemy.dead && room.players.get(this.enemy.id) === this.enemy ? this.enemy : null;
    if (!cur) this.enemy = null;
    const healthDecrease = this.lastHealth > p.health;
    const curDist2 = cur ? dot(sub(cur.o, ps.origin), sub(cur.o, ps.origin)) : 0;
    const sight = 900 + this.c.alertness * 4000;
    for (const q of room.players.values()) {
      if (q === p || q === cur || q.dead || sameTeam(room, p, q)) continue;
      // invisible and not shooting: can't be seen
      if (q.powerups?.invis > t && !this.isShooting(q, t)) continue;
      const d = sub(q.o, ps.origin);
      const d2 = dot(d, d);
      if (cur && d2 > curDist2) continue;
      if (d2 > sight * sight) continue;
      let fov;
      if (!cur && (healthDecrease || this.isShooting(q, t))) fov = 360;
      else fov = 90 + 90 - (90 - Math.min(d2, 810 * 810) / (810 * 9));
      if (!this.visible(q, fov)) continue;
      // an enemy looking the other way: leave it be if we'd rather retreat
      if (!cur && d2 > 100 * 100 && !healthDecrease && !this.isShooting(q, t)) {
        if (!inFieldOfVision(q.a, 90, vectoangles(sub(ps.origin, q.o))) && this.wantsToRetreat(q)) continue;
      }
      this.enemy = q;
      this.enemySightTime = cur ? t - 2000 : t;
      this.enemyVisibleTime = t;
      this.lastEnemyOrigin = [...q.o];
      if (this.node === 'chase') this.node = 'seek';
      return true;
    }
    return false;
  }

  chooseWeapon(dist) {
    // a little hysteresis so it doesn't flip-flop at range boundaries
    let best = this.weapon && this.hasWeapon(this.weapon) ? this.weapon : null;
    let bw = best ? weaponWeight(best, dist) + 5 : -1;
    for (const w of this.p.weapons) {
      if (!this.hasWeapon(w)) continue;
      const wt = weaponWeight(w, dist);
      if (wt > bw) { bw = wt; best = w; }
    }
    return best || this.p.w;
  }

  // BotAimAtEnemy
  aimAtEnemy(t) {
    const ps = this.ps, enemy = this.enemy, c = this.c, w = this.weapon;
    const aimSkill = c.aimSkill * (WEAPON_AIM_SKILL[w] ?? 1);
    let aimAccuracy = Math.min(1, c.aimAccuracy * (WEAPON_ACCURACY[w] ?? 1));
    // the best aimers wait out (half) their reaction time before tracking
    if (aimSkill > 0.95) {
      const reaction = 500 * c.reaction;
      if (this.enemySightTime > t - reaction || this.teleportTime > t - reaction) return;
    }
    if (aimAccuracy <= 0) aimAccuracy = 0.0001;
    if (enemy.powerups?.invis > t && random() > 0.1) aimAccuracy *= 0.4;

    const enemyVel = enemy.v || [0, 0, 0];
    // sample the enemy's movement every half second
    if (this.enemyPositionTime < t) {
      this.enemyPositionTime = t + 500;
      this.enemyVelocity = [...enemyVel];
      this.enemyOrigin = [...enemy.o];
    }
    // worse aim right after the enemy changes direction
    if (aimSkill < 0.9) {
      const moved = sub(enemy.o, this.enemyOrigin);
      if (dot(moved, moved) > 48 * 48 && dot(this.enemyVelocity, enemyVel) < 0) aimAccuracy *= 0.7;
    }

    const world = this.room.world;
    const start = this.eye();
    let best;
    if (this.enemyVisible) {
      // the middle of the chest of the hit rig (shared/hitbox.js): not the
      // box's centre, which a crouched beast's torso sits well below
      const ducked = !!(enemy.fl & 1);
      best = aimPoint(enemy.o, ducked, undefined, hitTop(enemy.appearance, ducked));
      // chest blocked: aim higher
      if (world.trace(start, best, [-4, -4, -4], [4, 4, 4], null, -1, MASK_SHOT).fraction < 1) best[2] += 16;
      const speed = MISSILE_KIND[w] ? WEAPONS[w].speed : 0;
      if (speed) {
        const dist = len(sub(best, ps.origin));
        const moved = sub(enemy.o, this.enemyOrigin);
        // don't lead an enemy that isn't going anywhere
        if (!(dist > 100 && dot(moved, moved) < 32 * 32)) {
          const time = dist / speed;
          if (aimSkill > 0.8) {
            // AAS_PredictClientMovement: run the enemy's movement forward
            best = aimPoint(this.predictMovement(enemy, time), ducked, undefined, hitTop(enemy.appearance, ducked));
          } else if (aimSkill > 0.4) {
            // straight-line lead on the horizontal velocity
            best[0] += enemyVel[0] * time;
            best[1] += enemyVel[1] * time;
          }
        }
      }
      // splash weapons: aim at the feet of an enemy on the ground
      if (aimSkill > 0.6 && WEAPONS[w].splashRadius && enemy.o[2] < ps.origin[2] + 16) {
        const down = world.trace(enemy.o, [enemy.o[0], enemy.o[1], enemy.o[2] - 64], undefined, undefined, null, -1, MASK_SHOT);
        const ground = [best[0], best[1], down.startsolid ? enemy.o[2] - 16 : down.endpos[2] - 8];
        const tr = world.trace(start, ground, undefined, undefined, null, -1, MASK_SHOT);
        if (Math.abs(tr.endpos[2] - ground[2]) < 50 && len(sub(tr.endpos, ground)) < 60 && len(sub(tr.endpos, start)) > 100) {
          const back = world.trace([tr.endpos[0], tr.endpos[1], tr.endpos[2] + 1], enemy.o, undefined, undefined, null, -1, MASK_SHOT);
          if (back.fraction >= 1) best = ground;
        }
      }
      best[0] += 20 * crandom() * (1 - aimAccuracy);
      best[1] += 20 * crandom() * (1 - aimAccuracy);
      best[2] += 10 * crandom() * (1 - aimAccuracy);
    } else {
      // out of sight: keep the view on where it was last seen
      best = [this.lastEnemyOrigin[0], this.lastEnemyOrigin[1], this.lastEnemyOrigin[2] + 8];
    }
    this.aimTarget = best;
    this.ideal = vectoangles(sub(best, start));
  }

  predictMovement(q, time) {
    const ps = createPlayerState();
    ps.origin.set([q.o[0], q.o[1], q.o[2] + 1]);
    ps.velocity.set(q.v || [0, 0, 0]);
    ps.groundEntityNum = q.gr ? 0 : ENTITYNUM_NONE;
    ps.promode = !!this.room.settings.promode;
    const cmd = createUserCmd();
    cmd.angles = [0, q.a?.[1] ?? 0, 0];
    let left = Math.min(1000, time * 1000);
    while (left > 0) {
      const ms = Math.min(25, left);
      left -= ms;
      cmd.serverTime = ps.commandTime + ms;
      Pmove({ ps, cmd, world: this.room.world });
    }
    return [ps.origin[0], ps.origin[1], ps.origin[2]];
  }

  // BotChangeViewAngles (the bot_challenge form: proportional, capped)
  changeViewAngles(thinktime) {
    let factor, maxChange;
    if (this.enemy) { factor = this.c.viewFactor; maxChange = this.c.viewMaxChange; } else { factor = 0.05; maxChange = 360; }
    if (maxChange < 240) maxChange = 240;
    // Q3 applies the factor once per 50 ms server frame; the same per 8 ms
    const f = 1 - Math.pow(1 - factor, thinktime / 0.05);
    maxChange *= thinktime;
    const a = this.cmd.angles;
    for (let i = 0; i < 2; i++) {
      const diff = angDiff(a[i], this.ideal[i]);
      // (floor the speed a little so the last degree doesn't take forever)
      const speed = Math.min(maxChange, Math.max(Math.abs(diff) * f, 20 * thinktime));
      a[i] += Math.sign(diff) * Math.min(speed, Math.abs(diff));
    }
    a[1] = angleMod(a[1]);
    a[0] = Math.max(-85, Math.min(85, a[0] > 180 ? a[0] - 360 : a[0]));
  }

  // BotCheckAttack: whether to pull the trigger until the next think
  checkAttack(t) {
    this.wantFire = false;
    const enemy = this.enemy, c = this.c;
    // (only at an enemy in sight: AINode_Battle_Chase never calls it, the
    // view on where the enemy was last seen is not a target)
    if (!enemy || !this.enemyVisible || !this.aimTarget || enemy.dead) return;
    const reaction = c.reaction * 1000;
    if (this.enemySightTime > t - reaction) return;
    if (this.teleportTime > t - reaction) return;
    if (this.weaponChangeTime > t - 100) return;
    if (this.throttleWait > t) return;
    if (this.throttleShoot < t) {
      // fire in bursts: shoot for (1 - throttle) s, or pause for throttle s
      if (random() > c.fireThrottle) { this.throttleWait = t + c.fireThrottle * 1000; this.throttleShoot = 0; return; }
      this.throttleShoot = t + (1 - c.fireThrottle) * 1000;
      this.throttleWait = 0;
    }
    const eye = this.eye();
    const dir = sub(this.aimTarget, eye);
    const d2 = dot(dir, dir);
    if (this.weapon === 'gt' && d2 > 60 * 60) return;
    if (this.weapon === 'lg' && d2 > 768 * 768) return;
    const fov = d2 < 100 * 100 ? 120 : 50;
    if (!inFieldOfVision(this.cmd.angles, fov, vectoangles(dir))) return;
    const world = this.room.world;
    // something solid well before the target (aiming at the feet ends in
    // the floor on purpose)
    const d = Math.sqrt(d2);
    const tr = world.trace(eye, this.aimTarget, undefined, undefined, null, -1, MASK_SHOT);
    if (tr.fraction * d < d - 24) return;
    // splash weapons: don't fire into a wall right in front of us
    const W = WEAPONS[this.weapon];
    if (W.splashRadius) {
      const a = this.cmd.angles;
      const fwd = [Math.cos(rad(a[1])) * Math.cos(rad(a[0])), Math.sin(rad(a[1])) * Math.cos(rad(a[0])), -Math.sin(rad(a[0]))];
      const end = [eye[0] + fwd[0] * 1000, eye[1] + fwd[1] * 1000, eye[2] + fwd[2] * 1000];
      const bodies = [{ id: enemy.id, ...hitBox(enemy.o, hitTop(enemy.appearance, enemy.fl & 1)) }];
      const ft = world.trace(eye, end, [-8, -8, -8], [8, 8, 8], bodies, -1, MASK_SHOT);
      if (ft.entityNum !== enemy.id && ft.fraction * 1000 < W.splashRadius) {
        const points = (W.splashDamage - 0.5 * ft.fraction * 1000) * 0.5;
        if (points > 0) return;
      }
    }
    this.wantFire = true;
  }

  // BotAttackMove
  attackMove(t, thinktime, enemy, dist) {
    const c = this.c, ps = this.ps;
    const forward = sub(enemy.o, ps.origin);
    forward[2] = 0;
    const fl = Math.hypot(forward[0], forward[1]) || 1;
    forward[0] /= fl; forward[1] /= fl;
    const backward = [-forward[0], -forward[1], 0];
    let movetype = 'walk';
    if (this.attackCrouchUntil < t - 1000) {
      if (random() < c.jumper) movetype = 'jump';
      else if (random() < c.croucher) this.attackCrouchUntil = t + c.croucher * 5000;
    }
    if (this.attackCrouchUntil > t) movetype = 'crouch';
    if (movetype === 'jump') {
      if (this.attackJumpUntil > t) movetype = 'walk';
      else this.attackJumpUntil = t + 1000;
    }
    const attackDist = this.weapon === 'gt' ? 0 : IDEAL_ATTACKDIST;
    const attackRange = this.weapon === 'gt' ? 0 : 40;
    if (c.attackSkill < 0.2) return; // stands and shoots
    if (c.attackSkill <= 0.4) {
      // just keep the ideal distance
      if (dist > attackDist + attackRange) this.moveInDirection(forward, movetype);
      else if (dist < attackDist - attackRange) this.moveInDirection(backward, movetype);
      return;
    }
    this.attackStrafeTime += thinktime;
    let change = 0.4 + (1 - c.attackSkill) * 0.2;
    if (c.attackSkill > 0.7) change += crandom() * 0.2;
    if (this.attackStrafeTime > change && random() > 0.935) {
      this.strafeRight = !this.strafeRight;
      this.attackStrafeTime = 0;
    }
    for (let i = 0; i < 2; i++) {
      let side = [forward[1], -forward[0], 0]; // forward x up
      if (this.strafeRight) side = [-side[0], -side[1], 0];
      if (random() > 0.9) side = [side[0] + backward[0], side[1] + backward[1], 0];
      else if (dist > attackDist + attackRange) side = [side[0] + forward[0], side[1] + forward[1], 0];
      else if (dist < attackDist - attackRange) side = [side[0] + backward[0], side[1] + backward[1], 0];
      if (this.moveInDirection(side, movetype)) return;
      this.strafeRight = !this.strafeRight;
      this.attackStrafeTime = 0;
    }
  }

  // BotMoveInDirection: refuses walls, and ledges into nothing or hurt
  moveInDirection(dir, movetype) {
    const ps = this.ps, world = this.room.world;
    const l = Math.hypot(dir[0], dir[1]) || 1;
    const d = [dir[0] / l, dir[1] / l, 0];
    const o = ps.origin;
    const ahead = [o[0] + d[0] * 48, o[1] + d[1] * 48, o[2]];
    if (world.trace(o, ahead, MINS, MAXS).fraction < 0.5) {
      const up = [o[0], o[1], o[2] + 18]; // a step?
      if (world.trace(up, [ahead[0], ahead[1], up[2]], MINS, MAXS).fraction < 0.5) return false;
    }
    const down = world.trace(ahead, [ahead[0], ahead[1], ahead[2] - 256], MINS, MAXS);
    if (down.fraction === 1 && ps.groundEntityNum !== ENTITYNUM_NONE) return false;
    if (this.inHurt([ahead[0], ahead[1], down.endpos[2]])) return false;
    this.moveDir = d;
    if (movetype === 'jump') this.jumpNow = true;
    this.crouch = movetype === 'crouch';
    return true;
  }

  inHurt(o) {
    const hurts = this.room.map.hurts;
    if (!hurts?.length) return false;
    const mn = [o[0] + MINS[0], o[1] + MINS[1], o[2] + MINS[2]], mx = [o[0] + MAXS[0], o[1] + MAXS[1], o[2] + MAXS[2]];
    return hurts.some((h) => boxesOverlap(mn, mx, h.min, h.max));
  }

  // ------------------------------------------------------------ goals
  // BotChooseLTGItem: the best (weight / travel time) item on the map
  seekGoal(t) {
    // CTF: the flag comes first (take it, bring it home, return ours);
    // Freeze Tag: thawing a frozen teammate
    const flagGoal = ctfGoal(this.room, this.p) || thawGoal(this.room, this.p);
    if (flagGoal) {
      const cur = this.goal;
      if (!cur || !cur.flag || len(sub(cur.origin, flagGoal)) > 64 || t > cur.until) {
        this.goal = { origin: [...flagGoal], item: -1, flag: true, until: t + 1500 };
        this.route = null;
      }
      return;
    }
    const g = this.goal;
    if (g && g.drop && !this.room.drops?.has(g.drop)) this.goal = null; // someone got it
    else if (g && t < g.until) {
      const it = g.item >= 0 ? this.room.items[g.item] : null;
      const reached = len(sub(g.origin, this.ps.origin)) < 40;
      if (!reached && (!it || it.available || it.respawnAt - t < 1500)) return;
      // taken (by us or someone else): leave it alone for a while
      if (it) this.avoid.set(g.item, t + Math.max(10000, it.def.respawn * 0.5));
    }
    this.goal = null;
    this.route = null;
    const nav = this.nav, here = this.ps.origin;
    let times = null;
    if (nav) {
      const from = nav.nearest(here, 160);
      if (from) times = nav.travelTimes(from, 40);
    }
    let best = -1, bestScore = 0;
    this.room.items.forEach((it, i) => {
      if (it.disabled || (this.avoid.get(i) || 0) > t) return;
      const weight = this.itemWeight(it.def);
      if (weight <= 0) return;
      let tt;
      if (times) {
        const node = this.itemNode(nav, it);
        tt = node >= 0 ? times[node] : Infinity;
        if (!(tt < Infinity)) return; // no way there
      } else {
        tt = len(sub(it.origin, here)) / 320;
      }
      // not there now: worth it if it's back by the time we arrive (the
      // better bots time items)
      if (!it.available && (this.skill < 2 || (it.respawnAt - t) / 1000 > tt + 1)) return;
      const score = weight / Math.max(0.1, tt);
      if (score > bestScore) { bestScore = score; best = i; }
    });
    // weapons and powerups dropped by the dead (Q3 bots go for dropped items too)
    let bestDrop = null;
    for (const d of this.room.drops?.values() || []) {
      const def = ITEMS[d.pw ? `powerup_${d.pw}` : `weapon_${d.w}`];
      if (!def) continue;
      const weight = this.itemWeight(def) + 10;
      const o = d.keys[d.keys.length - 1].slice(1);
      let tt = len(sub(o, here)) / 320;
      if (times) {
        const node = nav.nearest(o, 96);
        tt = node ? times[node.id] : Infinity;
        if (!(tt < Infinity)) continue;
      }
      const score = weight / Math.max(0.1, tt);
      if (score > bestScore) { bestScore = score; bestDrop = { d, o }; }
    }
    if (bestDrop) {
      this.goal = { origin: bestDrop.o, item: -1, drop: bestDrop.d.id, until: t + 10000 };
      return;
    }
    if (best >= 0) {
      this.goal = { origin: this.room.items[best].origin, item: best, until: t + 20000 };
      return;
    }
    // nothing wanted: roam to a random spawn point
    const spawns = this.room.map.spawns;
    const s = spawns[Math.floor(random() * spawns.length)];
    this.goal = { origin: s.origin, item: -1, until: t + 8000 };
  }

  itemNode(nav, it) {
    if (it.navNode === undefined || it.navGraph !== nav) {
      it.navNode = nav.nearest(it.origin, 96)?.id ?? -1;
      it.navGraph = nav;
    }
    return it.navNode;
  }

  // fuzzy item weights, after Q3's default item weight files
  itemWeight(def) {
    const p = this.p;
    switch (def.kind) {
      case 'health':
        if (def.max === 200) return def.amount === 100 ? 80 + (p.health < 100 ? 60 : 0) : p.health < 200 ? 6 : 0;
        if (p.health >= 100) return 0;
        return 20 + (100 - p.health) * (def.amount >= 50 ? 1.2 : 0.8);
      case 'armor':
        if (p.armor >= 200) return 0;
        if (def.amount >= 100) return p.armor < 150 ? 75 : 25;
        if (def.amount >= 50) return p.armor < 100 ? 50 : 20;
        return 8;
      case 'weapon':
        if (!this.room.settings.weapons.includes(def.weapon)) return 0;
        if (!p.weapons.has(def.weapon)) return { rl: 100, rg: 90, lg: 90, pg: 80, sg: 50, gl: 45, bfg: 110, mg: 10 }[def.weapon] ?? 20;
        return p.ammo[def.weapon] < WEAPONS[def.weapon].startAmmo ? 20 : 3;
      case 'ammo':
        if (!p.weapons.has(def.weapon)) return 2;
        return 25 * (1 - Math.min(1, (p.ammo[def.weapon] || 0) / (MAX_AMMO * 0.5)));
      case 'powerup':
        return def.powerup === 'quad' ? 150 : def.powerup === 'flight' ? 60 : 100;
      default:
        return 0;
    }
  }

  // BotMoveToGoal: plan a route over the reachability graph
  moveToGoal(t) {
    const g = this.goal;
    if (!g) return;
    const nav = this.nav, here = this.ps.origin;
    if (nav && (!this.route || t > this.routeT || this.routeGoal !== g)) {
      const from = nav.nearest(here, 160);
      const to = nav.nearest(g.origin, 128, false);
      const route = nav.route(from, to);
      // (no route: straight at it, tried again when the route is due, not every think)
      this.route = route || [];
      this.routeI = 0;
      this.routeLook = 0;
      this.routeT = t + 3000;
      this.routeGoal = g;
      if (!route && g.item >= 0) {
        // can't get there from here: forget it for a while
        this.avoid.set(g.item, t + 8000);
        this.goal = null;
        return;
      }
    }
    // stuck: replan and hop; give up on the goal if it keeps happening
    const st = this.stuck;
    if (len(sub(here, st.pos)) > 40) { st.pos = [...here]; st.t = t; st.since = 0; } else if (t - st.t > 1500) {
      st.t = t;
      if (!st.since) st.since = t;
      this.route = null;
      this.jumpNow = true;
      if (t - st.since > 4000) {
        if (g.item >= 0) this.avoid.set(g.item, t + 10000);
        this.goal = null;
        st.since = 0;
      }
    }
  }

  // where the bot is heading right now (for the idle view)
  headingNow() {
    if (this.moveDir) return this.moveDir;
    const target = this.waypoint();
    if (!target) return null;
    const here = this.ps.origin;
    const d = [target[0] - here[0], target[1] - here[1]];
    return d[0] || d[1] ? d : null;
  }

  // current point to walk to: the next route node, or the goal itself.
  // `lookAhead` (at think rate; it traces) skips nodes in plain reach.
  waypoint(lookAhead = false) {
    if (!this.goal) return null;
    const r = this.route, here = this.ps.origin;
    if (!r || !r.length) return this.goal.origin;
    // advance once close to a node (the look-ahead node too: reaching it
    // passes the ones the bot cut the corner past)
    const reached = (k) => { const o = r[k].node.o; return Math.hypot(o[0] - here[0], o[1] - here[1]) < 20 && Math.abs(o[2] - here[2]) < 40; };
    for (let k = Math.min(r.length - 1, this.routeLook || 0); k > this.routeI; k--) if (reached(k)) { this.routeI = k; break; }
    while (this.routeI < r.length && reached(this.routeI)) this.routeI++;
    if (this.routeI >= r.length) return this.goal.origin;
    if (lookAhead) {
      // aim past nodes in plain walking reach so the path isn't a zig-zag
      // along grid lines
      const world = this.room.world;
      let i = this.routeI;
      while (i + 1 < r.length && i < this.routeI + 4) {
        const next = r[i + 1];
        if (next.type !== 0 || Math.abs(next.node.o[2] - here[2]) > 18) break;
        const up = [here[0], here[1], here[2] + 18];
        const tgt = [next.node.o[0], next.node.o[1], next.node.o[2] + 18];
        if (world.trace(up, tgt, MINS, MAXS).fraction < 1) break;
        i++;
      }
      this.routeLook = i;
    }
    return r[Math.min(r.length - 1, Math.max(this.routeI, this.routeLook || 0))].node.o;
  }

  // per 8 ms: turn the chosen movement into a user command
  steer() {
    const ps = this.ps, cmd = this.cmd, here = ps.origin;
    const onGround = ps.groundEntityNum !== ENTITYNUM_NONE;
    let dir = null;
    if (this.node !== 'fight' && this.goal) {
      const target = this.waypoint();
      dir = [target[0] - here[0], target[1] - here[1]];
      // ledges: jump when close to the step up
      const s = this.route?.[this.routeI];
      if (s && s.type === LINK_JUMP && onGround && s.node.o[2] > here[2] + 16) {
        if (Math.hypot(s.node.o[0] - here[0], s.node.o[1] - here[1]) < 70) this.jumpNow = true;
      }
      // a plat up: stand in the middle of it until it's at the top (and
      // wait beside it while it's away)
      if (s && s.type === LINK_PLAT && here[2] < s.node.o[2] - 16) {
        const mv = this.room.movers, d = mv?.byIndex.get(s.node.platFrom);
        if (d) {
          const off = mv.offset(d.i);
          const c = [(d.min[0] + d.max[0]) / 2 + off[0], (d.min[1] + d.max[1]) / 2 + off[1]];
          const riding = onGround && ps.groundMover === d.i;
          dir = riding || mv.state.get(d.master.i).st === POS1 ? [c[0] - here[0], c[1] - here[1]] : null;
          if (dir && Math.hypot(dir[0], dir[1]) < 24) dir = null;
        }
      }
    } else if (this.moveDir) {
      dir = this.moveDir;
    }
    if (dir && (dir[0] || dir[1])) {
      const rel = Math.atan2(dir[1], dir[0]) - rad(cmd.angles[1]);
      cmd.forwardmove = Math.round(Math.cos(rel) * 127);
      cmd.rightmove = Math.round(-Math.sin(rel) * 127);
    } else {
      cmd.forwardmove = 0;
      cmd.rightmove = 0;
    }
    if (ps.flight) cmd.upmove = this.flyUp * 127;
    else if (ps.waterlevel >= 2) cmd.upmove = 127; // swim up (and out, with PM_CheckWaterJump)
    else if (this.jumpNow && onGround && !(ps.pm_flags & PMF_JUMP_HELD)) { cmd.upmove = 127; this.jumpNow = false; }
    else if (this.crouch) cmd.upmove = -127;
    else cmd.upmove = 0;
  }

  // ------------------------------------------------------------ shooting
  fireLogic(t) {
    const p = this.p, w = this.weapon;
    this.lgOn = false;
    if (!this.wantFire || !this.enemy || t < this.nextFire || !this.hasWeapon(w)) return;
    const haste = p.powerups?.haste > t ? HASTE_FACTOR : 1;
    this.nextFire = t + WEAPONS[w].fireTime / haste;
    if (w === 'lg') this.lgOn = true;
    this.send({
      type: 'fire', w, a: [this.cmd.angles[0], this.cmd.angles[1]],
      o: [this.ps.origin[0], this.ps.origin[1], this.ps.origin[2]],
      seed: (random() * 0xffffffff) >>> 0, cid: this.cid++, vt: t,
    });
  }
}
