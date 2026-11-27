// Attract mode: bots fighting in the arena behind the main menu. They use
// the real Q3 pmove and the same models/effects as the game, with a small
// brain: roam between items and spawns, strafe-jump, take jump pads, lock on
// to visible enemies and shoot. Purely visual (no server, no sound).
import * as THREE from 'three';
import { CollisionWorld, MASK_SHOT } from '/shared/collision.js';
import { Pmove, createPlayerState, createUserCmd, ENTITYNUM_NONE, PM_NORMAL, PM_DEAD } from '/shared/pmove.js';
import { missileTrajectory, evalTrajectory, stepMissile, muzzlePoint, boxesOverlap, radiusDamage, knockbackVelocity } from '/shared/game.js';
import { AnimalModel, FUR } from './render/models.js';
import { Effects } from './render/effects.js';
import { PRESETS, cardLook } from '/shared/appearance.js';
import { getNav, LINK_JUMP } from '/shared/nav.js';
import { restWorld } from '/shared/movers.js';

const WEAPONS = ['rl', 'lg', 'rg', 'sg', 'rl', 'pg'];
const FIRE = { rl: 800, lg: 50, rg: 1500, sg: 1000, pg: 100 };

// the living bots' hit boxes, but the shooter's own (a shot or a missile hits them)
const botBodies = (bots, shooter) => bots.filter((o) => o !== shooter && !o.dead).map((o) => ({ id: o.id, min: [o.ps.origin[0] - 15, o.ps.origin[1] - 15, o.ps.origin[2] - 24], max: [o.ps.origin[0] + 15, o.ps.origin[1] + 15, o.ps.origin[2] + 32] }));

