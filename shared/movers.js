// Quake 3 gameplay movers (code/game/g_mover.c, g_trigger.c, g_target.c):
// func_door, func_plat and func_button, their triggers (a door's auto
// trigger, a plat's centre trigger, trigger_multiple) and the target chains
// that link them (target_relay, target_delay).
//
// The server room runs the logic (Movers.tick) and broadcasts every state
// change as {type:'mover', i, st, t0}: a team's master mover index, its
// state (POS1 / POS2 / 1TO2 / 2TO1) and the server time the state began.
// Positions follow from the state and the clock alone (Q3's trajectory with
// TR_LINEAR_STOP), so every client and the server compute identical poses
// for the same server time.
//
// Collision: a Movers owns a view of the map's static CollisionWorld (the
// BVH is shared) whose traces also clip against each gameplay mover's
// brushes at its current offset (collision.js traces the brush list with
// start / end moved into the mover's spawn-pose space). setTime / advance
// move them; pmove, missiles, hitscan and item drops all trace this view.
//
// Offsets are relative to the spawn pose the map's mover brushes and
// triangles are stored in (meta.movers[i].spawnOffset = spawn - editor).
//
// Ported from the Quake III Arena source code, Copyright (C) 1999-2005 Id
// Software, Inc., and changed for Beastwars. GPL-2.0-or-later: see LICENSE
// and NOTICE.md.

import { boxesOverlap } from './game.js';
import { ENTITYNUM_NONE } from './pmove.js';
import { MASK_SHOT } from './collision.js';

export const POS1 = 0, POS2 = 1, MOVE_1TO2 = 2, MOVE_2TO1 = 3;
// kinds simulated here; the rest (rotate / bob / swing) are visual only
const DYNAMIC_KINDS = new Set(['plat', 'door', 'button']);
const FRAMETIME = 50; // Q3's server frame (sv_fps 20): the blocked / damage rate
const USE_DEPTH = 32; // target chains nested deeper than this are a loop (useTargets)

const num = (v, d) => { const n = Number(v); return v != null && v !== '' && Number.isFinite(n) ? n : d; };
const vecKey = (s) => String(s).trim().split(/\s+/).map(Number);

// G_SetMovedir: angle -1 is up, -2 is down, else the facing
function setMovedir(keys) {
  const ang = keys.angles != null ? vecKey(keys.angles) : [0, num(keys.angle, 0), 0];
  if (ang[0] === 0 && ang[1] === -1 && (ang[2] || 0) === 0) return [0, 0, 1];
  if (ang[0] === 0 && ang[1] === -2 && (ang[2] || 0) === 0) return [0, 0, -1];
  const p = (ang[0] * Math.PI) / 180, y = (ang[1] * Math.PI) / 180;
  return [Math.cos(p) * Math.cos(y), Math.cos(p) * Math.sin(y), -Math.sin(p)].map((v) => (Math.abs(v) < 1e-6 ? 0 : v));
}

const defCache = new WeakMap(); // meta.movers array -> defs

