// Game modes, after Quake 3's gametypes (g_team.c, g_main.c, g_combat.c)
// and Rocket Arena 3:
//  ffa      free for all (GT_FFA)
//  tdm      team deathmatch (GT_TEAM): red vs blue, friendly fire off,
//           team score = team frags, fraglimit on the team score
//  ctf      capture the flag (GT_CTF): carry the enemy flag to your own
//           while yours is home; Q3's personal scoring (capture 5,
//           recovery 1, carrier frag 2); dropped flags return in 30 s
//  tourney  1v1 (GT_TOURNAMENT): two fighters, the rest queue as
//           spectators; after a match the loser goes to the back
//  ra       Rocket Arena 3: rounds of last man standing, no respawn, all
//           weapons, 100 health + 100 armor, nothing on the map, no self
//           or falling damage; the winner stays, the loser rotates out
//  ca       Clan Arena (CPMA): Rocket Arena for teams, 100 health + 150
//           armor; the last team standing wins the round
//  ft       Freeze Tag (CPMA): team rounds on the normal map with items;
//           the fallen freeze where they died until a teammate thaws them
//           (stand by them for 3 s); a team that is all frozen loses
// Round endings wait a moment before the winner is decided (CPMA's Duel
// Arena rule), so a rocket already in the air can still make it a draw.
// During a round's countdown shots only hurt their owner.
// The room calls these hooks; everything mode specific lives here.
//
// Ported from the Quake III Arena source code, Copyright (C) 1999-2005 Id
// Software, Inc., and changed for Beastwars. GPL-2.0-or-later: see LICENSE
// and NOTICE.md.

import { boxesOverlap } from './game.js';
import { waterLevelAt, CONTENTS_LAVA, CONTENTS_SLIME } from './pmove.js';

export const MODES = {
  ffa: { name: 'Free For All', short: 'FFA' },
  tdm: { name: 'Team Deathmatch', short: 'TDM', teams: true },
  ctf: { name: 'Capture the Flag', short: 'CTF', teams: true, flags: true },
  tourney: { name: 'Tourney (1v1)', short: '1v1', duel: true },
  ra: { name: 'Rocket Arena', short: 'RA', duel: true, rounds: true, arena: true },
  ca: { name: 'Clan Arena', short: 'CA', teams: true, rounds: true, arena: true },
  ft: { name: 'Freeze Tag', short: 'FT', teams: true, rounds: true, freeze: true },
};
export const MODE_IDS = Object.keys(MODES);
export const TEAMS = ['red', 'blue'];

// Q3 CTF (non-Team Arena) scoring, g_team.h
const CTF_CAPTURE_BONUS = 5;
const CTF_RECOVERY_BONUS = 1;
const CTF_FRAG_CARRIER_BONUS = 2;
const CTF_FLAG_RETURN_TIME = 30000; // a dropped flag item lives 30 s, then returns
const FLAG_TOUCH = [36, 60]; // horizontal / vertical reach to touch a flag
const ROUND_START_DELAY = 3000;
const ROUND_END_DELAY = 3000;
const ROUND_DRAW_DELAY = 1000; // CPMA DA: a trade within this is a draw

const RA_HEALTH = 100;
const RA_ARMOR = 100;
const CA_HEALTH = 100;
const CA_ARMOR = 150;
// Freeze Tag
const THAW_TIME = 3000;
const THAW_RANGE = 72; // how close a thawing teammate stands
const AUTO_THAW = 120000;
const REFREEZE_RATE = 0.5; // an abandoned thaw melts back at half speed
// deaths that don't freeze you (you respawn as usual): "lava thaws you"
const NO_FREEZE = new Set(['falling', 'lava', 'slime', 'water', 'hurt', 'switch', 'telefrag']); // (a telefrag gibs)

// ProMode (CPMA) item respawn times by mode, ms
const CPM_WEAPON_RESPAWN = { ffa: 5000, tdm: 30000, ctf: 10000, tourney: 15000, ft: 15000 };
const CPM_ITEM_RESPAWN = { ammo: 30000, health: 30000 };