export class MenuBots {
  constructor(scene, camera, map, count = 6, audio = null, soundOn = () => true) {
    this.scene = scene;
    this.audio = audio; // faint sounds of the fighting (sound())
    this.soundOn = soundOn; // the menu's sound effects switch
    this.map = map;
    // (no mover logic here: plats and buttons stay put, doors are open)
    this.world = restWorld(map, new CollisionWorld(map.brushes), { doors: 'open' });
    this.effects = new Effects(scene, camera, { lowLights: true }); // (a backdrop: two lights for blasts, one for missiles, one for muzzles)
    this.effects.world = this.world;
    // The fight happens at one hot spot: the most open area with items and
    // spawns around it (rays out in 8 directions and up measure the room).
    // Bots spawn at the spawns nearest it and only pick goals in it, so
    // they keep running into each other right in front of the camera.
    const pts = [...map.items.map((i) => ({ o: i.origin, w: 2 })), ...map.spawns.map((s) => ({ o: s.origin, w: 1 }))];
    const near = (a, b, r) => Math.hypot(a[0] - b[0], a[1] - b[1], (a[2] - b[2]) * 1.5) < r;
    const openness = (o) => {
      const eye = [o[0], o[1], o[2] + 40];
      let free = 0;
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        free += this.world.trace(eye, [eye[0] + Math.cos(a) * 700, eye[1] + Math.sin(a) * 700, eye[2]]).fraction;
      }
      const up = this.world.trace(eye, [eye[0], eye[1], eye[2] + 400]).fraction;
      return (free / 8) * (0.4 + 0.6 * up);
    };
    let best = pts[0], bestScore = -1;
    for (const c of pts) {
      const density = pts.reduce((t, q) => t + (near(c.o, q.o, 650) ? q.w : 0), 0);
      const score = Math.sqrt(density) * openness(c.o) ** 2;
      if (score > bestScore) { best = c; bestScore = score; }
    }
    this.hotspot = [...best.o];
    const byDist = (list) => [...list].sort((a, b) => Math.hypot(a[0] - this.hotspot[0], a[1] - this.hotspot[1], a[2] - this.hotspot[2]) - Math.hypot(b[0] - this.hotspot[0], b[1] - this.hotspot[1], b[2] - this.hotspot[2]));
    const inSpot = pts.map((q) => q.o).filter((o) => near(o, this.hotspot, 700));
    this.waypoints = inSpot.length >= 4 ? inSpot : byDist(pts.map((q) => q.o)).slice(0, 6);
    this.spawns = byDist(map.spawns.map((s) => s.origin)).slice(0, Math.max(3, Math.min(6, map.spawns.length)))
      .map((o) => map.spawns.find((s) => s.origin === o));
    // the same reachability graph the match bots route over (shared/nav.js),
    // built a few ms per frame; until it's ready bots steer straight
    this.nav = getNav(map, this.world);
    this.bots = [];
    this.missiles = [];
    this.time = 0;
    this.acc = 0;
    const presets = Object.keys(PRESETS).map(cardLook);
    for (let i = 0; i < count; i++) {
      const model = new AnimalModel(presets[(i * 4 + 1) % presets.length]);
      scene.add(model.root);
      const bot = {
        id: i, model, ps: createPlayerState(), cmd: createUserCmd(), weapon: WEAPONS[i % WEAPONS.length],
        hp: 100, dead: false, deadTime: 0, gibbed: false, nextFire: 0, target: null, enemy: null,
        strafe: Math.random() < 0.5 ? -1 : 1, strafeT: 0, stuckT: 0, lastPos: [0, 0, 0], padTouch: false,
      };
      model.setWeapon(bot.weapon);
      model.setFurShells(FUR.enabled ? 5 : 0); // (fur detail: fewer shells, no tuft cards)
      this.spawn(bot);
      this.bots.push(bot);
    }
  }

  spawn(bot) {
    const s = this.spawns[Math.floor(Math.random() * this.spawns.length)];
    const ps = bot.ps;
    ps.origin[0] = s.origin[0]; ps.origin[1] = s.origin[1]; ps.origin[2] = s.origin[2];
    ps.velocity.fill(0);
    ps.pm_type = PM_NORMAL;
    ps.pm_flags = 0; ps.pm_time = 0;
    ps.health = 100;
    ps.viewangles[1] = s.yaw;
    bot.cmd.angles[1] = s.yaw;
    bot.hp = 100;
    bot.dead = false;
    bot.gibbed = false;
    bot.deadTime = 0;
    bot.target = null;
    bot.route = null;
    bot.model.root.visible = true;
    bot.model.resetPose?.();
    this.effects.impact([s.origin[0], s.origin[1], s.origin[2]], [0, 0, 1], 0xffffff, 10);
  }

  eye(bot) { return [bot.ps.origin[0], bot.ps.origin[1], bot.ps.origin[2] + 26]; }

  groundZ = (x, y, top, bottom) => {
    const tr = this.world.trace([x, y, top], [x, y, bottom]);
    if (tr.startsolid) return NaN;
    return tr.fraction < 1 ? tr.endpos[2] : null;
  };

  visible(a, b) { return this.world.trace(a, b, undefined, undefined, null, -1, MASK_SHOT).fraction === 1; }

  // ------------------------------------------------------------ brain
  think(bot, msec) {
    const ps = bot.ps, cmd = bot.cmd;
    const t = this.time;
    if (bot.dead) {
      cmd.forwardmove = cmd.rightmove = cmd.upmove = 0;
      if (t - bot.deadTime > 1.5) this.spawn(bot); // straight back into it
      return;
    }
    const here = ps.origin;
    const moved = Math.hypot(here[0] - bot.lastPos[0], here[1] - bot.lastPos[1]);
    bot.stuckT = moved < msec * 0.05 ? bot.stuckT + msec : 0;
    bot.lastPos[0] = here[0]; bot.lastPos[1] = here[1]; bot.lastPos[2] = here[2];
    // enemy: nearest visible living bot (looked for a few times a second)
    if ((bot.seekT = (bot.seekT || 0) - msec) <= 0) {
      bot.seekT = 120;
      let enemy = null, best = 1600;
      for (const o of this.bots) {
        if (o === bot || o.dead) continue;
        const d = Math.hypot(o.ps.origin[0] - here[0], o.ps.origin[1] - here[1], o.ps.origin[2] - here[2]);
        if (d < best && this.visible(this.eye(bot), this.eye(o))) { best = d; enemy = o; }
      }
      bot.enemy = enemy;
      bot.enemyDist = best;
    }
    const enemy = bot.enemy && !bot.enemy.dead ? bot.enemy : null;
    const best = bot.enemyDist;
    // goal: chase the enemy we see (but not out of the hot spot), otherwise
    // roam the hot spot's items
    const hs = this.hotspot;
    if (enemy && Math.hypot(enemy.ps.origin[0] - hs[0], enemy.ps.origin[1] - hs[1]) < 800) bot.target = enemy.ps.origin;
    else if (!bot.target || bot.target === bot.lastEnemyPos || Math.hypot(bot.target[0] - here[0], bot.target[1] - here[1]) < 90 || bot.stuckT > 900) {
      bot.target = this.waypoints[Math.floor(Math.random() * this.waypoints.length)];
      bot.route = null;
    }
    bot.lastEnemyPos = enemy ? enemy.ps.origin : null;
    if (bot.stuckT > 900) { bot.route = null; bot.stuckT = 0; bot.hop = true; }
    const step = this.routeStep(bot, msec);

    const moveYaw = Math.atan2(step[1] - here[1], step[0] - here[0]) * 180 / Math.PI;
    let aimYaw = moveYaw, aimPitch = 0;
    if (enemy) {
      // lead the target a little
      const lead = bot.weapon === 'rl' ? best / 900 : bot.weapon === 'pg' ? best / 2000 : 0;
      const tp = [enemy.ps.origin[0] + enemy.ps.velocity[0] * lead, enemy.ps.origin[1] + enemy.ps.velocity[1] * lead, enemy.ps.origin[2] + (bot.weapon === 'rl' ? -12 : 10)];
      const e = this.eye(bot);
      aimYaw = Math.atan2(tp[1] - e[1], tp[0] - e[0]) * 180 / Math.PI;
      aimPitch = -Math.atan2(tp[2] - e[2], Math.hypot(tp[0] - e[0], tp[1] - e[1])) * 180 / Math.PI;
    }
    // turn smoothly towards the aim
    const turn = (from, to, rate) => { const d = ((to - from) % 360 + 540) % 360 - 180; return from + Math.max(-rate, Math.min(rate, d)); };
    cmd.angles[1] = turn(cmd.angles[1], aimYaw, msec * 0.5);
    cmd.angles[0] = turn(cmd.angles[0], aimPitch, msec * 0.4);
    // move towards the waypoint relative to where we're looking
    const rel = (moveYaw - cmd.angles[1]) * Math.PI / 180;
    cmd.forwardmove = Math.round(Math.cos(rel) * 127);
    cmd.rightmove = Math.round(-Math.sin(rel) * 127);
    // in a fight: close in when far, circle-strafe when near
    bot.strafeT -= msec;
    if (bot.strafeT <= 0) { bot.strafe = -bot.strafe; bot.strafeT = 400 + Math.random() * 900; }
    if (enemy && best < 450) { cmd.forwardmove = Math.round(cmd.forwardmove * 0.3); cmd.rightmove = bot.strafe * 127; } else if (enemy) cmd.rightmove = Math.max(-127, Math.min(127, cmd.rightmove + bot.strafe * 90));
    // jump: route jump links, when stuck, and a bunny hop now and then
    const onGround = ps.groundEntityNum !== ENTITYNUM_NONE;
    cmd.upmove = onGround && (bot.hop || step.jump || Math.random() < 0.03 || bot.stuckT > 300) && !(ps.pm_flags & 2) ? 127 : 0;
    if (onGround && cmd.upmove) bot.hop = false;
    // shoot
    if (enemy && t * 1000 >= bot.nextFire && Math.random() < 0.9) {
      bot.nextFire = t * 1000 + FIRE[bot.weapon] * (bot.weapon === 'lg' ? 1 : 0.9 + Math.random() * 0.4);
      this.fire(bot, enemy);
    }
  }

  // the next point to run at: the next node of a route over the nav graph
  // (replanned every few seconds or when the goal moves on), else the goal
  routeStep(bot, msec) {
    const here = bot.ps.origin, goal = bot.target;
    const nav = this.nav.ready ? this.nav : null;
    if (!nav) return goal;
    bot.routeT = (bot.routeT || 0) - msec;
    const g = bot.routeGoal;
    const goalMoved = !g || Math.hypot(g[0] - goal[0], g[1] - goal[1], g[2] - goal[2]) > 96;
    if (!bot.route || bot.routeT <= 0 || goalMoved) {
      bot.route = nav.route(nav.nearest(here, 160), nav.nearest(goal, 128, false));
      bot.routeI = 0;
      bot.routeT = 2500;
      bot.routeGoal = [goal[0], goal[1], goal[2]];
      if (!bot.route) return goal;
    }
    const r = bot.route;
    while (bot.routeI < r.length) {
      const o = r[bot.routeI].node.o;
      if (Math.hypot(o[0] - here[0], o[1] - here[1]) < 24 && Math.abs(o[2] - here[2]) < 40) bot.routeI++;
      else break;
    }
    if (bot.routeI >= r.length) return goal;
    const next = r[bot.routeI];
    const o = next.node.o;
    // jump links: jump once lined up with the ledge
    const jump = next.type === LINK_JUMP && Math.hypot(o[0] - here[0], o[1] - here[1]) < 90;
    return { 0: o[0], 1: o[1], 2: o[2], jump };
  }

  // the fight, heard faintly behind the menu
  sound(name, pos, opts = {}) { if (this.soundOn()) this.audio?.play(name, pos, { ...opts, amb: 0.03 }); }
  // a bot's own voice line (its mouth moves with it: update), else the generic cry
  voice(bot, kind, pos) {
    if (this.soundOn() && this.audio?.animal?.(bot.model.appearance.head, kind, pos, { id: 7000 + this.bots.indexOf(bot), gain: 0.3 })) return;
    this.sound(kind === 'death' ? 'death' : 'pain', pos);
  }

  // ------------------------------------------------------------ combat
  fire(bot, enemy) {
    const ps = bot.ps;
    const angles = [bot.cmd.angles[0], bot.cmd.angles[1], 0];
    const { muzzle, forward } = muzzlePoint(ps.origin, ps.viewheight, angles);
    const gun = new THREE.Vector3();
    (bot.model.weapon?.userData.muzzle || bot.model.root).getWorldPosition(gun);
    const from = [gun.x, gun.y, gun.z];
    const bodies = botBodies(this.bots, bot);
    const hitscan = (range) => {
      const end = [muzzle[0] + forward[0] * range, muzzle[1] + forward[1] * range, muzzle[2] + forward[2] * range];
      return this.world.trace(muzzle, end, undefined, undefined, bodies, -1, MASK_SHOT);
    };
    if (bot.weapon === 'rl' || bot.weapon === 'pg') {
      const kind = bot.weapon === 'rl' ? 'rocket' : 'plasma';
      const tr = missileTrajectory(kind, muzzle, forward, this.time * 1000);
      const m = { kind, tr, pos: [...tr.base], lastT: this.time * 1000, born: this.time * 1000, owner: bot, key: 'mb' + Math.random() };
      this.effects.addMissile(m.key, kind);
      this.missiles.push(m);
      this.effects.muzzleFlash(from, kind === 'rocket' ? 0xff8040 : 0x6aaaff);
      this.sound(kind === 'rocket' ? 'rocket_fire' : 'plasma', from);
    } else if (bot.weapon === 'lg') {
      const tr = hitscan(768);
      this.effects.beam('mb' + bot.id, from, tr.endpos, this.effects.camera.position);
      if (this.time - (bot.lgSound || 0) > 0.6) { bot.lgSound = this.time; this.sound('lg_start', from); }
      if (tr.entityNum >= 0) this.hurt(this.bots[tr.entityNum], 8, forward, bot);
    } else if (bot.weapon === 'rg') {
      const tr = hitscan(8192);
      this.effects.rail(from, tr.endpos, bot.model.appearance.fur);
      this.sound('rail', from);
      if (tr.entityNum >= 0) this.hurt(this.bots[tr.entityNum], 100, forward, bot);
    } else if (bot.weapon === 'sg') {
      this.effects.muzzleFlash(from, 0xffc060);
      this.sound('shotgun', from);
      let dmg = 0, victim = null;
      for (let i = 0; i < 11; i++) {
        const f = [forward[0] + (Math.random() - 0.5) * 0.18, forward[1] + (Math.random() - 0.5) * 0.18, forward[2] + (Math.random() - 0.5) * 0.12];
        const end = [muzzle[0] + f[0] * 3000, muzzle[1] + f[1] * 3000, muzzle[2] + f[2] * 3000];
        const tr = this.world.trace(muzzle, end, undefined, undefined, bodies, -1, MASK_SHOT);
        this.effects.tracer(from, tr.endpos);
        if (tr.entityNum >= 0) { dmg += 10; victim = this.bots[tr.entityNum]; } else if (tr.fraction < 1) this.effects.impact(tr.endpos, tr.normal);
      }
      if (victim) this.hurt(victim, dmg, forward, bot);
    }
  }

  hurt(bot, dmg, dir, attacker) {
    if (bot.dead) return;
    bot.hp -= dmg;
    bot.model.hurt(dmg);
    const o = bot.ps.origin;
    this.effects.blood([o[0], o[1], o[2] + 10], bot.model.colors, Math.min(12, 3 + dmg / 8));
    if (bot.hp > 0 && Math.random() < 0.4) this.voice(bot, dmg >= 30 ? 'pain2' : 'pain', o);
    const kb = dir && knockbackVelocity(dir, dmg);
    if (kb) for (let k = 0; k < 3; k++) bot.ps.velocity[k] += kb.kvel[k];
    if (bot.hp <= 0) {
      bot.dead = true;
      bot.deadTime = this.time;
      this.voice(bot, 'death', o);
      this.kills = (this.kills || 0) + 1;
      bot.ps.pm_type = PM_DEAD;
      if (bot.hp <= -40) {
        // gibbed: body parts, chunks, mist and splats
        const pos = [o[0], o[1], o[2]];
        this.effects.gib(pos, bot.model.colors);
        this.sound('gib', pos);
        this.effects.limbGibs(bot.model.detachParts(), [bot.ps.velocity[0], bot.ps.velocity[1], bot.ps.velocity[2]], pos);
        bot.model.root.visible = false;
        bot.gibbed = true;
      } else if (this.effects.ragdolls.spawn(bot.model, [bot.ps.velocity[0], bot.ps.velocity[1], bot.ps.velocity[2]])) {
        bot.model.root.visible = false;
        bot.gibbed = true; // hidden until respawn, the ragdoll takes over
      }
      void attacker;
    }
  }

  explode(m, pos) {
    this.effects.removeRocket(m.key);
    this.effects.explosion(pos, m.kind);
    this.sound(m.kind === 'rocket' ? 'explode' : 'plasma_hit', pos);
    const w = m.kind === 'rocket' ? { dmg: 100, r: 120 } : { dmg: 15, r: 20 };
    for (const b of this.bots) {
      if (b.dead) continue;
      const rd = radiusDamage(pos, b.ps.origin, [-15, -15, -24], [15, 15, 32], w.dmg, w.r);
      if (!rd) continue;
      const kb = knockbackVelocity(rd.dir, rd.points);
      this.hurt(b, b === m.owner ? rd.points / 2 : rd.points, null, m.owner);
      if (kb) for (let k = 0; k < 3; k++) b.ps.velocity[k] += kb.kvel[k];
    }
  }

  // ------------------------------------------------------------ frame
  update(dt) {
    this.time += dt;
    // the faint battle echoes and hides behind walls like the real thing
    // (environmental audio, audio.js): the drone hears it in this world
    if (this.audio) this.audio.world = this.soundOn() ? this.world : null;
    if (!this.nav.ready) this.nav.step(3); // build the nav graph a little each frame
    // physics at 125 Hz like the game
    this.acc += dt * 1000;
    let steps = 0;
    while (this.acc >= 8 && steps++ < 12) {
      this.acc -= 8;
      for (const bot of this.bots) {
        this.think(bot, 8);
        bot.cmd.serverTime = bot.ps.commandTime + 8;
        Pmove({ ps: bot.ps, cmd: bot.cmd, world: this.world });
        // jump pads
        if (!bot.dead) {
          const o = bot.ps.origin;
          const pmin = [o[0] - 15, o[1] - 15, o[2] - 24], pmax = [o[0] + 15, o[1] + 15, o[2] + 32];
          const pad = this.map.jumppads.find((p) => boxesOverlap(pmin, pmax, p.min, p.max));
          if (pad && !bot.padTouch) { bot.ps.velocity.set(pad.velocity); bot.ps.groundEntityNum = ENTITYNUM_NONE; }
          bot.padTouch = !!pad;
          if (o[2] < -2000) this.hurt(bot, 1000, null, null); // fell out
        }
      }
    }
    if (this.acc > 100) this.acc = 0;
    // missiles
    const now = this.time * 1000;
    this.missiles = this.missiles.filter((m) => {
      const bodies = botBodies(this.bots, m.owner);
      const res = stepMissile(m, now, this.world, bodies, -1);
      if (res && res.explode) {
        if (res.hit != null) this.hurt(this.bots[res.hit], m.kind === 'rocket' ? 100 : 20, m.tr.delta, m.owner);
        this.explode(m, res.pos);
        return false;
      }
      this.effects.moveRocket(m.key, m.pos, m.tr.delta);
      return true;
    });
    // models
    for (const bot of this.bots) {
      const ps = bot.ps, m = bot.model;
      if (bot.gibbed) continue;
      m.root.position.set(ps.origin[0], ps.origin[1], ps.origin[2]);
      const yaw = bot.cmd.angles[1] * Math.PI / 180;
      m.root.rotation.set(0, 0, yaw);
      m.setLight(this.map.lightGrid, dt); // the map's baked light (render/gridlight.js)
      const v = ps.velocity;
      m.update({
        dt, speed: Math.hypot(v[0], v[1]), forwardSpeed: v[0] * Math.cos(yaw) + v[1] * Math.sin(yaw), sideSpeed: v[0] * Math.sin(yaw) - v[1] * Math.cos(yaw),
        vz: v[2], onGround: ps.groundEntityNum !== ENTITYNUM_NONE, ducked: false, pitch: bot.cmd.angles[0],
        dead: bot.dead, deadTime: bot.dead ? this.time - bot.deadTime : 0, firing: bot.weapon === 'lg' && !!bot.enemy,
        ground: this.groundZ,
      });
      if (this.audio?.voiceMouth) m.setTalk(this.audio.voiceMouth(7000 + this.bots.indexOf(bot)), dt);
    }
    this.effects.update(dt);
  }

  // what the camera drone should film: one bot in a fight, framed with its
  // opponent; a new subject every few seconds or when this one goes down
  action() {
    const t = this.time;
    let f = this.featured;
    if (!f || f.dead || t > this.featureUntil) {
      const fighting = this.bots.filter((b) => !b.dead && b.enemy && !b.enemy.dead);
      const pool = fighting.length ? fighting : this.bots.filter((b) => !b.dead);
      f = this.featured = pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
      this.featureUntil = t + 6;
    }
    if (!f) return { id: -1, subject: this.hotspot, look: this.hotspot };
    // the drone must always see the subject itself; it looks a little
    // towards the opponent (who the subject can see, so that's open air)
    const o = f.ps.origin, e = f.enemy && !f.enemy.dead ? f.enemy.ps.origin : null;
    const subject = [o[0], o[1], o[2] + 20];
    const look = e ? [o[0] + (e[0] - o[0]) * 0.3, o[1] + (e[1] - o[1]) * 0.3, o[2] + 20 + (e[2] - o[2]) * 0.3] : subject;
    return { id: f.id, subject, look };
  }

  dispose() {
    if (this.audio?.world === this.world) this.audio.world = null;
    for (const b of this.bots) { this.scene.remove(b.model.root); b.model.dispose(); }
    this.effects.clear();
    this.effects.dispose();
  }
}