// The gameplay movers of a map (map.movers + map.allBrushes), with their Q3
// spawn-time values (SP_func_door / SP_func_plat / SP_func_button, InitMover).
export function moverDefs(map) {
  const list = map.movers;
  if (!list?.length || !map.allBrushes) return [];
  if (defCache.has(list)) return defCache.get(list);
  const defs = [];
  for (const [i, mv] of list.entries()) {
    if (!DYNAMIC_KINDS.has(mv.kind) || !mv.brushes) continue;
    const k = mv.keys || {};
    const brushes = map.allBrushes.slice(mv.brushes[0], mv.brushes[0] + mv.brushes[1]).filter((b) => !b.nonSolid);
    for (const b of brushes) b.mover = i; // traces report the mover they hit (trace.brush.mover)
    const so = mv.spawnOffset || [0, 0, 0];
    const editor = so.map((v) => (v ? -v : 0)); // where the level designer put it, from the spawn pose
    // the brush model's bounds (trap_SetBrushModel's r.mins / r.maxs), spawn pose
    const mmin = mv.mmin || mv.min, mmax = mv.mmax || mv.max;
    const size = [mmax[0] - mmin[0], mmax[1] - mmin[1], mmax[2] - mmin[2]];
    const sf = num(k.spawnflags, 0) | 0;
    const d = { i, kind: mv.kind, keys: k, brushes, min: mv.min, max: mv.max, mmin, mmax, spawnflags: sf };
    const along = (dir, lip) => Math.abs(dir[0]) * size[0] + Math.abs(dir[1]) * size[1] + Math.abs(dir[2]) * size[2] - lip;
    if (mv.kind === 'door') {
      d.speed = num(k.speed, 0) || 400;
      d.wait = (num(k.wait, 0) || 2) * 1000;
      d.dmg = num(k.dmg, 2) | 0;
      const dir = setMovedir(k), dist = along(dir, num(k.lip, 8));
      d.pos1 = editor;
      d.pos2 = [editor[0] + dir[0] * dist, editor[1] + dir[1] * dist, editor[2] + dir[2] * dist];
      if (sf & 1) [d.pos1, d.pos2] = [d.pos2, d.pos1]; // START_OPEN
      d.health = num(k.health, 0);
    } else if (mv.kind === 'plat') {
      d.speed = num(k.speed, 0) || 200;
      d.wait = 1000; // SP_func_plat overrides whatever the map says
      d.dmg = num(k.dmg, 2) | 0;
      const h = k.height != null ? num(k.height, 0) : size[2] - num(k.lip, 8);
      // pos1 is the rest (bottom) position, pos2 the top
      d.pos2 = editor;
      d.pos1 = [editor[0], editor[1], editor[2] - h];
      d.health = 0;
    } else { // button
      d.speed = num(k.speed, 0) || 40;
      d.wait = (num(k.wait, 0) || 1) * 1000;
      d.dmg = 0;
      const dir = setMovedir(k), dist = along(dir, num(k.lip, 4));
      d.pos1 = editor;
      d.pos2 = [editor[0] + dir[0] * dist, editor[1] + dir[1] * dist, editor[2] + dir[2] * dist];
      d.health = num(k.health, 0);
    }
    const dist = Math.hypot(d.pos2[0] - d.pos1[0], d.pos2[1] - d.pos1[1], d.pos2[2] - d.pos1[2]);
    d.dur = Math.trunc((dist * 1000) / d.speed);
    if (d.dur <= 0) d.dur = 1;
    d.crusher = mv.kind !== 'button' && !!(sf & 4); // Blocked_Door: spawnflags 4 don't reverse
    defs.push(d);
  }
  // G_FindTeams: movers sharing a "team" key move together; the first one
  // (entity order) is the master and drives the others
  const byTeam = new Map();
  for (const d of defs) {
    d.master = d;
    if (!d.keys.team) continue;
    const m = byTeam.get(d.keys.team);
    if (m) d.master = m; else byTeam.set(d.keys.team, d);
  }
  for (const d of defs) d.team = defs.filter((x) => x.master === d.master);
  defCache.set(list, defs);
  return defs;
}

// Position of a mover (offset from its spawn pose) in a state at time t:
// BG_EvaluateTrajectory with TR_STATIONARY / TR_LINEAR_STOP.
export function moverOffset(d, st, t0, t, out = [0, 0, 0]) {
  let a = d.pos1, b = d.pos1, f = 0;
  if (st === POS2) a = b = d.pos2;
  else if (st === MOVE_1TO2 || st === MOVE_2TO1) {
    if (st === MOVE_1TO2) b = d.pos2; else { a = d.pos2; b = d.pos1; }
    f = Math.max(0, Math.min(d.dur, t - t0)) / d.dur;
  }
  out[0] = a[0] + (b[0] - a[0]) * f;
  out[1] = a[1] + (b[1] - a[1]) * f;
  out[2] = a[2] + (b[2] - a[2]) * f;
  return out;
}

const boxOf = (o, mins, maxs) => [[o[0] + mins[0], o[1] + mins[1], o[2] + mins[2]], [o[0] + maxs[0], o[1] + maxs[1], o[2] + maxs[2]]];