export function sanitizeMode(m) { return typeof m === 'string' && Object.hasOwn(MODES, m) ? m : 'ffa'; }
export const isTeamMode = (room) => !!MODES[room.settings.mode]?.teams;
export const isDuelMode = (room) => !!MODES[room.settings.mode]?.duel;
export const isRoundMode = (room) => !!MODES[room.settings.mode]?.rounds;
export const isArenaMode = (room) => !!MODES[room.settings.mode]?.arena;
export const sameTeam = (room, a, b) => isTeamMode(room) && a && b && a !== b && a.team && a.team === b.team;

// ------------------------------------------------------------ teams & queue
// Team for a newcomer (or everyone, on a mode change). Duel queues only
// apply once the real match starts: during warmup everybody plays.
export function assignTeam(room, p, t) {
  const mode = MODES[room.settings.mode];
  // a watcher (joined spectate-only) stays out of every team and queue
  if (p.watch) { p.team = 'spectator'; p.queueAt = null; return; }
  if (mode.teams) {
    const count = { red: 0, blue: 0 };
    for (const q of room.players.values()) if (q !== p && count[q.team] !== undefined) count[q.team]++;
    p.team = count.red < count.blue ? 'red' : count.blue < count.red ? 'blue' : (Math.random() < 0.5 ? 'red' : 'blue');
  } else if (mode.duel && room.phase === 'match') {
    const fighters = [...room.players.values()].filter((q) => q !== p && q.team === 'free');
    p.team = fighters.length < 2 ? 'free' : 'spectator';
    if (p.queueAt == null) p.queueAt = t;
  } else {
    p.team = 'free';
  }
}

export function reassignAll(room, t) {
  // duel queues keep their order: the winner (waiting longest) and the next
  // challenger fight, whoever just lost is at the back
  const qa = (p) => p.queueAt ?? p.joinTime;
  const players = [...room.players.values()].sort((a, b) => (qa(a) - qa(b)) || (a.joinTime - b.joinTime));
  for (const p of players) p.team = null;
  for (const p of players) assignTeam(room, p, t);
}

// the queue: spectators (not watchers) in the order they started waiting
export function queue(room) {
  return [...room.players.values()].filter((p) => p.team === 'spectator' && !p.watch).sort((a, b) => (a.queueAt ?? a.joinTime) - (b.queueAt ?? b.joinTime));
}

// loser to the back of the queue, the next challenger in
export function rotateDuel(room, loser, t) {
  const next = queue(room)[0];
  if (!next || !loser) return false;
  loser.team = 'spectator';
  loser.queueAt = t;
  loser.dead = true;
  next.team = 'free';
  return true;
}

// ------------------------------------------------------------ spawning
export function spawnRules(room, p) {
  const mode = room.settings.mode;
  if (p.team === 'spectator') return { spectate: true };
  if (mode === 'ra') return { loadout: 'all', health: RA_HEALTH, armor: RA_ARMOR };
  if (mode === 'ca') return { loadout: 'all', health: CA_HEALTH, armor: CA_ARMOR };
  return {};
}

// how long a map item takes to come back after it is taken (Touch_Item):
// its own wait / random keys, else the item's time. Q3 (g_items.c): team
// deathmatch has slow weapon respawns (g_weaponTeamRespawn 30). ProMode
// uses CPMA's mode tables.
const Q3_TEAM_WEAPON_RESPAWN = 30000;
export function itemRespawn(room, it, rand = Math.random) {
  let ms = it.wait ? it.wait * 1000 : baseRespawn(room, it.def);
  if (it.random) ms = Math.max(1000, ms + (rand() * 2 - 1) * it.random * 1000);
  return ms;
}

function baseRespawn(room, def) {
  if (!room.settings.promode) return def.kind === 'weapon' && room.settings.mode === 'tdm' ? Q3_TEAM_WEAPON_RESPAWN : def.respawn;
  if (def.kind === 'weapon') return CPM_WEAPON_RESPAWN[room.settings.mode] ?? def.respawn;
  if (def.kind === 'health' && def.amount === 100) return def.respawn; // (the mega follows its own rule)
  return CPM_ITEM_RESPAWN[def.kind] ?? def.respawn;
}

