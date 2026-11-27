// A game room: authoritative for health, armor, ammo, items, missiles,
// hit detection (with lag-compensated rewinding of other players) and
// scoring. Player movement is simulated by each client with the shared Q3
// pmove at that client's own frame rate, then reported here.

import { MEDALS } from './medals.js';
import { CollisionWorld, MASK_SHOT } from './collision.js';
import { getMap as getBuiltinMap, MAP_LIST } from './maps.js';
import { BotController, BOT_NAMES } from './bots.js';
import { PRESETS, cardLook } from './appearance.js';
import { Movers, moverDefs } from './movers.js';

// Where maps come from: the Node server plugs in its Q3 map library, the
// browser's local (solo) worker plugs in maps it downloaded.
let mapProvider = getBuiltinMap;
export function setMapProvider(fn) { mapProvider = fn; }
const getAnyMap = (id) => mapProvider(id);
import {
  WEAPONS, ITEMS, MAX_AMMO, SPAWN_HEALTH, MAX_HEALTH, ARMOR_PROTECTION,
  RESPAWN_DELAY, FORCE_RESPAWN, GIB_HEALTH, ITEM_MINS, ITEM_MAXS,
  shotgunPattern, machinegunEnd, missileTrajectory, evalTrajectory, evalTrajectoryDelta, radiusDamage,
  knockbackVelocity, boxesOverlap, muzzlePoint, spawnLoadout, sanitizeWeaponSettings,
  stepMissile, missileWeapon, railTrace, MISSILE_KIND, gauntletTrace,
  POWERUPS, POWERUP_DURATION, QUAD_FACTOR, HASTE_FACTOR, powerupBits, sanitizePowerups, FALL_DAMAGE,
  simulateDrop, dropPosition, DROP_TIME, knockbackScale, splashRadiusFor,
  CPM_ARMOR, CPM_ARMOR_TOPUP, CPM_ARMOR_CAP, CPM_MEGA_RESPAWN, bfgScale,
} from './game.js';
import { PLAYER_MINS, waterLevelAt, CONTENTS_LAVA, CONTENTS_SLIME } from './pmove.js';
import * as Modes from './modes.js';
import { sampleAt } from './lagcomp.js';
import { traceShot, bodySpot, inHeadZone, sanitizeHitboxes, HEADSHOT_FACTOR, HEADSHOT_WEAPONS, hitTop, hitBox, HIT_HALF, HIT_MINS, CORPSE_MINS, CORPSE_MAXS } from './hitbox.js';
import { PROTO, TAG_STATE, SnapEncoder, quantizeEntity, quantizeMe, decodeState } from './netcodec.js';
import { interestFor, pvsOf } from './interest.js';

const TICK_MS = 16; // ~62 Hz simulation (events go out every tick)
const SNAP_EVERY = 1; // ~62 Hz snapshots (a slow connection gets every other one: netSlow)
const SLOW_MS = 2000; // a v2 client that's backed up or acks late gets half the snapshots this long
const SLOW_BUFFERED = 64 * 1024; // socket bytes waiting that count as backed up
const HISTORY_MS = 1000;
const TELEPORT_EXIT_REACH = 128; // how far from a teleporter's exit a state may say it just came out
// How far back a hitscan shot may rewind the others (lag compensation).
// It needs the shooter's one-way latency plus their interpolation delay
// (client/game.js INTERP_MAX: up to 250): 500 covers a 500 ms round trip at
// the largest delay. (Unlagged has no cap but its ~1 s history.)
export const MAX_REWIND = 500;
const INTERMISSION_MS = 12000; // the winner scene (render/victory.js), then the scoreboard
// Voice chat (client/voice.js). The room only forwards: WebRTC signalling
// to one player, and the relay fallback's audio to the players who asked
// for a speaker's relay. Both ends must have voice on, be humans, and be on
// the same side of the spectator line (spectators talk among themselves).
export const RTC_MAX_BYTES = 6000;               // one signalling payload (an SDP is 1-4 KB)
export const RTC_BURST = 60; export const RTC_RATE = 20; // signalling messages: burst, then per second
export const VOICE_MAX_BYTES = 700;               // one relayed voice packet
export const VOICE_BURST = 16000; export const VOICE_RATE = 10000; // relay bytes a speaker may send: burst, then per second
const VOICE_DOWN_BURST = 48000, VOICE_DOWN_RATE = 32000; // relay bytes a listener may receive

const now = () => Math.floor(performance.now());
const SPOT = { pos: [0, 0, 0], normal: [0, 0, 0], part: -1, exact: false }; // (hitInfo's scratch)
// token bucket: false when there's not enough left for `cost`
export function spend(b, cost, burst, rate, t = now()) {
  b.v = Math.min(burst, b.v + ((t - b.t) * rate) / 1000);
  b.t = t;
  if (b.v < cost) return false;
  b.v -= cost;
  return true;
}
// Corpses (Q3's body queue): shootable until they sink, gibbed at
// GIB_HEALTH. Their ids share the entity number space with players.
const CORPSE_BASE = 100000000;
// Bots' ids start here and count up per room; the lobby's connection ids stay below it
export const BOT_ID_BASE = 1000000;
const CORPSE_TIME = 12000; // matches the client ragdoll
// Warmup (like Q3 g_doWarmup / CPMA ready-up): free for all with every
// weapon until all humans are ready, then a countdown and the real match.
const COUNTDOWN_MS = 5000;
// Match management (CPMA): timeouts, votes
const TIMEOUT_MS = 60000;
const TIMEOUTS_PER_MATCH = 2;
const VOTE_MS = 20000;
const VOTE_COOLDOWN = 30000; // per caller, after a vote they called
const MAP_VOTE_DELAY = 30000; // no map votes this soon after a map loads
// Commands that go out to everyone (chat lines, ready / team changes, votes,
// timeouts...): a token bucket per player, well above what a person types or
// clicks, so a flood can't make the room broadcast at network speed. The
// host's settings (a click per bot added) have their own, larger one.
export const CMD_LIMITED = new Set(['chat', 'ready', 'team', 'play', 'vote', 'callvote', 'timeout', 'timein', 'forfeit']);
export const CMD_BURST = 10, CMD_RATE = 2;          // per second
export const SETTINGS_BURST = 30, SETTINGS_RATE = 5;
// what a watcher (spectate-only) may not do
const WATCHER_BLOCKED = new Set(['fire', 'team', 'ready', 'callvote', 'vote', 'settings', 'timeout', 'timein', 'forfeit', 'mblock', 'fall', 'respawn']);
// a dead body is Q3's box, flat (maxs[2] = -8): shared/hitbox.js
const r1 = (v) => Math.round(v * 10) / 10;
// the Q3 box for movement, pickups, triggers and telefrags; shots and
// splash use the hitbox, whose top follows the beast (shared/hitbox.js)
const DUCK_MAXS = [15, 15, 16];
const STAND_MAXS = [15, 15, 32];
// a player's Q3 box in the world, crouched or standing
const boxMin = (p) => [p.o[0] + PLAYER_MINS[0], p.o[1] + PLAYER_MINS[1], p.o[2] + PLAYER_MINS[2]];
const boxMax = (p) => {
  const m = (p.fl & 1) ? DUCK_MAXS : STAND_MAXS;
  return [p.o[0] + m[0], p.o[1] + m[1], p.o[2] + m[2]];
};

export class Room {
  constructor(code, settings, onEmpty) {
    this.code = code;
    this.settings = { ...settings, ...sanitizeWeaponSettings(settings.weapons, settings.loadout), powerups: sanitizePowerups(settings.powerups) };
    this.onEmpty = onEmpty;
    this.players = new Map(); // id -> player
    this.ownerId = null;
    this.missiles = new Map(); // rockets and grenades
    this.nextMissileId = 1;
    this.events = [];
    this.tickCount = 0;
    this.bots = new Map(); // id -> BotController
    this.nextBotId = BOT_ID_BASE;
    this.settings.bots = Math.max(0, Math.min(15, settings.bots | 0));
    this.settings.botSkill = Math.max(0, Math.min(3, settings.botSkill ?? 1));
    this.settings.warmup = settings.warmup !== false;
    this.settings.mode = Modes.sanitizeMode(settings.mode);
    this.settings.capturelimit = Math.max(0, Math.min(50, Number(settings.capturelimit ?? 8) || 0));
    this.settings.promode = !!settings.promode; // CPM movement, armor and item rules
    this.settings.hitboxes = sanitizeHitboxes(settings.hitboxes); // where blood goes: 'precise' on the body (default), 'classic' on the box (hits are always the Q3 box)
    this.settings.headshots = !!settings.headshots; // x1.5 for hitscan hits in the box's top fifth
    this.vote = null;
    this.pause = null;
    this.phase = this.settings.warmup ? 'warmup' : 'match';
    this.countdownEnd = 0;
    // optional (fromMode, toMode) => refusal text or null: the Node server
    // caps its arenas per pool (1v1 vs the rest), see server/rooms.js
    this.modeGuard = null;
    // v2 snapshots since the last stats read (server/roomstats.js)
    this.netStats = { sent: 0, bytes: 0, ents: 0, full: 0, halved: 0 };
    this.loadMap(settings.map);
    // no warmup: a round mode's match, and so its first round, starts now
    // (players who join during its countdown are spawned into it)
    if (this.phase === 'match' && Modes.isRoundMode(this)) Modes.startRound(this, now());
    this.nextTick = now();
    this.schedule();
  }

  // The tick clock: each tick due at nextTick, late ones run back to back
  // (a coarse or throttled timer, e.g. Windows' 15.6 ms steps or a busy
  // host tab, made the game run slow: bots and snapshots lag behind, a tick
  // is always TICK_MS of game). Far behind (a stall): start over from now.
  schedule() {
    this.timer = setTimeout(() => {
      if (this.closed) return;
      const t = now();
      if (t - this.nextTick > TICK_MS * 6) this.nextTick = t;
      try {
        for (let n = 0; n < 4 && t >= this.nextTick; n++) { this.tick(); this.nextTick += TICK_MS; }
      } catch (e) { this.crash(e); return; }
      this.schedule();
    }, Math.max(0, this.nextTick - now()));
  }