// A map's gameplay movers: their state, their collision, and (on the server)
// their logic. opts.arena: the Rocket Arena arena in play (movers and
// triggers keyed to another arena stay put). opts.solidDoors = false makes
// doors non-solid (bot navigation and the menu's attract mode, which don't
// run the logic).
export class Movers {
  constructor(map, base, opts = {}) {
    this.map = map;
    this.base = base;
    this.defs = moverDefs(map);
    this.arena = opts.arena ?? map.arena ?? null;
    this.groups = this.defs.filter((d) => d.master === d);
    // group state, by master mover index
    this.state = new Map(this.groups.map((g) => [g.i, { st: POS1, t0: 0, think: 0, activator: null, blockT: -Infinity }]));
    this.byIndex = new Map(this.defs.map((d) => [d.i, d]));
    this.time = 0;
    // the collision view: the static world plus the movers at their offsets
    const world = Object.create(base);
    world.stack = [];
    world.base = base;
    world.movers = this.defs.map((d) => ({ d, brushes: d.brushes, min: d.min, max: d.max, off: [...d.pos1], prev: [...d.pos1], solid: opts.solidDoors !== false || d.kind !== 'door' }));
    this.slots = world.movers;
    this.world = world;
    this.shootable = this.defs.some((d) => d.health || this.autoDoor(d.master));
    this.events = [];
    this.buildTriggers();
    this.setTime(0);
  }

  inArena(ent) {
    const a = ent.keys ? ent.keys.arena : ent.arena;
    return a == null || this.arena == null || String(a) === String(this.arena);
  }

  // a door that opens on its own when approached (Think_SpawnNewDoorTrigger)
  autoDoor(g) { return g.kind === 'door' && !g.keys.targetname && !g.health; }

  buildTriggers() {
    this.triggers = [];
    for (const g of this.groups) {
      if (!this.inArena(g)) continue;
      if (this.autoDoor(g)) {
        // the whole team's bounds (SV_LinkEntity's absmin / absmax are 1
        // unit out), grown by 120 along the thinnest axis
        const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
        for (const d of g.team) for (let k = 0; k < 3; k++) {
          mn[k] = Math.min(mn[k], d.mmin[k] + d.pos1[k] - 1);
          mx[k] = Math.max(mx[k], d.mmax[k] + d.pos1[k] + 1);
        }
        let best = 0;
        for (let k = 1; k < 3; k++) if (mx[best] - mn[best] > mx[k] - mn[k]) best = k;
        mn[best] -= 120; mx[best] += 120;
        this.triggers.push({ kind: 'door', g, min: mn, max: mx });
      } else if (g.kind === 'plat' && !g.keys.targetname) {
        // SpawnPlatTrigger: a thin trigger just above the bottom position
        const p = g.pos1, mn = [0, 0, 0], mx = [0, 0, 0];
        for (let k = 0; k < 2; k++) {
          mn[k] = p[k] + g.mmin[k] + 33;
          mx[k] = p[k] + g.mmax[k] - 33;
          if (mx[k] <= mn[k]) { mn[k] = p[k] + (g.mmin[k] + g.mmax[k]) * 0.5; mx[k] = mn[k] + 1; }
        }
        mn[2] = p[2] + g.mmin[2];
        mx[2] = p[2] + g.mmax[2] + 8;
        this.triggers.push({ kind: 'plat', g, min: mn, max: mx });
      }
    }
    // trigger_multiple (SP_trigger_multiple: wait 0.5, random 0)
    for (const t of this.map.triggers || []) {
      if (!this.inArena(t) || (!t.target && !t.targetname)) continue;
      const wait = num(t.wait, 0.5);
      let random = num(t.random, 0);
      if (random >= wait && wait >= 0) random = wait - FRAMETIME / 1000;
      this.triggers.push({ kind: 'multi', ent: t, min: t.min, max: t.max, wait, random, spawnflags: num(t.spawnflags, 0) | 0, next: 0, gone: false, target: t.target, targetname: t.targetname });
    }
    this.links = (this.map.links || []).filter((l) => this.inArena(l));
    this.delays = []; // pending target_delay fires: {at, ent, activator}
  }

  // ------------------------------------------------------------ positions