// team spawns: CTF players start at their own end of the map
export function spawnCandidates(room, p) {
  const spawns = room.map.spawns;
  // maps with team spawn points (Q3 CTF maps): your side's, in team modes
  if (isTeamMode(room) && TEAMS.includes(p.team)) {
    const own = spawns.filter((s) => s.team === p.team);
    if (own.length) return own;
  }
  if (room.settings.mode !== 'ctf' || !room.flags) return spawns;
  const own = room.flags[p.team]?.base, other = room.flags[p.team === 'red' ? 'blue' : 'red']?.base;
  if (!own || !other) return spawns;
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const mine = spawns.filter((s) => d(s.origin, own) < d(s.origin, other));
  return mine.length ? mine : spawns;
}

// ------------------------------------------------------------ damage
// true: this hit does nothing at all, not even knockback. Before a round
// starts, fire only hurts yourself (CPMA's CA warmup rule).
export function damageBlocked(room, targ, attacker) {
  return isRoundMode(room) && room.phase === 'match' && room.round?.state === 'starting' && !!attacker && attacker !== targ;
}

// returns false if this damage shouldn't happen (knockback still does)
export function damageAllowed(room, targ, attacker, mod) {
  if (sameTeam(room, targ, attacker)) return false; // g_friendlyFire 0
  if (isArenaMode(room)) {
    if (targ === attacker) return false; // RA: no self damage
    if (mod === 'falling') return false;
  }
  return true;
}

// ------------------------------------------------------------ scoring
export function onKill(room, targ, attacker) {
  const mode = room.settings.mode;
  if (mode === 'ra') return; // rounds are the score
  if (attacker && attacker !== targ) {
    if (sameTeam(room, targ, attacker)) attacker.frags--; // team kill
    else {
      attacker.frags++;
      if (mode === 'ctf' && targ.carrying) attacker.frags += CTF_FRAG_CARRIER_BONUS;
    }
  } else {
    targ.frags--;
  }
}

export function teamScores(room) {
  if (!isTeamMode(room)) return null;
  if (room.settings.mode === 'ctf') return { ...room.captures };
  if (isRoundMode(room)) return { ...room.roundWins };
  const s = { red: 0, blue: 0 };
  for (const p of room.players.values()) if (s[p.team] !== undefined) s[p.team] += p.frags;
  return s;
}

// has someone (a player or a team) reached the limit? -> winner info
export function limitReached(room) {
  const mode = room.settings.mode;
  if (mode === 'ctf') {
    const cl = room.settings.capturelimit;
    for (const t of TEAMS) if (cl > 0 && room.captures[t] >= cl) return { team: t };
    return null;
  }
  const fl = room.settings.fraglimit;
  if (!(fl > 0)) return null;
  if (mode === 'tdm' || mode === 'ca' || mode === 'ft') {
    const s = teamScores(room);
    for (const t of TEAMS) if (s[t] >= fl) return { team: t };
    return null;
  }
  for (const p of room.players.values()) if (p.team !== 'spectator' && p.frags >= fl) return { id: p.id };
  return null;
}

// ScoreIsTied: the top two (players, or the teams) level
export function scoreTied(room) {
  if (isTeamMode(room)) { const s = teamScores(room); return s.red === s.blue; }
  const list = [...room.players.values()].filter((p) => p.team !== 'spectator').sort((a, b) => b.frags - a.frags);
  return list.length >= 2 && list[0].frags === list[1].frags;
}

export function leaderInfo(room) {
  if (isTeamMode(room)) {
    const s = teamScores(room);
    return { team: s.red === s.blue ? null : s.red > s.blue ? 'red' : 'blue' };
  }
  const list = [...room.players.values()].filter((p) => p.team !== 'spectator').sort((a, b) => b.frags - a.frags);
  return { id: list[0]?.id ?? null };
}