  // A throw out of the room's own clock (a bug): it would throw again every
  // tick, so the room stops here. onCrash(err), set by whoever hosts it,
  // sends its players back to the lobby; it must not take other rooms (on
  // the same thread) down with it.
  crash(err) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    if (this.onCrash) this.onCrash(err);
    else console.error(`room ${this.code} failed: ${err?.stack || err}`);
  }

  // queueMicrotask, with a throw going to crash() (not out as an uncaught exception)
  soon(fn) {
    queueMicrotask(() => { try { fn(); } catch (e) { this.crash(e); } });
  }

  // ------------------------------------------------------------ bots

  // the humans playing (watchers, who joined spectate-only, aren't: they
  // don't count toward max players, votes, ready checks or the host)
  humans() { return [...this.players.values()].filter((p) => !p.client.isBot && !p.watch); }
  watchers() { return [...this.players.values()].filter((p) => p.watch); }

  addBot() {
    const used = new Set([...this.players.values()].map((p) => p.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) || `Bot ${this.nextBotId % 100}`;
    const presets = Object.keys(PRESETS).map(cardLook);
    const id = this.nextBotId++;
    let ctrl = null;
    const client = {
      id, name, isBot: true,
      appearance: presets[(id * 7) % presets.length],
      ws: { readyState: 1, send() {} },
      send: (o) => { if (o.type === 'kick' && ctrl) ctrl.onKick(o.v, o.t); },
    };
    this.addPlayer(client);
    ctrl = new BotController(this, this.players.get(id), client, this.settings.botSkill);
    this.bots.set(id, ctrl);
    if (this.phase !== 'match') this.broadcastPhase(); // bots are always ready
  }

  // keep the number of bots at the configured count, within max players
  syncBots() {
    const want = Math.min(this.settings.bots, Math.max(0, this.settings.maxPlayers - this.humans().length));
    while (this.bots.size < want) this.addBot();
    while (this.bots.size > want) {
      const id = [...this.bots.keys()].pop();
      this.bots.delete(id);
      this.removePlayer(this.players.get(id).client);
    }
  }

  summary() {
    return {
      code: this.code, name: this.settings.name, map: this.settings.map,
      players: this.humans().length, bots: this.bots.size, maxPlayers: this.settings.maxPlayers, watchers: this.watchers().length,
      fraglimit: this.settings.fraglimit, timelimit: this.settings.timelimit,
      weapons: this.settings.weapons, loadout: this.settings.loadout, powerups: this.settings.powerups !== false,
      mode: this.settings.mode, promode: this.settings.promode,
      hitboxes: this.settings.hitboxes, headshots: this.settings.headshots,
    };
  }

  loadMap(id) {
    this.drops = new Map(); // weapons dropped by the dead: id -> drop
    this.corpses = new Map(); // id -> {id, corpse: true, owner, o, health, t}
    this.nextCorpseId = this.nextCorpseId || 1;
    this.nextDropId = this.nextDropId || 1;
    this.map = getAnyMap(id);
    this.settings.map = this.map.id;
    this.pvs = pvsOf(this.map); // v2 snapshots leave out who a client can't see (shared/interest.js)
    const base = this.map.world || new CollisionWorld(this.map.brushes);
    // doors, plats and buttons (shared/movers.js): this.world is then a view
    // of the static world that also collides with them where they are now
    this.movers = moverDefs(this.map).length ? new Movers(this.map, base) : null;
    this.world = this.movers ? this.movers.world : base;
    const enabled = new Set(this.settings.weapons);
    this.items = this.map.items.map((it, i) => ({
      index: i, type: it.type, def: ITEMS[it.type], origin: it.origin, wait: it.wait, random: it.random,
      // weapons the host turned off vanish from the map, with their ammo
      disabled: (!!ITEMS[it.type].weapon && !enabled.has(ITEMS[it.type].weapon)) ||
        (ITEMS[it.type].kind === 'powerup' && !this.settings.powerups),
      available: true, respawnAt: 0,
      min: [it.origin[0] + ITEM_MINS[0], it.origin[1] + ITEM_MINS[1], it.origin[2] + ITEM_MINS[2]],
      max: [it.origin[0] + ITEM_MAXS[0], it.origin[1] + ITEM_MAXS[1], it.origin[2] + ITEM_MAXS[2]],
    }));
    // Q3: powerups first appear 30-60 s into the match; disabled items never do
    for (const it of this.items) {
      if (it.disabled) it.available = false;
      else if (it.def.kind === 'powerup') { it.available = false; it.respawnAt = now() + 30000 + Math.random() * 30000; }
    }
    // Rocket Arena / Clan Arena: nothing to pick up, everyone starts equal
    if (Modes.isArenaMode(this)) for (const it of this.items) { it.disabled = true; it.available = false; }
    this.missiles.clear();
    this.matchStart = now();
    this.mapLoadedAt = now();
    this.intermissionUntil = 0;
    this.lastDecay = now();
    this.round = null;
    this.roundWins = { red: 0, blue: 0 };
    this.pause = null;
    Modes.setupFlags(this);
  }

  // team / queue changes go to everyone
  teamsInfo() {
    return {
      teams: [...this.players.values()].map((p) => [p.id, p.team]),
      queue: Modes.queue(this).map((p) => p.id),
      watchers: this.watchers().map((p) => p.id),
      mode: this.settings.mode,
    };
  }
  broadcastTeams() { this.broadcast({ type: 'teams', ...this.teamsInfo() }); }

  // ------------------------------------------------------------ players

  addPlayer(client) {
    const p = {
      id: client.id, client, name: client.name, appearance: client.appearance,
      o: [0, 0, 0], v: [0, 0, 0], a: [0, 0], fl: 0, w: null, lg: false, gr: 1,
      history: [],
      health: 0, armor: 0, ammo: {}, weapons: new Set(),
      dead: true, deathTime: 0, frags: 0, deaths: 0, ping: 0,
      fireBudget: {}, spawnCount: 0, joinTime: now(),
      team: 'free', carrying: null, queueAt: null,
      // spectate-only ("Watch"): never plays until it asks to ('play')
      watch: !!client.watch && !client.isBot,
      armorClass: 0, frozen: null, stats: newStats(), timeouts: 0,
      voice: false, vrTo: new Set(), rtcBucket: { v: RTC_BURST, t: now() },
      cmdBucket: { v: CMD_BURST, t: now() }, setBucket: { v: SETTINGS_BURST, t: now() },
      vBucket: { v: VOICE_BURST, t: now() }, vDown: { v: VOICE_DOWN_BURST, t: now() },
      // protocol: 2 (binary delta snapshots, shared/netcodec.js) when the client asked for it
      proto: client.proto === PROTO && !client.isBot ? PROTO : 1, enc: null, stQ: 0,
    };
    if (p.proto === PROTO) p.enc = new SnapEncoder();
    Modes.assignTeam(this, p, now());
    this.players.set(p.id, p);
    if (this.ownerId == null && !client.isBot && !p.watch) this.ownerId = p.id;

    client.send({
      type: 'joined',
      you: p.id,
      proto: p.proto,
      code: this.code,
      settings: this.settings,
      owner: this.ownerId,
      time: now(),
      matchStart: this.matchStart,
      ...this.phaseInfo(),
      items: this.itemString(),
      itemTimers: this.itemTimers(),
      mapItems: this.map.items,
      drops: [...this.drops.values()].map((d) => this.dropInfo(d)),
      ...this.teamsInfo(),
      flags: Modes.flagInfo(this),
      ts: Modes.teamScores(this),
      round: this.round ? { n: this.round.n, state: this.round.state } : null,
      players: [...this.players.values()].map((q) => this.playerInfo(q)),
      vote: this.voteInfo(),
      pause: this.pause ? { until: this.pause.until, by: this.pause.by } : null,
      movers: this.movers ? this.movers.snapshot() : [],
    });
    this.broadcast({ type: 'player_join', player: this.playerInfo(p) }, p.id);
    this.broadcastTeams();
    if (this.phase === 'countdown' && !client.isBot) this.checkReady(); // a newcomer isn't ready yet
    this.chatSystem(p.watch ? `${p.name} is watching` : `${p.name} entered the arena`);
    this.enter(p);
  }

  // into the game: spawn, unless a Clan Arena round is under way (wait for the next)
  enter(p) {
    if (Modes.waitsForRound(this) && p.team !== 'spectator') { p.dead = true; p.deathTime = now(); return; }
    this.spawn(p);
  }

  removePlayer(client) {
    const p = this.players.get(client.id);
    if (!p) return;
    Modes.dropFlag(this, p, now());
    this.players.delete(client.id);
    for (const q of this.players.values()) { q.vrTo.delete(p.id); q.netSeen?.delete(p.id); }
    for (const [id, m] of this.missiles) if (m.owner === p.id) this.missiles.delete(id);
    if (this.vote) { this.vote.yes.delete(p.id); this.vote.no.delete(p.id); this.soon(() => this.checkVote()); }
    // leaving a 1v1 in progress forfeits it (CPMA)
    if (this.settings.mode === 'tourney' && this.phase === 'match' && !this.intermissionUntil && p.team === 'free') {
      const other = [...this.players.values()].find((q) => q.team === 'free');
      if (other) { this.chatSystem(`${p.name} forfeits`); this.endMatch({ id: other.id }); }
    }
    // a duel fighter left: the next in the queue steps in (in the
    // intermission, the forfeit's included, that waits for its end)
    if (Modes.isDuelMode(this) && p.team === 'free' && !this.intermissionUntil) {
      const next = Modes.queue(this)[0];
      if (next) { next.team = 'free'; if (this.settings.mode !== 'ra') this.spawn(next); }
    }
    this.soon(() => { if (this.players.size) this.broadcastTeams(); });
    this.broadcast({ type: 'player_leave', id: p.id });
    if (this.phase === 'countdown' || (this.phase === 'warmup' && !client.isBot)) this.soon(() => this.checkReady());
    this.chatSystem(`${p.name} left the arena`);
    this.bots.delete(p.id);
    if (this.ownerId === p.id) {
      const next = this.humans()[0];
      this.ownerId = next ? next.id : null;
      if (this.ownerId != null) {
        this.broadcast({ type: 'owner', id: this.ownerId });
        this.chatSystem(`${this.players.get(this.ownerId).name} is now the host`);
      }
    }
    if (!client.isBot && this.humans().length === 0 && this.watchers().length === 0) {
      // only bots left: shut the room down (watchers keep it open)
      clearTimeout(this.timer);
      this.closed = true;
      this.bots.clear();
      this.players.clear();
      this.onEmpty();
    }
  }

  playerInfo(p) {
    return { id: p.id, name: p.name, appearance: p.appearance, frags: p.frags, deaths: p.deaths, dead: p.dead, team: p.team, vo: p.voice ? 1 : 0, ...(p.watch ? { wa: 1 } : {}) };
  }

  selectSpawn(p = null) {
    // SelectRandomFurthestSpawnPoint: pick randomly among the furthest half
    // (from enemies; CTF teams spawn at their own end)
    const alive = [...this.players.values()].filter((q) => !q.dead && !(p && Modes.sameTeam(this, p, q)));
    // SpotWouldTelefrag: skip spots someone is standing on (while any are free)
    const all = p ? Modes.spawnCandidates(this, p) : this.map.spawns;
    // a map with no spawn points at all (a pk3 dropped into ./maps can be
    // one): by an item, else the origin, rather than nowhere
    if (!all.length) {
      const it = this.map.items?.[0];
      return { origin: it ? [it.origin[0], it.origin[1], it.origin[2] + 16] : [0, 0, 0], yaw: 0 };
    }
    const taken = (sp) => [...this.players.values()].some((q) => q !== p && !q.dead &&
      Math.abs(q.o[0] - sp.origin[0]) < 32 && Math.abs(q.o[1] - sp.origin[1]) < 32 && Math.abs(q.o[2] - sp.origin[2]) < 64);
    const free = all.filter((sp) => !taken(sp));
    const scored = (free.length ? free : all).map((s) => {
      let d = Infinity;
      for (const p of alive) d = Math.min(d, Math.hypot(p.o[0] - s.origin[0], p.o[1] - s.origin[1], p.o[2] - s.origin[2]));
      return { s, d };
    }).sort((a, b) => b.d - a.d);
    const half = Math.max(1, Math.ceil(scored.length / 2));
    return scored[Math.floor(Math.random() * half)].s;
  }

  // place: {origin, yaw} to spawn somewhere specific (a thawed popsicle)
  spawn(p, place = null) {
    const rules = Modes.spawnRules(this, p);
    if (rules.spectate) {
      // queued for a duel: watch until it's your turn
      p.dead = true;
      p.carrying = null;
      return;
    }
    const s = place || this.selectSpawn(p);
    p.dead = false;
    p.frozen = null;
    p.health = rules.health ?? SPAWN_HEALTH;
    p.armor = rules.armor ?? 0;
    p.armorClass = p.armor >= 150 ? 3 : p.armor > 0 ? 2 : 0;
    // the room's loadout, warmup included (spawnLoadout gives the arena
    // modes every weapon and full ammo)
    const lo = spawnLoadout(rules.loadout ? { ...this.settings, loadout: rules.loadout } : this.settings);
    p.ammo = lo.ammo;
    p.weapons = new Set(lo.weapons);
    p.w = lo.weapon;
    p.o = [...s.origin];
    p.v = [0, 0, 0];
    // spawning onto someone telefrags them (a thawed player stands up in place: no)
    if (!place) this.killBox(p);
    p.a = [0, s.yaw];
    p.history = [];
    p.spawnCount++;
    p.powerups = {};
    p.lastSpawn = now();
    p.stT = p.lastSpawn;
    this.broadcast({ type: 'spawn', id: p.id, o: s.origin, yaw: s.yaw, n: p.spawnCount });
  }

  // ------------------------------------------------------------ messaging

  broadcast(msg, exceptId = null) {
    const s = JSON.stringify(msg);
    for (const p of this.players.values()) {
      if (p.id !== exceptId && p.client.ws.readyState === 1) p.client.ws.send(s);
    }
  }

  // ------------------------------------------------------------ voice chat

  // may p and q talk? (both humans with voice on, same side of the spectator line)
  voicePair(p, q) {
    return !!(p && q && p !== q && p.voice && q.voice && !p.client.isBot && !q.client.isBot &&
      this.players.get(p.id) === p && this.players.get(q.id) === q &&
      (p.team === 'spectator') === (q.team === 'spectator'));
  }

  onVoiceControl(p, msg) {
    if (p.client.isBot || !spend(p.rtcBucket, 1, RTC_BURST, RTC_RATE)) return;
    switch (msg.type) {
      case 'voice': { // voice chat switched on / off
        const on = !!msg.on;
        if (on === p.voice) return;
        p.voice = on;
        if (!on) { p.vrTo.clear(); for (const q of this.players.values()) q.vrTo.delete(p.id); }
        this.broadcast({ type: 'voice', id: p.id, on });
        return;
      }
      case 'rtc': { // WebRTC signalling, to one player only
        const q = this.players.get(msg.to);
        const d = msg.d;
        if (!this.voicePair(p, q) || !d || typeof d !== 'object' || Array.isArray(d)) return;
        const s = JSON.stringify(d);
        if (s.length > RTC_MAX_BYTES) return;
        if (q.client.ws.readyState === 1) q.client.ws.send(`{"type":"rtc","from":${p.id},"d":${s}}`);
        return;
      }
      case 'vrq': { // p asks for (or stops) q's voice through the server
        const q = this.players.get(msg.id);
        if (!q || q === p || q.client.isBot) return;
        const on = !!msg.on && this.voicePair(p, q);
        if (on) q.vrTo.add(p.id); else q.vrTo.delete(p.id);
        if (q.voice) q.client.send({ type: 'vrq', from: p.id, on, opus: !!msg.opus });
        return;
      }
    }
  }

  // A binary frame from a client: its state (protocol v2, TAG_STATE) or relayed voice.
  onBinary(client, data) {
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (u8[0] !== TAG_STATE) return this.onVoice(client, u8);
    const p = this.players.get(client.id);
    if (!p || p.client.isBot) return 0;
    const msg = decodeState(u8);
    if (!msg) return 0;
    p.enc?.onAck(msg.ack);
    // (over an unordered channel: an older state than one already applied is dropped)
    if (msg._q <= p.stQ) return 0;
    p.stQ = msg._q;
    this.onState(p, msg);
    return 0;
  }

  // A binary frame: a relayed voice packet [1][codec][seq u16][payload].
  // Goes out as [1][speaker id u32][codec][seq][payload] to each player who
  // asked for this speaker's relay. Returns how many got it.
  onVoice(client, data) {
    const p = this.players.get(client.id);
    if (!p || !p.voice || !p.vrTo.size || p.client.isBot) return 0;
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
    if (u8.length < 4 || u8.length > VOICE_MAX_BYTES || u8[0] !== 1) return 0;
    if (!spend(p.vBucket, u8.length, VOICE_BURST, VOICE_RATE)) return 0;
    const out = new Uint8Array(u8.length + 4);
    out[0] = 1;
    new DataView(out.buffer).setUint32(1, p.id, true);
    out.set(u8.subarray(1), 5);
    let n = 0;
    for (const id of p.vrTo) {
      const q = this.players.get(id);
      if (!this.voicePair(p, q)) { p.vrTo.delete(id); continue; }
      if (q.client.ws.readyState !== 1 || !spend(q.vDown, out.length, VOICE_DOWN_BURST, VOICE_DOWN_RATE)) continue;
      q.client.ws.send(out);
      n++;
    }
    return n;
  }

  // events are batched and flushed each tick
  event(ev) { this.events.push(ev); }

  chatSystem(text) { this.broadcast({ type: 'chat', from: null, text }); }

  onMessage(client, msg) {
    const p = this.players.get(client.id);
    if (!p) return;
    if (p.watch && WATCHER_BLOCKED.has(msg.type)) return;
    if (!p.client.isBot) {
      if (CMD_LIMITED.has(msg.type) && !spend(p.cmdBucket, 1, CMD_BURST, CMD_RATE)) return;
      if (msg.type === 'settings' && !spend(p.setBucket, 1, SETTINGS_BURST, SETTINGS_RATE)) return;
    }
    switch (msg.type) {
      case 'play': this.watcherPlays(p); break;
      case 'st': this.onState(p, msg); break;
      case 'fire': if (!this.pause) this.onFire(p, msg); break;
      case 'timeout': this.callTimeout(p); break;
      case 'timein': this.endTimeout(p); break;
      case 'forfeit': this.forfeit(p); break;
      case 'callvote': this.callVote(p, msg); break;
      case 'vote': this.castVote(p, msg.yes); break;
      case 'mblock': this.moverBlocked(p, msg.i); break;
      case 'fall':
        if (!p.dead && !this.pause && Object.hasOwn(FALL_DAMAGE, msg.kind) && (!p.lastFall || now() - p.lastFall > 200)) {
          p.lastFall = now();
          this.damage(p, null, FALL_DAMAGE[msg.kind], null, 'falling');
        }
        break;
      case 'respawn':
        if (p.dead && now() - p.deathTime >= RESPAWN_DELAY && !this.intermissionUntil && Modes.canRespawn(this, p)) this.spawn(p);
        break;
      case 'team': {
        // pick a side (team modes) or leave / join the duel queue
        const want = msg.team;
        // (Freeze Tag: a popsicle stays on its side until thawed)
        if (p.frozen && Modes.TEAMS.includes(want) && want !== p.team) { p.client.send({ type: 'chat', from: null, text: "You can't switch teams while frozen" }); break; }
        if (Modes.isTeamMode(this) && Modes.TEAMS.includes(want) && want !== p.team) {
          Modes.dropFlag(this, p, now());
          p.team = want;
          // warmup: straight over to the other side; in a match it costs a life
          if (this.phase !== 'match') this.spawn(p);
          else if (!p.dead) this.kill(p, null, 'switch');
          this.broadcastTeams();
          this.chatSystem(`${p.name} joined the ${want} team`);
        }
        break;
      }
      case 'ready':
        if (this.phase === 'match' || p.client.isBot) break;
        p.ready = msg.on == null ? !p.ready : !!msg.on;
        this.chatSystem(`${p.name} is ${p.ready ? 'ready' : 'not ready'}`);
        this.checkReady();
        break;
      case 'ping':
        p.ping = Math.max(0, Math.min(999, Number(msg.rtt) || 0));
        client.send({ type: 'pong', c: msg.c, s: now() });
        break;
      case 'chat': {
        const text = String(msg.text || '').replace(/[\u0000-\u001f]/g, '').slice(0, 160).trim();
        if (!text) break;
        // team chat: only your side hears it (spectators talk among themselves)
        if (msg.team && (Modes.isTeamMode(this) || p.team === 'spectator')) {
          const s = JSON.stringify({ type: 'chat', from: p.id, name: p.name, text, team: true });
          for (const q of this.players.values()) if (q.team === p.team && q.client.ws.readyState === 1) q.client.ws.send(s);
        } else this.broadcast({ type: 'chat', from: p.id, name: p.name, text });
        break;
      }
      case 'settings':
        if (p.id !== this.ownerId) return;
        this.applySettings(msg);
        break;
      case 'voice': case 'rtc': case 'vrq':
        this.onVoiceControl(p, msg);
        break;
    }
  }

  // a watcher asks to play: in, if there's a free slot
  watcherPlays(p) {
    if (!p.watch) return;
    if (this.humans().length >= this.settings.maxPlayers) { p.client.send({ type: 'chat', from: null, text: 'The arena is full: keep watching for now' }); return; }
    p.watch = false;
    p.team = null;
    Modes.assignTeam(this, p, now());
    if (this.ownerId == null) { this.ownerId = p.id; this.broadcast({ type: 'owner', id: p.id }); }
    this.chatSystem(`${p.name} joined the game`);
    this.broadcastTeams();
    this.syncBots(); // a bot makes room
    this.enter(p);
    if (this.phase === 'countdown') this.checkReady();
  }

  // host settings (and passed votes) -> the room
  applySettings(msg) {
    if (msg.fraglimit != null) this.settings.fraglimit = Math.max(0, Math.min(100, Number(msg.fraglimit) || 0));
    if (msg.timelimit != null) this.settings.timelimit = Math.max(0, Math.min(60, Number(msg.timelimit) || 0));
    if (msg.powerups != null) this.settings.powerups = !!msg.powerups;
    if (msg.private != null) this.settings.private = !!msg.private; // hidden from the lobby list
    if (msg.promode != null && !!msg.promode !== this.settings.promode) { this.settings.promode = !!msg.promode; msg.restart = true; }
    if (msg.capturelimit != null) this.settings.capturelimit = Math.max(0, Math.min(50, Number(msg.capturelimit) || 0));
    if (msg.hitboxes != null) this.settings.hitboxes = sanitizeHitboxes(msg.hitboxes);
    if (msg.headshots != null) this.settings.headshots = !!msg.headshots;
    // (the server may refuse a mode that moves the room into a full pool of arenas)
    const modeRefused = msg.mode != null && Modes.sanitizeMode(msg.mode) !== this.settings.mode && this.modeGuard?.(this.settings.mode, Modes.sanitizeMode(msg.mode));
    if (modeRefused) this.chatSystem(modeRefused);
    else if (msg.mode != null && Modes.sanitizeMode(msg.mode) !== this.settings.mode) {
      this.settings.mode = Modes.sanitizeMode(msg.mode);
      for (const q of this.players.values()) q.carrying = null;
      Modes.reassignAll(this, now());
      msg.restart = true;
    }
    if (msg.bots != null) this.settings.bots = Math.max(0, Math.min(15, msg.bots | 0));
    if (msg.botSkill != null) {
      this.settings.botSkill = Math.max(0, Math.min(3, msg.botSkill | 0));
      // re-create bots so they pick up the new skill
      for (const id of [...this.bots.keys()]) { this.bots.delete(id); this.removePlayer(this.players.get(id).client); }
    }
    this.syncBots();
    if (msg.weapons || msg.loadout) {
      Object.assign(this.settings, sanitizeWeaponSettings(msg.weapons || this.settings.weapons, msg.loadout || this.settings.loadout));
    }
    if (msg.map || msg.restart) this.restart(msg.map || this.settings.map);
    else this.broadcast({ type: 'settings', settings: this.settings });
  }

  onState(p, msg) {
    if (!Array.isArray(msg.o) || msg.o.length !== 3 || !msg.o.every(Number.isFinite)) return;
    if (msg.n !== p.spawnCount) return; // stale state from before a respawn
    p.o = msg.o;
    if (Array.isArray(msg.v) && msg.v.length === 3 && msg.v.every(Number.isFinite)) p.v = msg.v;
    if (Array.isArray(msg.a) && msg.a.length === 2 && msg.a.every(Number.isFinite)) p.a = msg.a;
    p.fl = msg.fl | 0;
    // a teleport (the client counts them): whoever stands at the exit is
    // telefragged - if p really is at one of the map's teleporter exits (a
    // made-up count must not gib whoever p walks into)
    const teleported = p.tp != null && (msg.tp | 0) !== p.tp;
    p.tp = msg.tp | 0;
    if (teleported && !p.dead && this.atTeleportExit(p.o)) this.killBox(p);
    p.gr = msg.gr ? 1 : 0;
    // (lg: the beam is on; with the chainsaw out, it's being revved)
    p.lg = !!msg.lg && (msg.w === 'gt' ? p.weapons.has('gt') : p.weapons.has('lg') && p.ammo.lg > 0);
    if (WEAPONS[msg.w] && p.weapons.has(msg.w)) p.w = msg.w;
    const t = now();
    // Stamp the state with when the player sampled it (their clock mapped
    // onto ours by the smallest transit time seen) instead of when it
    // happened to arrive: network jitter stays out of the motion that
    // others see and out of lag-compensation history.
    let st = t;
    const ct = Number(msg.ct);
    if (Number.isFinite(ct)) {
      const transit = t - ct;
      p.ctLag = p.ctLag == null ? transit : Math.min(transit, p.ctLag + 0.05); // tracks the minimum, slowly forgets it
      st = Math.max(t - 300, Math.min(t, ct + p.ctLag));
    }
    const last = p.history[p.history.length - 1];
    if (last && st <= last.t) st = Math.min(t, last.t + 1);
    p.stT = st;
    // everything the hit rig needs (shared/hitbox.js), so a rewound shot
    // meets the pose the shooter saw
    p.history.push({ t: st, o: [...p.o], duck: !!(p.fl & 1), top: hitTop(p.appearance, p.fl & 1), a: [p.a[0], p.a[1]], gr: !!p.gr, v: [p.v[0], p.v[1], p.v[2]] });
    while (p.history.length && p.history[0].t < t - HISTORY_MS) p.history.shift();
  }

  // near a teleporter's destination? (a state can come a few frames after
  // the teleport itself, out of it at 400 u/s)
  atTeleportExit(o) {
    for (const tp of this.map.teleports || []) {
      const d = tp.dest;
      if (Math.hypot(o[0] - d[0], o[1] - d[1], o[2] - d[2]) < TELEPORT_EXIT_REACH) return true;
    }
    return false;
  }

  // A player at a past server time (lag compensation): the same
  // interpolation the shooter's client drew them with (shared/lagcomp.js),
  // including its short extrapolation past the newest sample.
  rewound(p, t) {
    const h = p.history;
    if (!h.length) return this.livePose(p);
    const out = { o: [0, 0, 0], v: [0, 0, 0], a: [0, 0], duck: false, top: 0, gr: false };
    const b = sampleAt(h, t, out);
    out.duck = b.duck; out.top = b.top; out.gr = b.gr;
    return out;
  }

  // a player's pose right now (what the hit rig is built from)
  livePose(q) { return { o: q.o, duck: !!(q.fl & 1), top: hitTop(q.appearance, q.fl & 1), a: q.a, gr: !!q.gr, v: q.v }; }

  // the living players as movement blockers (a bot's pmove: Q3's
  // CONTENTS_BODY), Q3's box, 56 tall or 40 crouched
  moveBodies(excludeId) {
    const out = [];
    for (const q of this.players.values()) {
      if (q.dead || q.id === excludeId || q.watch || q.team === 'spectator' || !q.o) continue;
      const o = q.o, top = (q.fl & 1) ? 16 : 32;
      out.push({ id: q.id, min: [o[0] - 15, o[1] - 15, o[2] - 24], max: [o[0] + 15, o[1] + 15, o[2] + top] });
    }
    return out.length ? out : null;
  }

  bodies(excludeId, atTime = null) {
    const out = [];
    for (const q of this.players.values()) {
      if (q.dead || q.id === excludeId) continue;
      const st = atTime == null ? this.livePose(q) : this.rewound(q, atTime);
      // Q3's box, its top at the beast's height (standing or crouched)
      const box = hitBox(st.o, st.top);
      out.push({
        id: q.id,
        origin: st.o,
        min: box.min,
        max: box.max,
        // where on the body a box hit lands (blood only: shared/hitbox.js bodySpot)
        pose: st,
      });
    }
    for (const c of this.corpses.values()) {
      out.push({
        id: c.id, origin: c.o,
        min: [c.o[0] + CORPSE_MINS[0], c.o[1] + CORPSE_MINS[1], c.o[2] + CORPSE_MINS[2]],
        max: [c.o[0] + CORPSE_MAXS[0], c.o[1] + CORPSE_MAXS[1], c.o[2] + CORPSE_MAXS[2]],
      });
    }
    return out;
  }

  // a hit entity number: a player or a corpse
  target(id) { return id >= CORPSE_BASE ? this.corpses.get(id) : this.players.get(id); }

  // Leaky-bucket rate check so network jitter doesn't reject legit shots
  // while the average fire rate can't exceed the weapon's.
  // extra: time the shot took beyond the weapon's fire time (the BFG's charge)
  allowFire(p, w, t, extra = 0) {
    const SLACK = 150;
    const next = p.fireBudget[w] ?? -Infinity; // earliest time the next shot is due
    if (next > t + SLACK) return false;
    const haste = this.hasPowerup(p, 'haste', t) ? HASTE_FACTOR : 1;
    p.fireBudget[w] = Math.max(next, t - SLACK) + (WEAPONS[w].fireTime + extra) / haste;
    return true;
  }

  onFire(p, msg) {
    const t = now();
    const w = msg.w;
    if (p.dead || this.intermissionUntil || !WEAPONS[w] || !p.weapons.has(w) || (!WEAPONS[w].infinite && p.ammo[w] <= 0)) return;
    if (!Array.isArray(msg.a) || msg.a.length !== 2 || !msg.a.every(Number.isFinite)) return;
    // the BFG's charge (0..1): a longer hold, a bigger ball, a longer wait
    const charge = w === 'bfg' ? Math.max(WEAPONS.bfg.minCharge, Math.min(1, Number(msg.charge ?? 1) || 0)) : 0;
    if (!this.allowFire(p, w, t, charge * (WEAPONS[w].charge || 0))) return;
    msg.charge = charge;
    p.lastFire = t; // bots notice who is shooting (EntityIsShooting)

    const angles = [msg.a[0], msg.a[1], 0];
    // The client sends its exact origin at fire time; accept it if it is
    // close to the last reported position, else use the server's copy.
    let origin = p.o;
    if (Array.isArray(msg.o) && msg.o.length === 3 && msg.o.every(Number.isFinite) &&
        Math.hypot(msg.o[0] - p.o[0], msg.o[1] - p.o[1], msg.o[2] - p.o[2]) < 96) origin = msg.o;
    const vh = (p.fl & 1) ? 12 : 26;
    const { muzzle, forward, right, up } = muzzlePoint(origin, vh, angles);

    if (!WEAPONS[w].infinite) p.ammo[w]--;
    // FireWeapon: s_quadFactor multiplies this shot's damage (and so knockback)
    const quad = this.hasPowerup(p, 'quad', t) ? QUAD_FACTOR : 1;
    const vt = Math.max(t - MAX_REWIND, Math.min(t, Number(msg.vt) || t));
    // accuracy: hits on enemies during this shot (missiles count theirs when they explode)
    const acc = this.beginAccuracy(p, w);
    this.fireShot(p, w, msg, t, vt, muzzle, forward, right, up, quad);
    this.endAccuracy(acc);
  }

  fireShot(p, w, msg, t, vt, muzzle, forward, right, up, quad) {
    if (w === 'sg') {
      const seed = (msg.seed >>> 0) || 1;
      const bodies = this.bodies(p.id, vt);
      const ends = shotgunPattern(muzzle, forward, right, up, seed);
      // ShotgunPellet: every pellet is its own G_Damage call (armor rounds
      // per pellet, the first pellet sets the knockback timer)
      this.beginDamageBatch();
      for (const end of ends) {
        const tr = traceShot(this.world, muzzle, end, bodies, p.id);
        const q = tr.entityNum >= 0 ? this.target(tr.entityNum) : null;
        if (q) this.damage(q, p, WEAPONS.sg.pelletDamage * quad, forward, 'sg', this.hitInfo(tr, bodies, 'sg', muzzle, end));
        else this.hitMover(tr, p);
      }
      this.endDamageBatch();
      this.event({ type: 'shot', id: p.id, o: muzzle.map(r1), a: msg.a, seed });
    } else if (w === 'mg') {
      const seed = (msg.seed >>> 0) || 1;
      const end = machinegunEnd(muzzle, forward, right, up, seed);
      this.hitscan(p, 'mg', muzzle, end, forward, this.bodies(p.id, vt), quad);
      this.event({ type: 'mg', id: p.id, o: muzzle.map(r1), a: msg.a, seed });
    } else if (w === 'gt') {
      // a little extra reach for latency
      const id = gauntletTrace(this.world, muzzle, forward, this.bodies(p.id, vt), p.id, WEAPONS.gt.range + 16);
      const q = id >= 0 ? this.target(id) : null;
      if (q) this.damage(q, p, WEAPONS.gt.damage * quad, forward, 'gt');
      this.event({ type: 'gauntlet', id: p.id, hit: q && !q.corpse ? q.id : null });
    } else if (MISSILE_KIND[w]) {
      const kind = MISSILE_KIND[w];
      const tr = missileTrajectory(kind, muzzle, forward, t);
      const id = this.nextMissileId++;
      const m = { id, kind, owner: p.id, tr, pos: [...muzzle], lastT: t, cid: msg.cid | 0, born: t, quad };
      if (kind === 'bfg') { m.charge = msg.charge; m.nextZap = t + WEAPONS.bfg.zapEvery; }
      this.missiles.set(id, m);
      this.event({ type: 'missile', kind, id, owner: p.id, cid: m.cid, tr: packTr(tr), ...(kind === 'bfg' ? { ch: r1(m.charge) } : {}) });
      // run the missile immediately for the prestep, like fire_rocket does
      this.runMissile(m, t);
    } else if (w === 'lg') {
      const bodies = this.bodies(p.id, vt);
      const end = [muzzle[0] + forward[0] * WEAPONS.lg.range, muzzle[1] + forward[1] * WEAPONS.lg.range, muzzle[2] + forward[2] * WEAPONS.lg.range];
      this.hitscan(p, 'lg', muzzle, end, forward, bodies, quad);
    } else if (w === 'rg') {
      const bodies = this.bodies(p.id, vt);
      const rail = railTrace(this.world, muzzle, forward, bodies, p.id);
      const railEnd = [muzzle[0] + forward[0] * WEAPONS.rg.range, muzzle[1] + forward[1] * WEAPONS.rg.range, muzzle[2] + forward[2] * WEAPONS.rg.range];
      // the slug's last stop: a shootable door or button?
      if (rail.hitWorld && this.movers?.shootable) {
        this.hitMover(this.world.trace(muzzle, rail.end.map((v, k) => v + forward[k]), undefined, undefined, null, -1, MASK_SHOT), p);
      }
      let hits = 0;
      rail.hits.forEach((id, i) => {
        const q = this.target(id);
        if (q && !q.corpse) hits++;
        if (q) this.damage(q, p, WEAPONS.rg.damage * quad, forward, 'rg', this.hitInfo({ entityNum: id, endpos: rail.points[i] }, bodies, 'rg', muzzle, railEnd));
      });
      // weapon_railgun_fire: accurateCount += hits, an Impressive per two
      // (a slug through two players earns one), a miss starts over
      p.railRun = hits ? (p.railRun || 0) + hits : 0;
      if (p.railRun >= 2) { p.railRun -= 2; this.awardMedal(p, 'impressive'); }
      this.event({ type: 'rail', id: p.id, o: muzzle.map(r1), e: rail.end.map(r1), n: rail.normal.map(r1), hw: rail.hitWorld ? 1 : 0 });
    }
  }

  // One instant-hit trace (mg, lg): damage whoever it met, or else a shootable mover
  hitscan(p, w, muzzle, end, forward, bodies, quad) {
    const tr = traceShot(this.world, muzzle, end, bodies, p.id);
    if (tr.entityNum >= 0) {
      const q = this.target(tr.entityNum);
      // (FireWeapon: a wimpier machine gun in Team Deathmatch, GT_TEAM)
      const dmg = w === 'mg' && this.settings.mode === 'tdm' ? WEAPONS.mg.teamDamage : WEAPONS[w].damage;
      if (q) this.damage(q, p, dmg * quad, forward, w, this.hitInfo(tr, bodies, w, muzzle, end));
    } else this.hitMover(tr, p);
  }

  // Where a shot met a body, for the damage call. The hit itself is the
  // box's (traceShot); only now is the body looked at, to put the blood
  // where the shot landed on it (shared/hitbox.js bodySpot: the capsule it
  // hit, or the nearest point of the body if it went between them), relative
  // to the body's (rewound) origin so clients draw it on the body as they
  // see it. 'classic' blood stays on the box's surface. A headshot: the shot
  // entered the box's top fifth (hitscan weapons, when the room has them).
  hitInfo(tr, bodies, w, start, end) {
    const b = bodies.find((x) => x.id === tr.entityNum);
    const info = {};
    if (!b?.origin) return info;
    const pos = this.settings.hitboxes === 'classic' || !start ? tr.endpos : bodySpot(b, start, end, tr.endpos, SPOT).pos;
    info.at = [pos[0] - b.origin[0], pos[1] - b.origin[1], pos[2] - b.origin[2]];
    if (this.settings.headshots && HEADSHOT_WEAPONS.has(w) && !b.corpse && b.pose && inHeadZone(b.min, b.max, tr.endpos[2])) info.headshot = true;
    return info;
  }

  // G_KillBox: everyone whose body overlaps p's is gibbed, the frag is p's
  // (teammates too, like Q3; no armor or battle suit saves you)
  killBox(p) {
    if (this.intermissionUntil || this.pause) return;
    const amin = boxMin(p), amax = boxMax(p);
    for (const q of this.players.values()) {
      if (q === p || q.dead) continue;
      if (!boxesOverlap(amin, amax, boxMin(q), boxMax(q))) continue;
      q.health = GIB_HEALTH - 100;
      this.event({ type: 'pain', id: q.id, dmg: 999, hp: q.health, from: p.id });
      this.kill(q, p, 'telefrag');
    }
  }

  // ------------------------------------------------------------ combat

  canDamage(origin, body) {
    // CanDamage: trace to the centre and four corners of the target
    const c = [(body.min[0] + body.max[0]) / 2, (body.min[1] + body.max[1]) / 2, (body.min[2] + body.max[2]) / 2];
    const pts = [c, [c[0] + 15, c[1] + 15, c[2]], [c[0] + 15, c[1] - 15, c[2]], [c[0] - 15, c[1] + 15, c[2]], [c[0] - 15, c[1] - 15, c[2]]];
    for (const pt of pts) if (this.world.trace(origin, pt, undefined, undefined, null, -1, MASK_SHOT).fraction === 1) return true;
    return false;
  }

  hasPowerup(p, k, t = now()) {
    return !!(p.powerups && p.powerups[k] > t);
  }

  // ---- accuracy stats (per weapon: shots, hits on enemies)
  beginAccuracy(p, w) {
    const prev = this.acc;
    this.acc = { p, w, hits: 0 };
    return prev;
  }
  // shots are counted when fired; a missile's hit when it explodes
  endAccuracy(prev, { shot = true, hit = !MISSILE_KIND[this.acc.w] } = {}) {
    const { p, w, hits } = this.acc;
    this.acc = prev;
    const st = p.stats;
    // shotgun pellets count one by one; everything else per shot
    if (shot) st.sh[w] = (st.sh[w] || 0) + (w === 'sg' ? WEAPONS.sg.pellets : 1);
    if (hit && hits) st.hi[w] = (st.hi[w] || 0) + (w === 'sg' ? hits : 1);
  }

  damage(targ, attacker, damage, dir, mod, { selfKick = false, radius = false, noArmor = false, at = null, headshot = false } = {}) {
    if (targ.corpse) { this.damageCorpse(targ, damage); return; }
    if (headshot) damage *= HEADSHOT_FACTOR; // (the room's optional headshot bonus)
    if (targ.dead || this.intermissionUntil || this.pause) return;
    if (Modes.damageBlocked(this, targ, attacker)) return; // round countdown: only your own shots hurt you
    const t = now();
    damage = Math.floor(damage);
    const kb = dir ? knockbackVelocity(dir, damage, knockbackScale(mod, this.settings.mode)) : null;
    if (kb && (targ !== attacker || selfKick)) {
      this.queueKick(targ, kb);
      // remembered for the corpse: the kill event carries the fatal push
      // (summed over one shotgun blast)
      targ.kv = this.batch && targ.kvBatch === this.batch ? targ.kv.map((c, i) => c + kb.kvel[i]) : [...kb.kvel];
      targ.kvBatch = this.batch;
      targ.kvT = t;
    }
    // teammates (friendly fire off) and RA's self / falling damage: the
    // push above still happens, the damage doesn't
    if (!Modes.damageAllowed(this, targ, attacker, mod)) return;
    // battle suit: immune to splash and falling, half damage from the rest
    // (knockback still applies)
    if (this.hasPowerup(targ, 'battlesuit', t)) {
      this.event({ type: 'suitblock', id: targ.id });
      if (radius || mod === 'falling') return;
      damage = Math.floor(damage * 0.5);
    }
    // always give half damage if hurting self, calculated after knockback
    if (targ === attacker) damage = Math.floor(damage * 0.5);
    if (damage < 1) damage = 1;
    // spawn protection is not a Q3 thing; skip it
    // ProMode: the armor's class sets how much it soaks up
    const protection = this.settings.promode ? (CPM_ARMOR[targ.armorClass]?.protection ?? 0) : ARMOR_PROTECTION;
    let save = noArmor ? 0 : Math.ceil(damage * protection);
    if (save >= targ.armor) save = targ.armor;
    targ.armor -= save;
    if (targ.armor <= 0) targ.armorClass = 0;
    const take = damage - save;
    targ.health -= take;
    // stats: damage dealt to enemies (and taken), hits for accuracy
    if (attacker && attacker !== targ && !Modes.sameTeam(this, attacker, targ)) {
      attacker.stats.dg += damage;
      if (this.acc && this.acc.p === attacker) this.acc.hits++;
    }
    targ.stats.dt += damage;

    if (this.batch) {
      // shotgun: report the whole blast once per target
      const k = targ.id;
      const b = this.batch.hits.get(k) || { targ, attacker, dmg: 0, at, hs: false };
      b.dmg += damage;
      b.hs ||= headshot;
      this.batch.hits.set(k, b);
    } else {
      if (attacker && attacker !== targ) attacker.client.send({ type: 'hitconfirm', dmg: damage, target: targ.id, ...(headshot ? { hs: 1 } : {}) });
      this.event({ type: 'pain', id: targ.id, dmg: damage, hp: targ.health, from: attacker ? attacker.id : null, ...painExtra(at, headshot) });
    }

    if (targ.health <= 0 && !targ.dead) this.kill(targ, attacker, mod);
  }

  // Knockback is added to the victim's velocity; the timer is only set if
  // none is running (G_Damage). Within one shotgun blast we sum the kicks
  // and keep the first pellet's timer.
  queueKick(targ, kb) {
    if (this.batch) {
      const k = this.batch.kicks.get(targ.id);
      if (k) { for (let i = 0; i < 3; i++) k.v[i] += kb.kvel[i]; return; }
      this.batch.kicks.set(targ.id, { targ, v: [...kb.kvel], t: kb.time });
      return;
    }
    targ.client.send({ type: 'kick', v: kb.kvel.map(r1), t: kb.time });
  }

  beginDamageBatch() { this.batch = { hits: new Map(), kicks: new Map() }; }

  endDamageBatch() {
    const b = this.batch;
    this.batch = null;
    for (const k of b.kicks.values()) k.targ.client.send({ type: 'kick', v: k.v.map(r1), t: k.t });
    for (const h of b.hits.values()) {
      if (h.attacker && h.attacker !== h.targ) h.attacker.client.send({ type: 'hitconfirm', dmg: h.dmg, target: h.targ.id, ...(h.hs ? { hs: 1 } : {}) });
      this.event({ type: 'pain', id: h.targ.id, dmg: h.dmg, hp: h.targ.health, from: h.attacker ? h.attacker.id : null, ...painExtra(h.at, h.hs) });
    }
  }

  // a medal: counted, worth style points (not frags), and announced
  awardMedal(p, medal) {
    if (!p || !MEDALS[medal]) return;
    p.medals = p.medals || {};
    p.medals[medal] = (p.medals[medal] || 0) + 1;
    p.style = (p.style || 0) + MEDALS[medal].points;
    this.event({ type: 'medal', id: p.id, medal });
  }

  // kill medals: first blood, multikill / megakill streaks, humiliation
  killMedals(attacker, mod) {
    const t = now();
    if (!this.firstBlood) { this.firstBlood = true; this.awardMedal(attacker, 'firstblood'); }
    attacker.killTimes = (attacker.killTimes || []).filter((k) => t - k < 4000);
    attacker.killTimes.push(t);
    const recent = attacker.killTimes.filter((k) => t - k < 3000).length;
    if (attacker.killTimes.length >= 3) this.awardMedal(attacker, 'megakill');
    else if (recent >= 2) this.awardMedal(attacker, 'multikill');
    if (mod === 'gt') this.awardMedal(attacker, 'humiliation');
  }

  kill(targ, attacker, mod) {
    targ.dead = true;
    const held = targ.powerups || {};
    targ.powerups = {};
    targ.lg = false;
    targ.deathTime = now();
    targ.deaths++;
    Modes.onKill(this, targ, attacker); // frags (team kills, carrier bonus; RA scores rounds)
    if (attacker && attacker !== targ && !targ.corpse && !Modes.sameTeam(this, attacker, targ)) this.killMedals(attacker, mod);
    Modes.dropFlag(this, targ, now());
    this.tossWeapon(targ);
    this.tossPowerups(targ, held);
    // Freeze Tag: no body, a popsicle standing on the floor below them
    if (Modes.freezes(this, mod)) {
      const down = this.world.trace(targ.o, [targ.o[0], targ.o[1], targ.o[2] - 1024], PLAYER_MINS, STAND_MAXS);
      const o = down.startsolid ? [...targ.o] : [...down.endpos];
      targ.frozen = { o, yaw: targ.a?.[1] ?? 0, since: now(), thaw: 0 };
      targ.o = [...o];
    }
    const gib = !targ.frozen && targ.health <= GIB_HEALTH;
    const corpse = gib || targ.frozen ? null : this.makeCorpse(targ);
    this.event({
      type: 'kill', victim: targ.id, killer: attacker ? attacker.id : null, mod, ...(targ.frozen ? { fz: 1 } : {}),
      gib, o: targ.o.map(r1), ...(corpse ? { c: corpse.id, co: corpse.o.map(r1) } : {}),
      ...(targ.kv && now() - targ.kvT < 100 ? { kv: targ.kv.map(r1) } : {}),
    });
    this.checkLimits();
  }

  // the body left behind, lying on the floor below where they died
  makeCorpse(p) {
    const down = this.world.trace(p.o, [p.o[0], p.o[1], p.o[2] - 512], CORPSE_MINS, CORPSE_MAXS);
    const o = down.startsolid ? [...p.o] : [down.endpos[0], down.endpos[1], down.endpos[2]];
    const c = { id: CORPSE_BASE + this.nextCorpseId++, corpse: true, owner: p.id, o, health: p.health, t: now() };
    this.corpses.set(c.id, c);
    return c;
  }

  // body_die: damage to a corpse (no armor, no knockback); gibbed at GIB_HEALTH
  damageCorpse(c, damage) {
    if (this.intermissionUntil || !this.corpses.has(c.id)) return;
    c.health -= Math.floor(damage);
    if (c.health > GIB_HEALTH) return;
    this.corpses.delete(c.id);
    this.event({ type: 'gib', c: c.id, o: c.o.map(r1) });
  }

  // P_WorldEffects (g_active.c): drowning, and burning in lava / slime
  worldEffects(t) {
    for (const p of this.players.values()) {
      if (p.dead) continue;
      const { level, type } = waterLevelAt(this.world, p.o, p.fl & 1 ? 12 : 26);
      const suit = this.hasPowerup(p, 'battlesuit', t);
      if (level === 3) {
        if (suit) p.airOut = t + 10000; // the battle suit gives air
        if (!p.airOut) p.airOut = t + 12000;
        if (p.airOut < t) {
          // drown: more damage the longer underwater
          p.airOut += 1000;
          p.drown = Math.min(15, (p.drown || 2) + 2);
          p.painNext = t + 200;
          this.damage(p, null, p.drown, null, 'water', { noArmor: true });
        }
      } else {
        p.airOut = t + 12000;
        p.drown = 0;
      }
      if (level && (type & (CONTENTS_LAVA | CONTENTS_SLIME)) && !(p.painNext > t)) {
        p.painNext = t + 700; // pain_debounce_time
        if (suit) continue;
        if (type & CONTENTS_LAVA) this.damage(p, null, 30 * level, null, 'lava');
        else if (type & CONTENTS_SLIME) this.damage(p, null, 10 * level, null, 'slime');
      }
    }
  }

  // TossClientItems: the dead drop the weapon in their hands with whatever
  // ammo it had (only weapons past the machine gun, and not an empty one)
  tossWeapon(p) {
    const w = p.w;
    if (!w || w === 'gt' || w === 'mg' || !WEAPONS[w] || WEAPONS[w].infinite || !(p.ammo[w] > 0)) return;
    if (!this.settings.weapons.includes(w)) return;
    const t = now();
    const d = {
      id: this.nextDropId++, w, ammo: p.ammo[w], t0: t,
      keys: simulateDrop(this.world, p.o, p.a?.[1] ?? 0).map((k) => [k[0], r1(k[1]), r1(k[2]), r1(k[3])]),
    };
    this.drops.set(d.id, d);
    this.event({ type: 'drop', ...this.dropInfo(d) });
  }

  // TossClientItems: the dead drop their powerups too, each with the time
  // it had left; whoever takes it gets that time (a dropped quad is the
  // rest of that quad, not a fresh one)
  tossPowerups(p, held) {
    // ("drop all the powerups if not in teamplay": none in Team Deathmatch)
    if (this.settings.mode === 'tdm') return;
    const t = now();
    let k = 0;
    for (const [pw, end] of Object.entries(held)) {
      if (!POWERUPS[pw] || !(end > t)) continue;
      // whole seconds left, at least one (drop->count)
      const left = Math.max(1, Math.floor((end - t) / 1000)) * 1000;
      const d = {
        id: this.nextDropId++, pw, left, t0: t,
        // (fanned out a little when there are several)
        keys: simulateDrop(this.world, p.o, (p.a?.[1] ?? 0) + 60 * ++k).map((q) => [q[0], r1(q[1]), r1(q[2]), r1(q[3])]),
      };
      this.drops.set(d.id, d);
      this.event({ type: 'drop', ...this.dropInfo(d) });
    }
  }

  dropInfo(d) { return d.pw ? { d: d.id, pw: d.pw, left: d.left, k: d.keys, t0: d.t0 } : { d: d.id, w: d.w, k: d.keys, t0: d.t0 }; }

  // touching a dropped weapon: Pickup_Weapon with FL_DROPPED_ITEM, which
  // gives exactly the ammo it was dropped with
  checkDrops(t) {
    for (const d of this.drops.values()) {
      if (t - d.t0 > DROP_TIME) { this.drops.delete(d.id); this.event({ type: 'undrop', d: d.id }); continue; }
      const o = dropPosition(d.keys, t - d.t0);
      const imin = [o[0] + ITEM_MINS[0], o[1] + ITEM_MINS[1], o[2] + ITEM_MINS[2]];
      const imax = [o[0] + ITEM_MAXS[0], o[1] + ITEM_MAXS[1], o[2] + ITEM_MAXS[2]];
      for (const p of this.players.values()) {
        if (p.dead || !boxesOverlap(boxMin(p), boxMax(p), imin, imax)) continue;
        if (d.pw) {
          // a dropped powerup: the time it had left, on top of any of the same
          p.powerups = p.powerups || {};
          p.powerups[d.pw] = Math.max(t, p.powerups[d.pw] || 0) + d.left;
          this.drops.delete(d.id);
          const item = Object.keys(ITEMS).find((k) => ITEMS[k].powerup === d.pw);
          this.event({ type: 'pickup', i: -1, d: d.id, id: p.id, item });
          this.event({ type: 'powerup', id: p.id, pw: d.pw, name: p.name, left: d.left });
          break;
        }
        p.weapons.add(d.w);
        p.ammo[d.w] = Math.min(MAX_AMMO, (p.ammo[d.w] || 0) + d.ammo);
        this.drops.delete(d.id);
        this.event({ type: 'pickup', i: -1, d: d.id, id: p.id, item: `weapon_${d.w}` });
        break;
      }
    }
  }

  explode(m, pos, directHit) {
    const owner = this.players.get(m.owner);
    const mod = { rocket: 'rl', grenade: 'gl', plasma: 'pg', bfg: 'bfg' }[m.kind];
    if (!owner) { this.explodeMissile(m, pos, directHit, null, mod); return; }
    // accuracy: the missile hit if its impact or splash hurt an enemy
    const acc = this.beginAccuracy(owner, mod);
    this.explodeMissile(m, pos, directHit, owner, mod);
    this.endAccuracy(acc, { shot: false, hit: true });
  }

  explodeMissile(m, pos, directHit, owner, mod) {
    this.missiles.delete(m.id);
    const w = missileWeapon(m.kind);
    const quad = (m.quad || 1) * (m.kind === 'bfg' ? bfgScale(m.charge) : 1);
    if (directHit && owner) {
      // G_MissileImpact: push along the missile's velocity at impact
      // (a grenade's has fallen since its launch: its trajectory's delta)
      let vel = evalTrajectoryDelta(m.tr, now());
      if (!vel[0] && !vel[1] && !vel[2]) vel = [0, 0, 1]; // stepped on a grenade
      const airborne = !directHit.corpse && directHit !== owner && !directHit.dead && !directHit.gr;
      const at = directHit.o ? [pos[0] - directHit.o[0], pos[1] - directHit.o[1], pos[2] - directHit.o[2]] : null;
      this.damage(directHit, owner, w.damage * quad, vel, mod, { at });
      if (airborne && (m.kind === 'rocket' || m.kind === 'grenade')) this.awardMedal(owner, m.kind === 'rocket' ? 'airrocket' : 'airgrenade');
    }
    this.event({ type: 'explode', kind: m.kind, id: m.id, owner: m.owner, cid: m.cid, o: pos.map(r1), direct: directHit && !directHit.corpse ? directHit.id : null });
    if (!owner) return;
    // G_RadiusDamage reaches shootable doors and buttons too
    const radius = splashRadiusFor(w, this.settings.mode);
    if (this.movers?.shootable) this.movers.splash(pos, radius, owner, now());
    // splash on corpses: enough of it gibs them
    for (const c of [...this.corpses.values()]) {
      if (c === directHit) continue;
      const rd = radiusDamage(pos, c.o, CORPSE_MINS, CORPSE_MAXS, w.splashDamage * quad, radius);
      if (rd) this.damage(c, owner, rd.points, rd.dir, mod, { radius: true });
    }
    for (const q of this.players.values()) {
      if (q.dead || q === directHit) continue;
      // G_RadiusDamage: the distance to the nearest point of the hitbox
      const top = hitTop(q.appearance, q.fl & 1);
      const rd = radiusDamage(pos, q.o, HIT_MINS, [HIT_HALF, HIT_HALF, top], w.splashDamage * quad, radius);
      if (!rd) continue;
      const body = hitBox(q.o, top);
      if (!this.canDamage(pos, body)) continue;
      // the owner predicts its own splash knockback locally
      this.damage(q, owner, rd.points, rd.dir, mod, { radius: true });
    }
  }

  // The BFG ball zaps enemies in sight around it as it flies (Q2 style):
  // up to zapTargets of the nearest, every zapEvery ms, scaled by its charge
  bfgZaps(m, t) {
    const W = WEAPONS.bfg;
    if (t < m.nextZap) return;
    m.nextZap = t + W.zapEvery;
    const owner = this.players.get(m.owner);
    if (!owner) return;
    const pos = evalTrajectory(m.tr, t);
    const near = [];
    for (const q of this.players.values()) {
      if (q === owner || q.dead || Modes.sameTeam(this, owner, q)) continue;
      const c = [q.o[0], q.o[1], q.o[2] + 8];
      const d = Math.hypot(c[0] - pos[0], c[1] - pos[1], c[2] - pos[2]);
      if (d > W.zapRange) continue;
      if (this.world.trace(pos, c, undefined, undefined, null, -1, MASK_SHOT).fraction < 1) continue;
      near.push([d, q]);
    }
    if (!near.length) return;
    near.sort((a, b) => a[0] - b[0]);
    const hit = near.slice(0, W.zapTargets).map(([, q]) => q);
    const dmg = W.zapDamage * (m.quad || 1) * bfgScale(m.charge);
    for (const q of hit) this.damage(q, owner, dmg, null, 'bfg');
    this.event({ type: 'bfgzap', id: m.id, owner: m.owner, cid: m.cid, to: hit.map((q) => q.id) });
  }

  runMissile(m, t) {
    const res = stepMissile(m, t, this.world, this.bodies(m.owner), m.owner);
    if (!res) return;
    if (res.explode) this.explode(m, res.pos, res.hit != null ? this.target(res.hit) : null);
    else if (res.bounce) this.event({ type: 'bounce', id: m.id, owner: m.owner, cid: m.cid, tr: packTr(m.tr) });
  }

  // ------------------------------------------------------------ movers

  // doors, plats and buttons: what players touch, arrivals and returns;
  // every state change goes out as a {type: 'mover'} event
  tickMovers(t) {
    const touching = [];
    for (const p of this.players.values()) {
      if (p.dead || p.team === 'spectator') continue;
      touching.push({ id: p.id, team: p.team, dead: false, o: p.o, mins: PLAYER_MINS, maxs: (p.fl & 1) ? DUCK_MAXS : STAND_MAXS });
    }
    this.movers.tick(t, touching);
    for (const ev of this.movers.takeEvents()) this.event(ev);
  }

  // a hitscan trace that stopped on a mover: shootable ones open
  hitMover(tr, p) {
    const i = tr.brush?.mover;
    if (i != null && this.movers && tr.entityNum < 0 && tr.fraction < 1) this.movers.damage(i, p, now());
  }

  // A mover can't push this player out of its way (their client says so,
  // or a bot's pmove found it): Blocked_Door hurts them and reverses it
  moverBlocked(p, i) {
    if (!this.movers || p.dead || !Number.isInteger(i)) return;
    const d = this.movers.byIndex.get(i), off = this.movers.offset(i);
    if (!d || !off) return;
    // only if they are really up against it (reported positions lag a little)
    const near = 64;
    if (p.o[0] < d.min[0] + off[0] - near || p.o[0] > d.max[0] + off[0] + near || p.o[1] < d.min[1] + off[1] - near ||
        p.o[1] > d.max[1] + off[1] + near || p.o[2] < d.min[2] + off[2] - near || p.o[2] > d.max[2] + off[2] + near) return;
    const dmg = this.movers.blocked(i, now());
    if (dmg > 0) this.damage(p, null, dmg, null, 'crush');
    for (const ev of this.movers.takeEvents()) this.event(ev);
  }

  // ------------------------------------------------------------ items

  canGrab(p, def) {
    switch (def.kind) {
      case 'weapon': return true;
      case 'powerup': return true;
      case 'ammo': return p.ammo[def.weapon] < MAX_AMMO;
      // armor, like weapons, can always be taken off the floor (to keep it
      // from the others); armorGain says if it gives anything
      case 'armor': return true;
      case 'health':
        if (def.max === 200) return p.health < MAX_HEALTH * 2; // small health & mega
        return p.health < MAX_HEALTH;
    }
    return false;
  }

  // does this armor give the wearer anything?
  armorGain(p, def) {
    if (this.settings.promode) {
      if (!def.tier) return p.armor < CPM_ARMOR_CAP; // shard
      // the class you wear tops up to its cap; a better class is always
      // an upgrade; a lesser one only if it gives more armor
      const c = CPM_ARMOR[def.tier];
      if (p.armorClass === def.tier) return p.armor < c.max;
      return def.tier > p.armorClass ? p.armor < c.max : p.armor < c.give;
    }
    return p.armor < MAX_HEALTH * 2;
  }

  grab(p, def) {
    switch (def.kind) {
      case 'weapon': {
        const w = WEAPONS[def.weapon];
        const had = p.weapons.has(def.weapon);
        p.weapons.add(def.weapon);
        let q = w.pickupAmmo;
        if (this.settings.promode) {
          // CPMA: the first pickup always gives the full load (rockets then
          // the launcher = launcher then rockets); later ones refill to it
          q = !had ? q : Math.max(0, q - p.ammo[def.weapon]);
        } else {
          // Pickup_Weapon: top up to the pickup count, else give one
          q = p.ammo[def.weapon] < q ? q - p.ammo[def.weapon] : 1;
        }
        p.ammo[def.weapon] = Math.min(MAX_AMMO, p.ammo[def.weapon] + q);
        break;
      }
      case 'ammo':
        p.ammo[def.weapon] = Math.min(MAX_AMMO, p.ammo[def.weapon] + WEAPONS[def.weapon].boxAmmo);
        break;
      case 'powerup': {
        // picking up a powerup you already have adds more time
        const t = now();
        p.powerups = p.powerups || {};
        p.powerups[def.powerup] = Math.max(t, p.powerups[def.powerup] || 0) + (POWERUPS[def.powerup].duration || POWERUP_DURATION);
        this.event({ type: 'powerup', id: p.id, pw: def.powerup, name: p.name });
        break;
      }
      case 'armor':
        // taken when full: gone from the floor, nothing changes (a lesser
        // ProMode class must not replace the one worn)
        if (!this.armorGain(p, def)) break;
        if (this.settings.promode) {
          if (!def.tier) { p.armor = Math.min(CPM_ARMOR_CAP, p.armor + def.amount); p.armorClass ||= 1; break; }
          const c = CPM_ARMOR[def.tier];
          p.armor = p.armorClass === def.tier ? Math.min(c.max, p.armor + CPM_ARMOR_TOPUP) : Math.max(p.armor, c.give);
          p.armorClass = def.tier;
          break;
        }
        p.armor = Math.min(MAX_HEALTH * 2, p.armor + def.amount);
        p.armorClass = def.tier ? Math.max(p.armorClass, def.tier) : p.armorClass || 1;
        break;
      case 'health': {
        const max = def.max === 200 ? MAX_HEALTH * 2 : MAX_HEALTH;
        p.health = Math.min(max, p.health + def.amount);
        break;
      }
    }
  }

  // per item: 0 = available, -1 = disabled, -2 = waiting on its holder
  // (ProMode mega), else [the server time it respawns, how long it takes]
  itemTimers() {
    return this.items.map((i) => (i.disabled ? -1 : i.available ? 0 : i.respawnAt === Infinity ? -2 : [i.respawnAt, i.respawnDur || i.def.respawn]));
  }

  itemString() {
    return this.items.map((i) => (i.available ? '1' : '0')).join('');
  }

  // ------------------------------------------------------------ match

  // ------------------------------------------------------------ warmup
  phaseInfo() {
    return {
      phase: this.phase,
      end: this.phase === 'countdown' ? this.countdownEnd : 0,
      ready: [...this.players.values()].filter((p) => p.ready || p.client.isBot).map((p) => p.id),
    };
  }

  broadcastPhase() { this.broadcast({ type: 'phase', ...this.phaseInfo() }); }

  // everyone (human) ready: count down; someone un-readies or leaves: stop
  checkReady() {
    if (this.phase === 'match') return;
    const humans = this.humans();
    const all = humans.length > 0 && humans.every((p) => p.ready);
    if (all && this.phase === 'warmup') {
      this.phase = 'countdown';
      this.countdownEnd = now() + COUNTDOWN_MS;
    } else if (!all && this.phase === 'countdown') {
      this.phase = 'warmup';
      this.countdownEnd = 0;
      this.chatSystem('Countdown cancelled');
    }
    this.broadcastPhase();
  }

  startMatch() {
    this.phase = 'match';
    this.countdownEnd = 0;
    for (const p of this.players.values()) p.ready = false;
    if (Modes.isDuelMode(this)) Modes.reassignAll(this, now()); // two fight, the rest queue
    this.restart(this.settings.map); // fresh items, zero scores, everyone respawned
    this.broadcastPhase();
  }

  checkLimits() {
    if (this.intermissionUntil || this.phase !== 'match') return;
    const reached = Modes.limitReached(this);
    const timeUp = this.settings.timelimit > 0 && now() - this.matchStart >= this.settings.timelimit * 60000;
    if (reached) { this.endMatch(reached); return; }
    if (!timeUp || !this.players.size) return;
    // CheckExitRules: a tie at the time limit always waits for sudden death
    if (Modes.scoreTied(this)) {
      if (!this.suddenDeath) { this.suddenDeath = true; this.event({ type: 'suddendeath' }); this.chatSystem('Sudden death!'); }
      return;
    }
    this.endMatch(Modes.leaderInfo(this));
  }

  // win: {id} or {team}
  endMatch(win) {
    if (this.intermissionUntil) return;
    if (this.pause) this.endTimeout(null);
    this.intermissionUntil = now() + INTERMISSION_MS;
    for (const p of this.players.values()) p.lg = false;
    this.missiles.clear();
    this.event({ type: 'intermission', winner: win.id ?? null, winnerTeam: win.team ?? null, ts: Modes.teamScores(this), until: this.intermissionUntil, scores: this.scores() });
  }

  restart(mapId) {
    // (a map id nobody has, e.g. from the host's settings message: stay on this map)
    this.loadMap(getAnyMap(mapId) ? mapId : this.settings.map);
    for (const p of this.players.values()) {
      p.frags = 0; p.deaths = 0; p.fireBudget = {}; p.carrying = null; p.medals = {}; p.style = 0; p.killTimes = []; p.railRun = 0;
      p.stats = newStats(); p.timeouts = 0; p.frozen = null; p.thawMs = 0;
    }
    this.firstBlood = false; this.suddenDeath = false;
    this.broadcast({
      type: 'restart', settings: this.settings, matchStart: this.matchStart, items: this.itemString(), itemTimers: this.itemTimers(),
      mapItems: this.map.items, time: now(), ...this.teamsInfo(), flags: Modes.flagInfo(this), ts: Modes.teamScores(this),
      movers: this.movers ? this.movers.snapshot() : [],
    });
    if (Modes.isRoundMode(this) && this.phase === 'match') Modes.startRound(this, now());
    else for (const p of this.players.values()) this.spawn(p);
  }

  // ------------------------------------------------------------ forfeit, timeouts (CPMA)

  // a duel fighter gives up: the other one wins
  forfeit(p) {
    if (!Modes.isDuelMode(this) || this.phase !== 'match' || this.intermissionUntil || p.team !== 'free') return;
    const other = [...this.players.values()].find((q) => q !== p && q.team === 'free');
    if (!other) return;
    this.chatSystem(`${p.name} forfeits`);
    this.endMatch({ id: other.id });
  }

  // A timeout freezes the match: nobody moves or shoots, and every clock
  // (match time, item respawns, powerups, rounds) stops until it ends.
  callTimeout(p) {
    if (this.phase !== 'match' || this.intermissionUntil || this.pause || p.team === 'spectator' || p.client.isBot) return;
    if (p.timeouts >= TIMEOUTS_PER_MATCH) { p.client.send({ type: 'chat', from: null, text: `You've used your ${TIMEOUTS_PER_MATCH} timeouts` }); return; }
    p.timeouts++;
    const t = now();
    this.pause = { started: t, until: t + TIMEOUT_MS, by: p.id };
    for (const q of this.players.values()) q.lg = false;
    this.chatSystem(`${p.name} called a timeout (${TIMEOUTS_PER_MATCH - p.timeouts} left)`);
    this.broadcast({ type: 'pause', on: true, until: this.pause.until, by: p.id });
  }

  // back to the fight: shift every running clock by the time spent paused
  endTimeout(p) {
    if (!this.pause || (p && p.team === 'spectator')) return;
    const t = now();
    const d = t - this.pause.started;
    this.pause = null;
    this.matchStart += d;
    this.lastDecay = t;
    this.countdownEnd && (this.countdownEnd += d);
    for (const it of this.items) if (!it.available && Number.isFinite(it.respawnAt) && it.respawnAt > 0) it.respawnAt += d;
    for (const q of this.players.values()) {
      for (const k of Object.keys(q.powerups || {})) q.powerups[k] += d;
      q.deathTime += d;
      if (q.airOut) q.airOut += d; // (else the air ran out during the timeout: a drowning hit every tick)
      if (q.frozen) q.frozen.since += d;
    }
    if (this.round) this.round.at += d;
    for (const f of Object.values(this.flags || {})) if (f.droppedAt) f.droppedAt += d;
    for (const c of this.corpses.values()) c.t += d;
    // missiles and dropped weapons in flight: simply gone
    this.missiles.clear();
    for (const dr of this.drops.values()) this.event({ type: 'undrop', d: dr.id });
    this.drops.clear();
    if (p) this.chatSystem(`${p.name} ended the timeout`);
    this.broadcast({ type: 'pause', on: false, matchStart: this.matchStart, itemTimers: this.itemTimers(), time: t });
  }

  // ------------------------------------------------------------ votes (CPMA callvote)

  voteInfo() {
    const v = this.vote;
    return v ? { text: v.text, yes: v.yes.size, no: v.no.size, until: v.until, by: v.by, voters: this.humans().length } : null;
  }

  // what: map | mode | fraglimit | timelimit | capturelimit | promode | restart | bots
  callVote(p, msg) {
    const t = now();
    const reply = (text) => p.client.send({ type: 'chat', from: null, text });
    if (p.client.isBot) return;
    if (this.vote) return reply('A vote is already running');
    if (p.voteAt && t - p.voteAt < VOTE_COOLDOWN) return reply(`Wait ${Math.ceil((VOTE_COOLDOWN - (t - p.voteAt)) / 1000)} s before calling another vote`);
    const what = String(msg.what || '').toLowerCase();
    const raw = msg.value;
    const num = (lo, hi) => { const n = Math.round(Number(raw)); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
    let change = null, text = '';
    switch (what) {
      case 'map': {
        const q = String(raw || '').toLowerCase();
        const m = MAP_LIST.find((x) => x.id.toLowerCase() === q) || MAP_LIST.find((x) => x.name?.toLowerCase() === q) ||
          MAP_LIST.find((x) => x.id.toLowerCase().includes(q) || x.name?.toLowerCase().includes(q));
        if (!q || !m) return reply(`No map matches "${raw ?? ''}"`);
        if (t - this.mapLoadedAt < MAP_VOTE_DELAY) return reply(`Map votes open ${Math.ceil((MAP_VOTE_DELAY - (t - this.mapLoadedAt)) / 1000)} s after a map loads`);
        if (m.id === this.settings.map) return reply('That map is already playing');
        change = { map: m.id }; text = `Change map to ${m.name || m.id}`;
        break;
      }
      case 'mode': {
        const id = Modes.MODE_IDS.find((k) => k === String(raw).toLowerCase() || Modes.MODES[k].short.toLowerCase() === String(raw).toLowerCase());
        if (!id) return reply(`Modes: ${Modes.MODE_IDS.map((k) => Modes.MODES[k].short.toLowerCase()).join(', ')}`);
        if (id === this.settings.mode) return reply('That mode is already on');
        const refused = this.modeGuard?.(this.settings.mode, id);
        if (refused) return reply(refused);
        change = { mode: id }; text = `Switch to ${Modes.MODES[id].name}`;
        break;
      }
      case 'fraglimit': case 'timelimit': case 'capturelimit': {
        const n = num(0, what === 'timelimit' ? 60 : what === 'fraglimit' ? 100 : 50);
        if (n == null) return reply(`${what} must be a number`);
        if (n === this.settings[what]) return reply(`${what} is already ${n}`);
        change = { [what]: n }; text = `Set ${what} to ${n}`;
        break;
      }
      case 'promode': {
        const on = raw == null || raw === '' ? !this.settings.promode : /^(1|on|yes|true)$/i.test(String(raw));
        if (on === this.settings.promode) return reply(`ProMode is already ${on ? 'on' : 'off'}`);
        change = { promode: on }; text = `Turn ProMode ${on ? 'on' : 'off'}`;
        break;
      }
      case 'bots': {
        const n = num(0, 15);
        if (n == null) return reply('bots must be 0-15');
        if (n === this.settings.bots) return reply(`Already ${n} bots`);
        change = { bots: n }; text = `Set bots to ${n}`;
        break;
      }
      case 'restart':
        change = { restart: true }; text = 'Restart the match';
        break;
      default:
        return reply('Vote on: map, mode, fraglimit, timelimit, capturelimit, promode, bots, restart');
    }
    p.voteAt = t;
    // the host decides on their own (CPMA's referee)
    if (p.id === this.ownerId) { this.chatSystem(`${p.name}: ${text}`); this.applySettings(change); return; }
    this.vote = { change, text, by: p.id, yes: new Set([p.id]), no: new Set(), until: t + VOTE_MS };
    this.chatSystem(`${p.name} called a vote: ${text}`);
    this.broadcastVote();
    this.checkVote();
  }

  castVote(p, yes) {
    const v = this.vote;
    if (!v || p.client.isBot) return;
    // the host's vote settles it at once
    if (p.id === this.ownerId) { (yes ? v.yes : v.no).add(p.id); this.finishVote(!!yes); return; }
    v.yes.delete(p.id); v.no.delete(p.id);
    (yes ? v.yes : v.no).add(p.id);
    this.broadcastVote();
    this.checkVote();
  }

  // a majority of the humans in the room decides; at the deadline the votes cast do
  checkVote() {
    const v = this.vote;
    if (!v) return;
    const n = this.humans().length;
    if (v.yes.size * 2 > n) this.finishVote(true);
    else if (v.no.size * 2 >= n) this.finishVote(false);
    else if (now() >= v.until) this.finishVote(v.yes.size > v.no.size);
  }

  finishVote(pass) {
    const v = this.vote;
    this.vote = null;
    this.chatSystem(`Vote ${pass ? 'passed' : 'failed'}: ${v.text}`);
    this.broadcast({ type: 'vote', vote: null, result: pass ? 'passed' : 'failed' });
    if (pass) this.applySettings({ ...v.change });
  }

  broadcastVote() { this.broadcast({ type: 'vote', vote: this.voteInfo() }); }

  scores() {
    return [...this.players.values()].map((p) => [p.id, p.frags, p.deaths, p.ping, p.style || 0, p.medals || {}, p.stats]);
  }

  // stats: armor, mega and powerup pickups
  countPickup(p, type) {
    const k = PICKUP_STAT[type];
    if (k) p.stats.it[k] = (p.stats.it[k] || 0) + 1;
  }

  // ------------------------------------------------------------ tick

  tick() {
    const t = now();
    this.tickCount++;
    // movers run on the server clock in every phase (players just can't
    // move during a timeout or the intermission): where they are now,
    // before bots move and missiles fly against them
    if (this.movers) this.movers.advance(t);

    if (this.intermissionUntil) {
      if (t >= this.intermissionUntil) this.endIntermission(t);
    } else if (this.phase === 'countdown' && t >= this.countdownEnd) {
      this.startMatch();
    } else if (this.pause) {
      // timeout: the world stands still
      if (t >= this.pause.until) this.endTimeout(null);
    } else {
      this.tickPlay(t);
    }

    if (this.movers) this.tickMovers(t);
    if (this.tickCount % SNAP_EVERY === 0) this.sendSnapshots(t);
    else this.flushEvents();
  }

  // back to warmup: ready up again for the next match
  endIntermission(t) {
    // tourney / RA: the loser goes to the back of the queue
    if (Modes.isDuelMode(this)) {
      const fighters = [...this.players.values()].filter((p) => p.team === 'free').sort((a, b) => a.frags - b.frags);
      if (fighters.length >= 2) Modes.rotateDuel(this, fighters[0], t);
      // a fighter left: the next in the queue steps in against whoever stayed
      for (let n = fighters.length; n < 2; n++) {
        const next = Modes.queue(this)[0];
        if (!next) break;
        next.team = 'free';
      }
    }
    if (this.settings.warmup) {
      this.phase = 'warmup';
      for (const p of this.players.values()) { p.ready = false; if (Modes.isDuelMode(this) && !p.watch) p.team = 'free'; }
    }
    this.restart(this.settings.map);
    this.broadcastPhase();
  }

  // a tick of play (warmup or match, not paused)
  tickPlay(t) {
    if (this.vote && t >= this.vote.until) this.checkVote();
    for (const b of this.bots.values()) b.tick(t, TICK_MS);
    for (const m of [...this.missiles.values()]) { if (m.kind === 'bfg') this.bfgZaps(m, t); this.runMissile(m, t); }

    const itemsChanged = this.tickItems(t);
    this.tickMegaHolders(t);
    if (itemsChanged) this.itemsDirty = true;
    if (this.drops.size) this.checkDrops(t);
    Modes.tickFlags(this, t);   // CTF
    Modes.tickRounds(this, t);  // RA, CA, Freeze Tag
    for (const c of this.corpses.values()) if (t - c.t > CORPSE_TIME) this.corpses.delete(c.id);

    // health / armor count down towards 100 once a second
    if (t - this.lastDecay >= 1000) {
      this.lastDecay += 1000;
      for (const p of this.players.values()) if (!p.dead) this.decay(p, t);
    }

    this.worldEffects(t);
    if (this.map.hurts && this.map.hurts.length) this.tickHurts(t);

    this.forceRespawns(t);

    if (this.tickCount % 62 === 0) this.checkLimits();
  }

  // forced respawn
  forceRespawns(t) {
    for (const p of this.players.values()) {
      if (p.dead && t - p.deathTime > FORCE_RESPAWN && Modes.canRespawn(this, p)) this.spawn(p);
    }
  }

  // items: respawns, and pickups by whoever touches one (true when any changed)
  tickItems(t) {
    let changed = false;
    for (const it of this.items) {
      if (!it.available) {
        if (!it.disabled && t >= it.respawnAt) { it.available = true; changed = true; this.event({ type: 'item_respawn', i: it.index }); }
        continue;
      }
      for (const p of this.players.values()) {
        if (p.dead || !boxesOverlap(boxMin(p), boxMax(p), it.min, it.max)) continue;
        if (!this.canGrab(p, it.def)) continue;
        this.pickUp(p, it, t);
        changed = true;
        break;
      }
    }
    return changed;
  }

  pickUp(p, it, t) {
    this.grab(p, it.def);
    this.countPickup(p, it.type);
    it.available = false;
    it.respawnDur = Modes.itemRespawn(this, it);
    // wait -1: never comes back
    it.respawnAt = it.wait === -1 ? Infinity : t + it.respawnDur;
    // ProMode mega: comes back CPM_MEGA_RESPAWN after its bonus runs out
    if (this.settings.promode && it.type === 'health_mega') { it.respawnAt = Infinity; it.megaHolder = p.id; }
    this.event({ type: 'pickup', i: it.index, id: p.id, item: it.type, rt: Number.isFinite(it.respawnAt) ? it.respawnAt : -2, dur: it.respawnDur });
  }

  // ProMode megas whose holder lost the bonus (or died): their timers start
  tickMegaHolders(t) {
    for (const it of this.items) {
      if (it.megaHolder == null) continue;
      const h = this.players.get(it.megaHolder);
      if (h && !h.dead && h.health > MAX_HEALTH) continue;
      it.megaHolder = null;
      it.respawnDur = CPM_MEGA_RESPAWN;
      it.respawnAt = t + CPM_MEGA_RESPAWN;
      this.event({ type: 'item_timer', i: it.index, rt: it.respawnAt, dur: it.respawnDur });
    }
  }

  // once a second: regeneration, health / armor over 100 counting down,
  // powerups running out
  decay(p, t) {
    if (this.hasPowerup(p, 'regen', t)) {
      // +15 up to max health, then +5 up to twice that
      if (p.health < MAX_HEALTH) { p.health = Math.min(Math.floor(MAX_HEALTH * 1.1), p.health + 15); this.event({ type: 'regen', id: p.id }); }
      else if (p.health < MAX_HEALTH * 2) { p.health = Math.min(MAX_HEALTH * 2, p.health + 5); this.event({ type: 'regen', id: p.id }); }
    } else if (p.health > MAX_HEALTH) p.health--;
    if (p.armor > MAX_HEALTH && !this.settings.promode) p.armor--; // (CPM armor doesn't decay)
    for (const [k, end] of Object.entries(p.powerups || {})) {
      if (end <= t) { delete p.powerups[k]; this.event({ type: 'powerup_end', id: p.id, pw: k }); }
    }
  }

  // trigger_hurt volumes (e.g. bottomless pits): dmg every 100 ms
  tickHurts(t) {
    for (const p of this.players.values()) {
      if (p.dead || (p.hurtNext && t < p.hurtNext)) continue;
      const pmin = boxMin(p), pmax = boxMax(p);
      const h = this.map.hurts.find((v) => boxesOverlap(pmin, pmax, v.min, v.max));
      if (h) { p.hurtNext = t + 100; this.damage(p, null, h.dmg, null, 'hurt'); }
    }
  }

  flushEvents() {
    if (!this.events.length) return;
    this.broadcast({ type: 'ev', t: now(), ev: this.events });
    this.events = [];
  }

  sendSnapshots(t) {
    const events = this.events;
    this.events = [];
    const fl = this.flags ? Modes.flagInfo(this) : null;
    const ts = Modes.teamScores(this);
    const it = this.itemsDirty || this.tickCount % 62 === 0 ? this.itemString() : null;
    const sc = this.tickCount % 62 === 0 ? this.scores() : null;
    this.itemsDirty = false;
    let base = null, v2 = false;
    for (const p of this.players.values()) {
      // (bots read the room directly)
      if (p.client.isBot || p.client.ws.readyState !== 1) continue;
      if (p.proto === PROTO) { v2 = true; continue; }
      // protocol 1: every player and the events, as JSON, the same for everyone but 'me'
      if (!base) base = this.snapV1(t, events, fl, ts, it, sc);
      const me = { hp: p.health, ar: p.armor, ac: p.armorClass, am: p.ammo, ws: [...p.weapons], d: p.dead ? 1 : 0, pu: this.powerupsLeft(p, t) };
      p.client.ws.send(JSON.stringify({ ...base, me }));
    }
    if (v2) this.sendSnapshotsV2(t, events, fl, ts, it, sc);
  }

  // a player's powerups and the ms each has left (the clocks stop during a timeout)
  powerupsLeft(p, t) {
    const pu = {};
    const pt = this.pause ? this.pause.started : t;
    for (const [k, end] of Object.entries(p.powerups || {})) if (end > pt) pu[k] = end - pt;
    return pu;
  }

  // a player as others see it (protocol 1 JSON)
  netEntity(p, t) {
    return {
      i: p.id, o: p.o.map(r1), v: p.v.map(Math.round), a: [r1(p.a[0]), r1(p.a[1])],
      fl: p.fl, gr: p.gr, w: p.w, lg: p.lg ? 1 : 0, d: p.dead ? 1 : 0, n: p.spawnCount, tp: p.tp | 0,
      ag: p.stT ? Math.max(0, Math.round(t - p.stT)) : 0, // age of this state
      pw: powerupBits(Object.keys(p.powerups || {}).filter((k) => p.powerups[k] > t)),
      // Freeze Tag: frozen, with the thaw progress (1..101)
      ...(p.frozen ? { fz: 1 + Math.round(p.frozen.thaw * 100) } : {}),
      // boosted: bit 1 health over 100, bit 2 armor over 100 (only sent when set)
      ...((p.health > MAX_HEALTH || p.armor > MAX_HEALTH) && !p.dead ? { bo: (p.health > MAX_HEALTH ? 1 : 0) | (p.armor > MAX_HEALTH ? 2 : 0) } : {}),
    };
  }

  snapV1(t, events, fl, ts, it, sc) {
    const base = { type: 'snap', t, p: [...this.players.values()].map((p) => this.netEntity(p, t)), ev: events };
    if (fl) base.fl = fl;
    if (ts) base.ts = ts;
    if (it != null) base.it = it;
    if (sc) base.sc = sc;
    return base;
  }

  // Protocol 2 (shared/netcodec.js). What must arrive (events, items,
  // scores, flags, team scores) goes as one JSON 'snap' with no players,
  // only when there's something in it: the same string for every v2
  // client. The players and the client's own block go as a binary delta
  // against what the client last acknowledged, culled to who it may see
  // (shared/interest.js) and trimmed to one datagram.
  sendSnapshotsV2(t, events, fl, ts, it, sc) {
    const rel = { type: 'snap', t, p: [] };
    let any = false;
    if (events.length) { rel.ev = events; any = true; }
    if (it != null) { rel.it = it; any = true; }
    if (sc) { rel.sc = sc; any = true; }
    // flags and team scores when they change (a carried flag's position isn't drawn from here)
    const flKey = fl ? JSON.stringify(fl.map((f) => (f.s === 'taken' ? [f.t, f.s, f.c] : f))) : '';
    if (fl && flKey !== this.netFlKey) { rel.fl = fl; any = true; }
    this.netFlKey = flKey;
    const tsKey = ts ? JSON.stringify(ts) : '';
    if (ts && tsKey !== this.netTsKey) { rel.ts = ts; any = true; }
    this.netTsKey = tsKey;
    const relStr = any ? JSON.stringify(rel) : null;

    // every player's state, quantized once for all clients
    const sorted = [...this.players.values()].sort((a, b) => a.id - b.id);
    const qs = new Map();
    for (const p of sorted) {
      qs.set(p.id, quantizeEntity({
        o: p.o, v: p.v, a: p.a, st: Math.min(t, p.stT || t), fl: p.fl, gr: p.gr, lg: p.lg, d: p.dead, w: p.w, n: p.spawnCount, tp: p.tp | 0,
        pw: powerupBits(Object.keys(p.powerups || {}).filter((k) => p.powerups[k] > t)),
        fz: p.frozen ? 1 + Math.round(p.frozen.thaw * 100) : 0,
        bo: (p.health > MAX_HEALTH || p.armor > MAX_HEALTH) && !p.dead ? (p.health > MAX_HEALTH ? 1 : 0) | (p.armor > MAX_HEALTH ? 2 : 0) : 0,
      }));
    }
    const ctx = { pvs: this.pvs, all: !!this.intermissionUntil, teams: Modes.isTeamMode(this), t };
    const odd = Math.floor(this.tickCount / SNAP_EVERY) % 2 === 1;
    const ents = this.netEnts || (this.netEnts = []);
    for (const p of sorted) {
      if (p.proto !== PROTO || p.client.isBot || p.client.ws.readyState !== 1) continue;
      if (relStr) p.client.ws.send(relStr);
      // adaptive rate: backed up or acking late, every other snapshot for a while
      if (this.netSlow(p, t) && odd) { this.netStats.halved++; continue; }
      interestFor(p, sorted, qs, ctx, ents);
      const me = quantizeMe({
        hp: p.health, ar: p.armor, ac: p.armorClass, am: p.ammo, ws: p.weapons, d: p.dead, pu: this.powerupsLeft(p, t),
        fz: p.frozen ? 1 + Math.round(p.frozen.thaw * 100) : 0,
      }, t);
      const frame = p.enc.encode(t, ents, me);
      this.netStats.sent++; this.netStats.bytes += frame.length; this.netStats.ents += ents.length;
      if (frame[2] === 0) this.netStats.full++;
      p.client.ws.send(frame);
    }
  }

  // is this v2 client's link struggling? (its socket backed up, or its
  // acks lagging well behind its ping) -> half rate for SLOW_MS
  netSlow(p, t) {
    const e = p.enc;
    const oldest = e.ack < e.seq ? e.sentAt(e.ack + 1) : -1;
    const waiting = oldest >= 0 ? t - oldest : 0;
    if ((p.client.ws.bufferedAmount || 0) > SLOW_BUFFERED || waiting > Math.max(400, 2 * (p.ping || 0) + 200)) p.netSlowUntil = t + SLOW_MS;
    return t < (p.netSlowUntil || 0);
  }
}

// Per-player match stats (CPMA-style): shots / hits per weapon, damage
// given / taken, and the big pickups
function newStats() { return { sh: {}, hi: {}, dg: 0, dt: 0, it: {} }; }
const PICKUP_STAT = {
  armor_red: 'ra', armor_yellow: 'ya', armor_green: 'ga', health_mega: 'mh',
  powerup_quad: 'quad', powerup_battlesuit: 'bs', powerup_haste: 'haste', powerup_invis: 'invis', powerup_regen: 'regen', powerup_flight: 'flight',
};

// a pain event's extras: where on the body it hit, and a headshot bonus
function painExtra(at, hs) {
  const x = {};
  if (at) x.at = [r1(at[0]), r1(at[1]), r1(at[2])];
  if (hs) x.hs = 1;
  return x;
}

function packTr(tr) {
  return { y: tr.type, b: tr.base.map(r1), d: tr.delta.map(Math.round), t: tr.time };
}