  // put every mover where it is at server time t
  setTime(t) {
    this.time = t;
    for (const s of this.slots) {
      const g = this.state.get(s.d.master.i);
      moverOffset(s.d, g.st, g.t0, t, s.off);
    }
  }

  // setTime, remembering where the movers were (for pushPlayer)
  advance(t) {
    for (const s of this.slots) { s.prev[0] = s.off[0]; s.prev[1] = s.off[1]; s.prev[2] = s.off[2]; }
    this.setTime(t);
  }

  offset(i) { return this.slots.find((s) => s.d.i === i)?.off ?? null; }

  // Carry a player along with the movers' last move (G_MoverPush /
  // G_TryPushingEntity for one entity; the client's own prediction and the
  // bots' pmove): whoever stands on a mover rides it, whoever it moves into
  // is shoved by its move. Returns the index of a mover the player blocks
  // (can't be pushed out of the way), else -1.
  pushPlayer(ps) {
    let blocked = -1;
    const o = ps.origin, w = this.world;
    for (const s of this.slots) {
      if (!s.solid) continue;
      const dx = s.off[0] - s.prev[0], dy = s.off[1] - s.prev[1], dz = s.off[2] - s.prev[2];
      if (!dx && !dy && !dz) continue;
      const rider = ps.groundEntityNum !== ENTITYNUM_NONE && ps.groundMover === s.d.i;
      if (!rider && !this.inside(s, o, ps.mins, ps.maxs)) continue;
      const old = [o[0], o[1], o[2]];
      o[0] += dx; o[1] += dy; o[2] += dz;
      // may have pushed them off an edge
      if (!rider) ps.groundEntityNum = ENTITYNUM_NONE;
      if (!w.trace(o, o, ps.mins, ps.maxs).startsolid) continue;
      // if it is ok to leave in the old position, do it
      o[0] = old[0]; o[1] = old[1]; o[2] = old[2];
      if (!w.trace(o, o, ps.mins, ps.maxs).startsolid) { ps.groundEntityNum = ENTITYNUM_NONE; continue; }
      blocked = s.d.i;
    }
    return blocked;
  }

  // is a box at o inside mover slot s where it is now?
  inside(s, o, mins, maxs) {
    const off = s.off;
    if (o[0] + mins[0] > s.max[0] + off[0] || o[0] + maxs[0] < s.min[0] + off[0] ||
        o[1] + mins[1] > s.max[1] + off[1] || o[1] + maxs[1] < s.min[1] + off[1] ||
        o[2] + mins[2] > s.max[2] + off[2] || o[2] + maxs[2] < s.min[2] + off[2]) return false;
    const p = [o[0] - off[0], o[1] - off[1], o[2] - off[2]];
    return this.base.traceBrushes(s.brushes, p, p, mins, maxs).startsolid;
  }

  // CG_AdjustPositionForMover for someone drawn as they were at an earlier
  // time `then` (a remote player): standing on a mover then, they are moved
  // on by as far as it has gone since, so riders stay on what they ride
  adjustRider(o, then) {
    const past = this.tmp || (this.tmp = [0, 0, 0]);
    for (const s of this.slots) {
      if (!s.solid) continue;
      const g = this.state.get(s.d.master.i);
      moverOffset(s.d, g.st, g.t0, then, past);
      if (past[0] === s.off[0] && past[1] === s.off[1] && past[2] === s.off[2]) continue;
      if (o[0] < s.min[0] + past[0] - 15 || o[0] > s.max[0] + past[0] + 15 || o[1] < s.min[1] + past[1] - 15 || o[1] > s.max[1] + past[1] + 15) continue;
      if (Math.abs(o[2] - 24 - (s.max[2] + past[2])) > 6) continue;
      o[0] += s.off[0] - past[0]; o[1] += s.off[1] - past[1]; o[2] += s.off[2] - past[2];
      return;
    }
  }

  // ------------------------------------------------------------ network state

  // every group not at rest in POS1: [[i, st, t0], ...]
  snapshot() {
    const out = [];
    for (const [i, g] of this.state) if (g.st !== POS1 || g.t0) out.push([i, g.st, g.t0]);
    return out;
  }