// ------------------------------------------------------------ CTF flags
// Flag bases come from the map (team_CTF_*flag); maps without them get the
// two spawn points furthest apart.
export function setupFlags(room) {
  room.captures = { red: 0, blue: 0 };
  room.flags = null;
  if (room.settings.mode !== 'ctf') return;
  let bases = room.map.flags;
  if (!bases) {
    const sp = room.map.spawns;
    let best = null, bd = -1;
    for (let i = 0; i < sp.length; i++) {
      for (let j = i + 1; j < sp.length; j++) {
        const a = sp[i].origin, b = sp[j].origin;
        const d = Math.hypot(a[0] - b[0], a[1] - b[1], (a[2] - b[2]) * 2);
        if (d > bd) { bd = d; best = [a, b]; }
      }
    }
    bases = best ? { red: best[0], blue: best[1] } : { red: [0, 0, 24], blue: [0, 0, 24] };
  }
  room.flags = {};
  for (const t of TEAMS) {
    const b = [bases[t][0], bases[t][1], bases[t][2]];
    room.flags[t] = { team: t, base: b, pos: [...b], state: 'base', carrier: null, droppedAt: 0 };
  }
}

function resetFlag(room, f) {
  if (f.carrier != null) { const c = room.players.get(f.carrier); if (c) c.carrying = null; }
  f.state = 'base'; f.carrier = null; f.pos = [...f.base]; f.droppedAt = 0;
}

// a carrier died, left or went to spectate: the flag falls where they were
export function dropFlag(room, p, t) {
  if (!room.flags || !p.carrying) return;
  const f = room.flags[p.carrying];
  p.carrying = null;
  if (!f) return;
  const down = room.world.trace(p.o, [p.o[0], p.o[1], p.o[2] - 512], [-15, -15, -24], [15, 15, 32]);
  f.state = 'dropped'; f.carrier = null; f.droppedAt = t;
  f.pos = down.startsolid ? [...p.o] : [...down.endpos];
  room.event({ type: 'ctf', e: 'drop', flag: f.team, id: p.id, o: f.pos.map(Math.round) });
  // G_RunItem: a flag that comes to rest where nobody could fetch it (a
  // pit's trigger_hurt on the way down, lava, slime) goes home at once
  if (unreachable(room, p.o, f.pos)) {
    resetFlag(room, f);
    room.event({ type: 'ctf', e: 'return', flag: f.team, id: null });
  }
}

function unreachable(room, from, pos) {
  const hurts = room.map?.hurts;
  if (hurts?.length) {
    const mn = [pos[0] - 15, pos[1] - 15, Math.min(from[2], pos[2]) - 24], mx = [pos[0] + 15, pos[1] + 15, Math.max(from[2], pos[2]) + 32];
    if (hurts.some((h) => boxesOverlap(mn, mx, h.min, h.max))) return true;
  }
  return !!(waterLevelAt(room.world, pos).type & (CONTENTS_LAVA | CONTENTS_SLIME));
}

const touching = (p, pos) => Math.hypot(p.o[0] - pos[0], p.o[1] - pos[1]) < FLAG_TOUCH[0] && Math.abs(p.o[2] - pos[2]) < FLAG_TOUCH[1];

export function tickFlags(room, t) {
  if (!room.flags) return;
  for (const f of Object.values(room.flags)) {
    if (f.state === 'taken') {
      const c = room.players.get(f.carrier);
      if (!c || c.dead) { if (c) dropFlag(room, c, t); else resetFlag(room, f); continue; }
      f.pos = [...c.o];
    } else if (f.state === 'dropped' && t - f.droppedAt > CTF_FLAG_RETURN_TIME) {
      resetFlag(room, f);
      room.event({ type: 'ctf', e: 'return', flag: f.team, id: null });
    }
  }
  if (room.intermissionUntil) return;
  for (const p of room.players.values()) {
    if (p.dead || !room.flags[p.team]) continue;
    const own = room.flags[p.team], enemy = room.flags[p.team === 'red' ? 'blue' : 'red'];
    // Team_TouchEnemyFlag: take it (from its base or from the floor)
    if (!p.carrying && enemy.state !== 'taken' && touching(p, enemy.pos)) {
      enemy.state = 'taken'; enemy.carrier = p.id; p.carrying = enemy.team;
      room.event({ type: 'ctf', e: 'take', flag: enemy.team, id: p.id });
    }
    // Team_TouchOurFlag: return it from the floor...
    if (own.state === 'dropped' && touching(p, own.pos)) {
      resetFlag(room, own);
      p.frags += CTF_RECOVERY_BONUS;
      room.event({ type: 'ctf', e: 'return', flag: own.team, id: p.id });
    }
    // ...or, while it's home, capture with the enemy flag
    if (own.state === 'base' && p.carrying && touching(p, own.base)) {
      const taken = room.flags[p.carrying];
      resetFlag(room, taken);
      room.captures[p.team]++;
      p.frags += CTF_CAPTURE_BONUS;
      room.event({ type: 'ctf', e: 'capture', flag: taken.team, id: p.id, team: p.team, score: { ...room.captures } });
      room.checkLimits();
    }
  }
}

export function flagInfo(room) {
  if (!room.flags) return null;
  return TEAMS.map((t) => { const f = room.flags[t]; return { t, s: f.state, c: f.carrier, p: f.pos.map(Math.round), b: f.base.map(Math.round) }; });
}

// ------------------------------------------------------------ rounds (RA, CA, FT)
export function startRound(room, t) {
  room.round = { n: (room.round?.n || 0) + 1, state: 'starting', at: t + ROUND_START_DELAY, teams: teamsOn(room) };
  for (const p of room.players.values()) {
    p.frozen = null;
    if (p.team === 'spectator') { p.dead = true; continue; }
    room.spawn(p);
  }
  room.event({ type: 'round', e: 'start', n: room.round.n, at: room.round.at, fighters: [...room.players.values()].filter((p) => p.team !== 'spectator').map((p) => p.id) });
}

// the teams with anyone on them
function teamsOn(room) {
  return TEAMS.filter((tm) => [...room.players.values()].some((p) => p.team === tm));
}

// CA: a newcomer (or a rejoin) during a round under way waits, dead, for
// the next one: a round is fought by those it started with
export function waitsForRound(room) {
  return room.settings.mode === 'ca' && room.phase === 'match' && !!room.round && room.round.state !== 'starting';
}

// RA / CA: nobody respawns during a round; FT: only the frozen wait
export function canRespawn(room, p) {
  if (p.team === 'spectator') return false;
  if (!isRoundMode(room) || room.phase !== 'match') return true;
  return room.settings.mode === 'ft' && !p.frozen;
}

// Is the round decided? -> { winner } or { team } (null inside: a draw), else null
function roundOutcome(room) {
  const fighters = [...room.players.values()].filter((p) => p.team !== 'spectator');
  const standing = (p) => (room.settings.mode === 'ft' ? !p.frozen : !p.dead);
  if (room.settings.mode === 'ra') {
    const alive = fighters.filter(standing);
    return fighters.length >= 2 && alive.length <= 1 ? { winner: alive[0]?.id ?? null } : null;
  }
  const on = TEAMS.filter((tm) => fighters.some((p) => p.team === tm));
  // a round that began one-sided is no contest (tickRounds restarts it once
  // both sides have players); one whose other side emptied is a draw
  if ((room.round.teams?.length ?? 2) < 2) return null;
  if (on.length < 2) return { team: null };
  const up = on.filter((tm) => fighters.some((p) => p.team === tm && standing(p)));
  return up.length <= 1 ? { team: up[0] ?? null } : null;
}