  // a state from the server ({i, st, t0} event or snapshot rows)
  apply(i, st, t0) {
    const g = this.state.get(i);
    if (!g) return;
    g.st = st; g.t0 = t0;
  }

  load(rows) {
    for (const g of this.state.values()) { g.st = POS1; g.t0 = 0; }
    for (const [i, st, t0] of rows || []) this.apply(i, st, t0);
  }

  // is a group moving at time t (for sounds)
  moving(i, t) {
    const g = this.state.get(i), d = this.byIndex.get(i);
    return (g.st === MOVE_1TO2 || g.st === MOVE_2TO1) && t >= g.t0 && t < g.t0 + d.dur;
  }

  // ------------------------------------------------------------ server logic

  // SetMoverState for the whole team (MatchTeam)
  setState(g, st, t0) {
    const s = this.state.get(g.i);
    s.st = st; s.t0 = t0;
    this.events.push({ type: 'mover', i: g.i, st, t0 });
  }

  // Use_BinaryMover
  use(d, activator, t) {
    const g = d.master; // only the master is used
    const s = this.state.get(g.i);
    if (!this.inArena(g)) return;
    s.activator = activator;
    if (s.st === POS1) {
      // start moving 50 msec later, because if this was player triggered,
      // level.time hasn't been advanced yet
      this.setState(g, MOVE_1TO2, t + 50);
      s.think = 0;
      return;
    }
    // if all the way up, just delay before coming down
    if (s.st === POS2) { s.think = t + g.wait; return; }
    // only partway down (or up) before reversing
    const total = g.dur;
    const partial = Math.min(total, t - s.t0);
    this.setState(g, s.st === MOVE_2TO1 ? MOVE_1TO2 : MOVE_2TO1, t - (total - partial));
    s.think = 0;
  }

  // G_UseTargets. self: the entity doing it, which never uses itself ("Entity
  // used itself"). A chain that comes back round (relay A -> B -> A) would
  // recurse until the stack overflows: it stops USE_DEPTH deep.
  useTargets(target, activator, t, self = null) {
    if (!target || this.useDepth >= USE_DEPTH) return;
    this.useDepth = (this.useDepth || 0) + 1;
    try {
      for (const d of this.defs) if (d !== self && d.keys.targetname === target) this.use(d, activator, t);
      for (const tr of this.triggers) if (tr !== self && tr.kind === 'multi' && tr.targetname === target) this.multiTrigger(tr, activator, t);
      for (const l of this.links) if (l !== self && l.targetname === target) this.useLink(l, activator, t);
    } finally {
      this.useDepth--;
    }
  }

  // a target_relay or target_delay used
  useLink(l, activator, t) {
    if (l.classname === 'target_relay') {
      // (Use_Target_Relay: the team flags only test a player that used it)
      const sf = num(l.spawnflags, 0);
      const team = activator?.team;
      if ((sf & 1) && activator && team !== 'red') return;
      if ((sf & 2) && activator && team !== 'blue') return;
      if (sf & 4) this.useRandomTarget(l.target, activator, t, l);
      else this.useTargets(l.target, activator, t, l);
    } else if (l.classname === 'target_delay') {
      // Use_Target_Delay: delay, else wait (default 1, never 0), + random * crandom seconds
      const wait = num(l.delay, 0) || num(l.wait, 1) || 1, random = num(l.random, 0);
      this.delays.push({ at: t + (wait + random * (Math.random() * 2 - 1)) * 1000, target: l.target, activator });
    }
  }

  // target_relay RANDOM: one of the targets (G_PickTarget), and only that one
  useRandomTarget(target, activator, t, self = null) {
    if (this.useDepth >= USE_DEPTH) return;
    const cands = [...this.defs.filter((d) => d.keys.targetname === target), ...this.links.filter((l) => l !== self && l.targetname === target)];
    if (!cands.length) return;
    const c = cands[Math.floor(Math.random() * cands.length)];
    if (c.brushes) this.use(c, activator, t);
    else this.useLink(c, activator, t);
  }

  // multi_trigger
  multiTrigger(tr, activator, t) {
    if (tr.gone || tr.next > t) return; // can't retrigger until the wait is over
    if (activator) {
      if ((tr.spawnflags & 1) && activator.team !== 'red') return;
      if ((tr.spawnflags & 2) && activator.team !== 'blue') return;
    }
    this.useTargets(tr.target, activator, t, tr);
    if (tr.wait > 0) tr.next = t + (tr.wait + tr.random * (Math.random() * 2 - 1)) * 1000;
    else tr.gone = true; // fires once
  }

  // G_Damage on a mover: shootable doors / buttons don't have health,
  // any damage uses them while they are closed
  damage(i, activator, t) {
    const d = this.byIndex.get(i);
    if (!d) return;
    const takedamage = d.health > 0 || this.autoDoor(d.master);
    if (!takedamage || this.state.get(d.master.i).st !== POS1) return;
    this.use(d, activator, t);
  }

  // A player the mover can't push out of the way (reported by their client
  // or found by a bot's pushPlayer). G_MoverTeam: the team stays where it
  // is this frame (its trajectory slips by the time lost), then
  // Blocked_Door: damage, and reverse unless it's a crusher. Returns the
  // damage to deal (the caller applies it), rate-limited to Q3's frames.
  blocked(i, t) {
    const d = this.byIndex.get(i);
    if (!d) return 0;
    const g = d.master, s = this.state.get(g.i);
    if (s.st !== MOVE_1TO2 && s.st !== MOVE_2TO1) return 0;
    if (t - s.blockT < FRAMETIME) return 0;
    const lost = FRAMETIME;
    s.blockT = t;
    if (g.kind === 'button') { this.setState(g, s.st, s.t0 + lost); return 0; } // no blocked function
    if (g.crusher) this.setState(g, s.st, s.t0 + lost); // crushers don't reverse
    else this.use(g, s.activator, t); // reverse direction
    return g.dmg;
  }

  // One server frame: arrivals (Reached_BinaryMover), returns
  // (ReturnToPos1), delayed targets and everything players touch.
  // (advance(t) first). players: [{team, dead, o, mins, maxs}]
  tick(t, players) {
    for (const g of this.groups) {
      const s = this.state.get(g.i);
      if (s.st === MOVE_1TO2 && t >= s.t0 + g.dur) {
        this.setState(g, POS2, t);
        // return to pos1 after a delay
        s.think = t + g.wait;
        for (const d of g.team) this.useTargets(d.keys.target, s.activator, t, d);
      } else if (s.st === MOVE_2TO1 && t >= s.t0 + g.dur) {
        this.setState(g, POS1, t);
      } else if (s.st === POS2 && s.think && t >= s.think) {
        // ReturnToPos1
        s.think = 0;
        this.setState(g, MOVE_2TO1, t);
      }
    }
    for (let k = 0; k < this.delays.length; k++) {
      const dl = this.delays[k];
      if (t < dl.at) continue;
      this.delays.splice(k--, 1);
      this.useTargets(dl.target, dl.activator, t);
    }
    for (const p of players) {
      if (p.dead) continue;
      const [pmin, pmax] = boxOf(p.o, p.mins, p.maxs);
      // G_TouchTriggers
      for (const tr of this.triggers) {
        if (!boxesOverlap(pmin, pmax, tr.min, tr.max)) continue;
        if (tr.kind === 'door') {
          // Touch_DoorTrigger: open, or keep open
          if (this.state.get(tr.g.i).st !== MOVE_1TO2) this.use(tr.g, p, t);
        } else if (tr.kind === 'plat') {
          // Touch_PlatCenterTrigger
          if (this.state.get(tr.g.i).st === POS1) this.use(tr.g, p, t);
        } else if (tr.target) this.multiTrigger(tr, p, t);
      }
      // the player's own clipping against plats and buttons (pmove's
      // touch entities): a box 1 unit bigger overlapping the mover
      const emin = [pmin[0] - 1, pmin[1] - 1, pmin[2] - 1], emax = [pmax[0] + 1, pmax[1] + 1, pmax[2] + 1];
      for (const sl of this.slots) {
        const d = sl.d;
        if (d.kind === 'door' || !sl.solid) continue;
        const off = sl.off;
        if (emin[0] > d.max[0] + off[0] || emax[0] < d.min[0] + off[0] || emin[1] > d.max[1] + off[1] || emax[1] < d.min[1] + off[1] ||
            emin[2] > d.max[2] + off[2] || emax[2] < d.min[2] + off[2]) continue;
        const s = this.state.get(d.master.i);
        if (d.kind === 'plat') {
          // Touch_Plat: delay return-to-pos1 by one second
          if (s.st === POS2) s.think = t + 1000;
        } else if (d.kind === 'button' && !d.health && s.st === POS1) {
          this.use(d, p, t); // Touch_Button
        }
      }
    }
  }