export function tickRounds(room, t) {
  if (!isRoundMode(room) || room.phase !== 'match' || room.intermissionUntil || !room.round) return;
  const r = room.round;
  if (r.state === 'starting') r.teams = teamsOn(room); // (whoever joins in the countdown fights)
  if (r.state === 'starting' && t >= r.at) { r.state = 'fight'; room.event({ type: 'round', e: 'fight', n: r.n }); }
  // the other side has players at last: a fresh round for both (nobody
  // takes one alone, against a newcomer waiting for it to end)
  if (room.settings.mode !== 'ra' && r.state === 'fight' && r.teams.length < 2 && teamsOn(room).length === 2) { startRound(room, t); return; }
  if (room.settings.mode === 'ft') tickFreeze(room, t);
  if (r.state === 'fight') {
    // decided: wait a moment, a shot already on its way may still land
    if (roundOutcome(room)) { r.state = 'closing'; r.at = t + ROUND_DRAW_DELAY; }
  } else if (r.state === 'closing' && t >= r.at) {
    const out = roundOutcome(room) || {};
    const winner = out.winner != null ? room.players.get(out.winner) : null;
    if (winner) winner.frags++;
    if (out.team) room.roundWins[out.team]++;
    r.state = 'over'; r.at = t + ROUND_END_DELAY; r.winner = winner?.id ?? null; r.team = out.team ?? null;
    room.event({ type: 'round', e: 'end', n: r.n, winner: r.winner, team: r.team, ts: teamScores(room) });
    room.checkLimits();
  } else if (r.state === 'over' && t >= r.at) {
    // RA: the winner stays; a loser makes way for the next in the queue
    if (room.settings.mode === 'ra') {
      const losers = [...room.players.values()].filter((p) => p.team !== 'spectator' && p.id !== r.winner);
      if (losers.length && queue(room).length) rotateDuel(room, losers[Math.floor(Math.random() * losers.length)], t);
    }
    room.broadcastTeams();
    startRound(room, t);
  }
}

// ------------------------------------------------------------ Freeze Tag
// true: this death freezes the victim (in a Freeze Tag match)
export function freezes(room, mod) {
  return room.settings.mode === 'ft' && room.phase === 'match' && !!room.round && !NO_FREEZE.has(mod);
}

// Thawing: teammates standing by a popsicle melt it, scoring a point per
// second of thawing. Left alone it slowly refreezes. After AUTO_THAW it
// thaws by itself (the player respawns at a spawn point).
function tickFreeze(room, t) {
  const dt = Math.min(100, t - (room.freezeT ?? t));
  room.freezeT = t;
  for (const p of room.players.values()) {
    const f = p.frozen;
    if (!f) continue;
    if (t - f.since > AUTO_THAW) { p.frozen = null; room.spawn(p); continue; }
    const thawers = [...room.players.values()].filter((q) => q !== p && q.team === p.team && !q.dead &&
      Math.hypot(q.o[0] - f.o[0], q.o[1] - f.o[1]) < THAW_RANGE && Math.abs(q.o[2] - f.o[2]) < 60);
    if (thawers.length) {
      f.thaw += dt / THAW_TIME;
      for (const q of thawers) {
        q.thawMs = (q.thawMs || 0) + dt;
        if (q.thawMs >= 1000) { q.thawMs -= 1000; q.frags++; }
      }
      if (f.thaw >= 1) {
        p.frozen = null;
        room.spawn(p, { origin: f.o, yaw: f.yaw });
        room.event({ type: 'thaw', id: p.id, by: thawers[0].id });
      }
    } else {
      f.thaw = Math.max(0, f.thaw - (dt / THAW_TIME) * REFREEZE_RATE);
    }
  }
}

// bots: go and thaw the nearest frozen teammate
export function thawGoal(room, p) {
  if (room.settings.mode !== 'ft' || p.dead) return null;
  let best = null, bd = Infinity;
  for (const q of room.players.values()) {
    if (!q.frozen || q.team !== p.team) continue;
    const d = Math.hypot(q.frozen.o[0] - p.o[0], q.frozen.o[1] - p.o[1]);
    if (d < bd) { bd = d; best = q.frozen.o; }
  }
  return best;
}

// ------------------------------------------------------------ bots
// CTF roles for bots: half attack the enemy flag, half defend their own
export function ctfGoal(room, p) {
  if (room.settings.mode !== 'ctf' || !room.flags || !room.flags[p.team]) return null;
  const own = room.flags[p.team], enemy = room.flags[p.team === 'red' ? 'blue' : 'red'];
  if (p.carrying) return own.base;                            // bring it home
  if (own.state === 'dropped') return own.pos;                  // return our flag
  if (own.state === 'taken') {                                  // chase our flag carrier
    const c = room.players.get(own.carrier);
    if (c) return c.o;
  }
  if (p.id % 2 === 0 && enemy.state !== 'taken') return enemy.pos; // attackers
  if (enemy.state === 'taken') {                                // escort our carrier
    const c = room.players.get(enemy.carrier);
    if (c && c !== p) return c.o;
  }
  return null; // defenders: guard / collect items near home
}