  // G_RadiusDamage reaching shootable movers: in range, and CanDamage (the
  // centre or a corner of it in sight, or the trace stops on it)
  splash(pos, radius, activator, t) {
    for (const s of this.slots) {
      const d = s.d, g = d.master;
      if (!(d.health > 0 || this.autoDoor(g)) || this.state.get(g.i).st !== POS1) continue;
      const mn = [d.min[0] + s.off[0], d.min[1] + s.off[1], d.min[2] + s.off[2]];
      const mx = [d.max[0] + s.off[0], d.max[1] + s.off[1], d.max[2] + s.off[2]];
      let dist = 0;
      for (let k = 0; k < 3; k++) {
        const v = pos[k] < mn[k] ? mn[k] - pos[k] : pos[k] > mx[k] ? pos[k] - mx[k] : 0;
        dist += v * v;
      }
      if (Math.sqrt(dist) >= radius) continue;
      const c = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2];
      const pts = [c, [c[0] + 15, c[1] + 15, c[2]], [c[0] + 15, c[1] - 15, c[2]], [c[0] - 15, c[1] + 15, c[2]], [c[0] - 15, c[1] - 15, c[2]]];
      const seen = pts.some((pt) => {
        const tr = this.world.trace(pos, pt, undefined, undefined, null, -1, MASK_SHOT);
        return tr.fraction === 1 || tr.brush?.mover === d.i;
      });
      if (seen) this.damage(d.i, activator, t);
    }
  }

  takeEvents() { const e = this.events; this.events = []; return e; }
}

// Door teams that open for someone walking up to them: auto doors, and
// doors a trigger_multiple reaches (through buttons, relays and delays).
// The rest need a button pressed.
function walkOpenDoors(map) {
  const defs = moverDefs(map);
  const names = new Set((map.triggers || []).map((t) => t.target).filter(Boolean));
  for (let grew = true; grew;) {
    grew = false;
    const more = [];
    for (const d of defs) if (d.kind === 'button' && names.has(d.keys.targetname)) more.push(d.keys.target);
    for (const l of map.links || []) if (names.has(l.targetname)) more.push(l.target);
    for (const n of more) if (n && !names.has(n)) { names.add(n); grew = true; }
  }
  const open = new Set();
  for (const d of defs) {
    const g = d.master;
    if (g.kind !== 'door') continue;
    if ((!g.keys.targetname && !g.health) || g.team.some((x) => names.has(x.keys.targetname))) open.add(d.i);
  }
  return open;
}

// A static, non-simulating view: movers at rest (plats down, buttons out).
// doors 'open': no door collides (the menu's attract mode); 'nav': only
// doors that need a button collide (bot navigation walks through the rest,
// which open as a bot comes up to them).
const restCache = new WeakMap();
export function restWorld(map, base, { doors = 'open' } = {}) {
  if (!moverDefs(map).length) return base;
  const key = map.movers;
  let per = restCache.get(key);
  if (!per) restCache.set(key, per = new Map());
  const k = `${doors}`;
  const got = per.get(k);
  if (got && got.base === base) return got.world;
  const m = new Movers(map, base, { arena: null });
  const open = doors === 'nav' ? walkOpenDoors(map) : null;
  for (const sl of m.slots) if (sl.d.kind === 'door') sl.solid = !!open && !open.has(sl.d.i);
  m.world.ridesPlats = doors === 'nav'; // plats run: the graph can ride them (shared/nav.js)
  per.set(k, { base, world: m.world });
  return m.world;
}
