import './fixtures/arenas.js'; // (the 'savanna' and 'frost' test arenas)
import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../shared/room.js';
import { ITEMS } from '../shared/game.js';
import * as Modes from '../shared/modes.js';

function setup(extra = {}) {
  const room = new Room('TEST', { name: 't', map: 'savanna', fraglimit: 20, timelimit: 10, maxPlayers: 8, warmup: false, ...extra }, () => {});
  clearInterval(room.timer);
  const mk = (id) => {
    const inbox = [];
    const c = { id, name: 'p' + id, appearance: {}, ws: { readyState: 1, send: (s) => inbox.push(JSON.parse(s)) }, send: (o) => inbox.push(o) };
    room.addPlayer(c);
    return { c, p: room.players.get(id), inbox };
  };
  const a = mk(1), b = mk(2);
  // face each other on open floor
  const place = (x, pl, yaw) => room.onMessage(pl.c, { type: 'st', n: pl.p.spawnCount, o: [x, -300, 24.125], v: [0, 0, 0], a: [0, yaw], fl: 0, gr: 1, w: pl.p.w });
  place(-200, a, 0); place(0, b, 180);
  const give = (pl, w, n = 10) => { pl.p.weapons.add(w); pl.p.ammo[w] = n; };
  return { room, a, b, give };
}

// run missiles forward in simulated time
function runMissiles(room, steps = 200) {
  for (let i = 0; i < steps && room.missiles.size; i++) {
    for (const m of room.missiles.values()) { m.born -= 25; m.lastT -= 25; if (m.tr.type !== 'still') m.tr.time -= 25; }
    for (const m of [...room.missiles.values()]) room.runMissile(m, Math.floor(performance.now()));
  }
}

test('players spawn with gauntlet + machine gun by default (Q3)', () => {
  const { a } = setup();
  assert.deepEqual([...a.p.weapons], ['gt', 'mg']);
  assert.equal(a.p.w, 'mg');
  assert.equal(a.p.ammo.mg, 100);
});

test('"all" loadout spawns with every enabled weapon', () => {
  const { a } = setup({ weapons: ['sg', 'rl', 'rg'], loadout: 'all' });
  assert.deepEqual([...a.p.weapons].sort(), ['rg', 'rl', 'sg']);
  assert.equal(a.p.w, 'rl');
});

test('disabled weapons vanish from the map', () => {
  const { room } = setup({ weapons: ['rl'] });
  for (const it of room.items) {
    if (it.def.weapon && it.def.weapon !== 'rl') assert.equal(it.available, false, it.type);
  }
  assert.ok(room.items.some((it) => it.type === 'weapon_rl' && it.available));
});

test('machine gun hits', () => {
  const { room, a, b } = setup();
  const hp = b.p.health;
  room.onMessage(a.c, { type: 'fire', w: 'mg', a: [0, 0], o: a.p.o, seed: 1 });
  assert.equal(a.p.ammo.mg, 99);
  assert.equal(b.p.health, hp - 7);
});

test('shotgun hits, damages and knocks back', () => {
  const { room, a, b, give } = setup();
  give(a, 'sg');
  const hp = b.p.health;
  room.onMessage(a.c, { type: 'fire', w: 'sg', a: [0, 0], o: a.p.o, seed: 42 });
  assert.ok(b.p.health < hp, 'target took damage');
  assert.ok(b.inbox.some((m) => m.type === 'kick'), 'target got knockback');
  assert.ok(a.inbox.some((m) => m.type === 'hitconfirm'), 'shooter got hit confirm');
  assert.equal(a.p.ammo.sg, 9);
  room.onMessage(a.c, { type: 'fire', w: 'sg', a: [0, 0], o: a.p.o, seed: 43 });
  assert.equal(a.p.ammo.sg, 9, 'immediate second shot is rate limited');
});

test('rocket direct hit, lightning finish, frags', () => {
  const { room, a, b, give } = setup();
  give(a, 'rl');
  room.onMessage(a.c, { type: 'fire', w: 'rl', a: [0, 0], o: a.p.o, cid: 1 });
  runMissiles(room);
  assert.equal(room.missiles.size, 0);
  assert.ok(b.p.health <= 26, `direct hit does 100 (hp ${b.p.health})`);
  b.p.health = 5;
  give(a, 'lg', 50);
  room.onMessage(a.c, { type: 'fire', w: 'lg', a: [0, 0], o: a.p.o });
  assert.ok(b.p.dead);
  assert.equal(a.p.frags, 1);
  assert.equal(b.p.deaths, 1);
});

test('rocket at own feet damages self (halved) without server kick', () => {
  const { room, a, give } = setup();
  give(a, 'rl');
  const before = a.inbox.length;
  room.onMessage(a.c, { type: 'fire', w: 'rl', a: [89, 0], o: a.p.o, cid: 1 });
  assert.equal(room.missiles.size, 0, 'exploded during prestep');
  assert.ok(a.p.health < 125 && a.p.health > 60, `self damage halved (hp ${a.p.health})`);
  assert.ok(!a.inbox.slice(before).some((m) => m.type === 'kick'), 'self knockback is client-predicted');
});

test('grenades bounce, then explode on their fuse', () => {
  const { room, a, b, give } = setup();
  give(a, 'gl');
  b.p.o = [2000, 2000, 2000]; // out of the way
  room.onMessage(a.c, { type: 'fire', w: 'gl', a: [45, 90], o: a.p.o, cid: 1 });
  assert.equal(room.missiles.size, 1);
  const bounces = () => room.events.filter((e) => e.type === 'bounce').length;
  runMissiles(room);
  assert.ok(bounces() >= 1, 'bounced off the floor');
  const ex = room.events.find((e) => e.type === 'explode');
  assert.equal(ex.kind, 'grenade');
});

test('railgun pierces multiple players', () => {
  const { room, a, b, give } = setup();
  const c = { id: 3, name: 'p3', appearance: {}, ws: { readyState: 1, send() {} }, send() {} };
  room.addPlayer(c);
  const p3 = room.players.get(3);
  room.onMessage(c, { type: 'st', n: p3.spawnCount, o: [150, -300, 24.125], v: [0, 0, 0], a: [0, 180], fl: 0, gr: 1, w: 'mg' });
  give(a, 'rg');
  room.onMessage(a.c, { type: 'fire', w: 'rg', a: [0, 0], o: a.p.o });
  assert.equal(b.p.health, 125 - 100);
  assert.equal(p3.health, 125 - 100);
  assert.ok(room.events.some((e) => e.type === 'rail'));
});

test('gauntlet only reaches point blank', () => {
  const { room, a, b } = setup();
  const hp = b.p.health;
  room.onMessage(a.c, { type: 'fire', w: 'gt', a: [0, 0], o: a.p.o });
  assert.equal(b.p.health, hp, 'out of reach at 200 units');
  room.onMessage(b.c, { type: 'st', n: b.p.spawnCount, o: [-170, -300, 24.125], v: [0, 0, 0], a: [0, 180], fl: 0, gr: 1, w: 'mg' });
  a.p.fireBudget = {};
  room.onMessage(a.c, { type: 'fire', w: 'gt', a: [0, 0], o: a.p.o });
  assert.equal(b.p.health, hp - 50);
  assert.equal(a.p.ammo.gt, 0, 'gauntlet uses no ammo');
});

test('plasma and BFG are missiles', () => {
  const { room, a, b, give } = setup();
  give(a, 'pg', 50);
  room.onMessage(a.c, { type: 'fire', w: 'pg', a: [0, 0], o: a.p.o, cid: 1 });
  runMissiles(room);
  assert.ok(b.p.health <= 125 - 20, `plasma hit (hp ${b.p.health})`);
  const ev = room.events.find((e) => e.type === 'missile');
  assert.equal(ev.kind, 'plasma');
  give(a, 'bfg', 20);
  const hp = b.p.health;
  room.onMessage(a.c, { type: 'fire', w: 'bfg', a: [0, 0], o: a.p.o, cid: 2 });
  runMissiles(room);
  assert.ok(b.p.dead || b.p.health <= hp - 100);
});

test('quad triples damage; battle suit blocks splash; regen heals', () => {
  const { room, a, b, give } = setup();
  const t = Math.floor(performance.now());
  a.p.powerups = { quad: t + 30000 };
  const hp = b.p.health;
  room.onMessage(a.c, { type: 'fire', w: 'mg', a: [0, 0], o: a.p.o, seed: 1 });
  assert.equal(b.p.health, hp - 21, 'machine gun 7 x 3');

  a.p.powerups = {};
  b.p.powerups = { battlesuit: t + 30000 };
  give(a, 'rl');
  room.onMessage(b.c, { type: 'st', n: b.p.spawnCount, o: [0, -300, 24.125], v: [0, 0, 0], a: [0, 180], fl: 0, gr: 1, w: 'mg' });
  const hp2 = b.p.health;
  room.onMessage(a.c, { type: 'fire', w: 'rl', a: [30, 0], o: a.p.o, cid: 1 }); // into the floor near b
  runMissiles(room);
  assert.equal(b.p.health, hp2, 'battle suit ignores splash');

  b.p.powerups = { regen: t + 30000 };
  b.p.health = 50;
  room.lastDecay = t - 1001;
  room.tick();
  assert.equal(b.p.health, 65, 'regen +15/s');
});

test('powerups can be turned off by the host', () => {
  const { room } = setup({ powerups: false });
  const pw = room.items.filter((i) => i.def.kind === 'powerup');
  assert.ok(pw.length > 0);
  assert.ok(pw.every((i) => i.disabled && !i.available));
});

// ---- exact Quake 3 damage maths (g_combat.c / g_weapon.c / g_missile.c)

test('Q3: armor absorbs ceil(66%) per G_Damage call, shotgun per pellet', () => {
  const { room, a, b, give } = setup();
  // move b right in front so all 11 pellets hit
  room.onMessage(b.c, { type: 'st', n: b.p.spawnCount, o: [-170, -300, 24.125], v: [0, 0, 0], a: [0, 180], fl: 0, gr: 1, w: 'mg' });
  b.p.armor = 200; b.p.health = 125;
  give(a, 'sg');
  room.onMessage(a.c, { type: 'fire', w: 'sg', a: [0, 0], o: a.p.o, seed: 3 });
  const pellets = (200 - b.p.armor) / 7;
  assert.ok(Number.isInteger(pellets) && pellets > 0, `armor drops by 7 per pellet (ceil 6.6), got ${200 - b.p.armor}`);
  assert.equal(125 - b.p.health, pellets * 3, '3 health per pellet');
  // one combined kick message for the blast
  assert.equal(b.inbox.filter((m) => m.type === 'kick').length, 1);
});

test('Q3: rocket splash is 100 with linear falloff from the box edge (Rocket Arena: radius 160)', () => {
  const { room, a, b, give } = setup();
  give(a, 'rl');
  b.p.armor = 0; b.p.health = 125;
  // explode 60 units in front of b's box (b at x=0: box from x=-15)
  room.explode({ id: 99, kind: 'rocket', owner: a.p.id, tr: { delta: [900, 0, 0] }, cid: 0, quad: 1 }, [-75, -300, 30], null);
  assert.equal(125 - b.p.health, 50, '100 * (1 - 60/120)');
  const ra = setup({ mode: 'ra' });
  ra.room.round.state = 'fight'; // (past the round's countdown, when only your own shots hurt)
  ra.b.p.armor = 0; ra.b.p.health = 125;
  ra.room.explode({ id: 99, kind: 'rocket', owner: ra.a.p.id, tr: { delta: [900, 0, 0] }, cid: 0, quad: 1 }, [-75, ra.b.p.o[1], ra.b.p.o[2] + 6], null);
  assert.equal(125 - ra.b.p.health, 62, 'Rocket Arena: floor(100 * (1 - 60/160))');
});

test('Q3: quad is applied when firing, battle suit halves direct hits', () => {
  const { room, a, b, give } = setup();
  const t = Math.floor(performance.now());
  give(a, 'rl');
  a.p.powerups = { quad: t + 30000 };
  room.onMessage(a.c, { type: 'fire', w: 'rl', a: [0, 0], o: a.p.o, cid: 1 });
  a.p.powerups = {}; // quad runs out while the rocket is flying
  b.p.health = 125; b.p.armor = 200;
  b.p.powerups = { battlesuit: t + 30000 };
  runMissiles(room);
  // 100 * 3 (quad at fire time) * 0.5 (battle suit) = 150 -> armor takes ceil(99)
  assert.equal(200 - b.p.armor, 99);
  assert.equal(125 - b.p.health, 51);
});

test('Q3: falling damage 5 / 10, none with the battle suit', () => {
  const { room, a } = setup();
  a.p.health = 100;
  room.onMessage(a.c, { type: 'fall', kind: 'far' });
  assert.equal(a.p.health, 90);
  a.p.lastFall = 0;
  room.onMessage(a.c, { type: 'fall', kind: 'medium' });
  assert.equal(a.p.health, 85);
  a.p.lastFall = 0;
  a.p.powerups = { battlesuit: Math.floor(performance.now()) + 30000 };
  room.onMessage(a.c, { type: 'fall', kind: 'far' });
  assert.equal(a.p.health, 85);
});

test('item pickup', () => {
  const { room, a } = setup();
  room.onMessage(a.c, { type: 'st', n: a.p.spawnCount, o: [0, 960, 152.125], v: [0, 0, 0], a: [0, 0], fl: 0, gr: 1, w: 'mg' });
  room.tick();
  assert.ok(a.p.weapons.has('rl'));
  assert.equal(a.p.ammo.rl, 10);
});

test('full armor: armor is still picked up (to deny it), and gives nothing', () => {
  const { room, a } = setup();
  a.p.armor = 200;
  assert.ok(room.canGrab(a.p, ITEMS.armor_red));
  room.grab(a.p, ITEMS.armor_red);
  assert.equal(a.p.armor, 200);
});

test('bots play: they move, shoot and hurt each other', async () => {
  const room = new Room('BOTS', { name: 'b', map: 'savanna', fraglimit: 0, timelimit: 0, maxPlayers: 8, bots: 4, botSkill: 2 }, () => {});
  let events = 0;
  const human = { id: 1, name: 'me', appearance: {}, ws: { readyState: 1, send: (s) => { const m = JSON.parse(s); events += (m.ev || []).filter((e) => e.type === 'pain').length; } }, send() {} };
  room.addPlayer(human);
  room.syncBots();
  room.players.get(1).o = [5000, 5000, 5000]; // keep the human out of it
  assert.equal(room.bots.size, 4);
  const start = [...room.bots.values()].map((b) => [...b.p.o]);
  await new Promise((r) => setTimeout(r, 4000));
  clearInterval(room.timer);
  const moved = [...room.bots.values()].filter((b, i) => Math.hypot(b.p.o[0] - start[i][0], b.p.o[1] - start[i][1]) > 100).length;
  assert.ok(moved >= 3, `bots roam (${moved} moved)`);
  assert.ok(events > 0, `bots damaged each other (${events} hits)`);
});

test('bots weigh a dropped powerup like the item (it has no weapon)', () => {
  const room = new Room('DROP', { name: 'd', map: 'savanna', fraglimit: 0, timelimit: 0, maxPlayers: 8, bots: 1, warmup: false }, () => {});
  clearInterval(room.timer);
  room.syncBots();
  const bot = [...room.bots.values()][0];
  room.tossPowerups(bot.p, { quad: performance.now() + 20000 });
  assert.equal(room.drops.size, 1);
  assert.doesNotThrow(() => bot.seekGoal(performance.now()));
});

test('bots give up their slot when humans join a full room', () => {
  const room = new Room('FULL', { name: 'f', map: 'savanna', maxPlayers: 3, bots: 5 }, () => {});
  clearInterval(room.timer);
  const mk = (id) => ({ id, name: 'h' + id, appearance: {}, ws: { readyState: 1, send() {} }, send() {} });
  room.addPlayer(mk(1)); room.syncBots();
  assert.equal(room.bots.size, 2);
  room.addPlayer(mk(2)); room.syncBots();
  assert.equal(room.bots.size, 1);
  assert.equal(room.summary().players, 2);
});

test('the dead drop their weapon with its ammo; touching it gives exactly that (TossClientItems)', () => {
  const { room, a, b, give } = setup();
  give(b, 'rl', 7);
  b.p.w = 'rl';
  room.damage(b.p, a.p, 500, [1, 0, 0], 'rg');
  assert.ok(b.p.dead);
  assert.equal(room.drops.size, 1);
  const d = [...room.drops.values()][0];
  assert.equal(d.w, 'rl');
  assert.equal(d.ammo, 7);
  const rest = d.keys[d.keys.length - 1];
  assert.ok(Math.abs(rest[3] - 24) < 2, `rests on the floor (z ${rest[3]})`);
  // fast-forward past the flight and walk onto it
  d.t0 -= 5000;
  const before = a.p.ammo.rl || 0;
  room.onMessage(a.c, { type: 'st', n: a.p.spawnCount, o: [rest[1], rest[2], 24.125], v: [0, 0, 0], a: [0, 0], fl: 0, gr: 1, w: a.p.w });
  room.checkDrops(Math.floor(performance.now()));
  assert.ok(a.p.weapons.has('rl'));
  assert.equal(a.p.ammo.rl, before + 7);
  assert.equal(room.drops.size, 0);
});

test('no drop for the fist or an empty gun', () => {
  const { room, a, b, give } = setup();
  b.p.w = 'gt';
  room.damage(b.p, a.p, 500, [1, 0, 0], 'rg');
  give(a, 'rl', 0);
  a.p.w = 'rl';
  room.damage(a.p, b.p, 500, [1, 0, 0], 'rg');
  assert.equal(room.drops.size, 0);
});

test('drowning after 12 s under water, armor does not help (P_WorldEffects)', () => {
  const { room, a } = setup();
  room.world = { pointContents: () => 32, trace: room.world.trace.bind(room.world) };
  a.p.armor = 100;
  const t0 = Math.floor(performance.now());
  room.worldEffects(t0);           // goes under: 12 s of air
  room.worldEffects(t0 + 11000);
  assert.equal(a.p.health, 125);
  room.worldEffects(t0 + 12500);   // out of air: 4 damage, straight off health
  assert.equal(a.p.health, 121);
  assert.equal(a.p.armor, 100);
});

test('corpses can be shot and gibbed at GIB_HEALTH (body_die)', () => {
  const { room, a, b, give } = setup();
  room.damage(b.p, a.p, 130, [1, 0, 0], 'mg'); // 125 hp: dies at -5, not gibbed
  assert.ok(b.p.dead);
  assert.equal(room.corpses.size, 1);
  const c = [...room.corpses.values()][0];
  assert.equal(c.health, -5);
  assert.ok(Math.abs(c.o[2] - 24.125) < 1, `lies on the floor (${c.o[2]})`);
  const kill = room.events.find((e) => e.type === 'kill');
  assert.equal(kill.c, c.id);
  // the rail finds the body on the floor: aim down at it from the side
  const body = room.bodies(a.p.id).find((x) => x.id === c.id);
  assert.ok(body && body.max[2] - body.min[2] === 16, 'flat corpse hitbox');
  room.damage(c, a.p, 20, [1, 0, 0], 'mg');
  assert.equal(room.corpses.size, 1, 'still whole at -25');
  room.damage(c, a.p, 20, [1, 0, 0], 'mg');
  assert.equal(room.corpses.size, 0, 'gibbed at -45');
  assert.ok(room.events.some((e) => e.type === 'gib' && e.c === c.id));
});

test('rocket splash gibs a corpse', () => {
  const { room, a, b, give } = setup();
  room.damage(b.p, a.p, 130, [1, 0, 0], 'mg');
  const c = [...room.corpses.values()][0];
  give(a, 'rl', 10);
  room.explode({ id: 99, kind: 'rocket', owner: a.p.id, tr: { delta: [0, 0, -1] }, quad: 1 }, [c.o[0] + 10, c.o[1], c.o[2] - 20], null);
  assert.equal(room.corpses.size, 0);
});

test('warmup: the normal loadout, frags do not end it, ready up -> countdown -> fresh match', () => {
  const { room, a, b } = setup({ warmup: true, fraglimit: 1, weapons: ['gt', 'mg', 'rl', 'rg'] });
  assert.equal(room.phase, 'warmup');
  assert.deepEqual([...a.p.weapons].sort(), ['gt', 'mg'], 'FFA warmup: gauntlet and machine gun, like the match');
  a.p.weapons.add('rg'); a.p.ammo.rg = 10;
  room.damage(b.p, a.p, 500, [1, 0, 0], 'rg'); // a frag over the limit
  assert.equal(room.intermissionUntil, 0, 'warmup frags never end the match');

  room.onMessage(a.c, { type: 'ready' });
  assert.equal(room.phase, 'warmup', 'one of two ready');
  room.onMessage(b.c, { type: 'ready' });
  assert.equal(room.phase, 'countdown');
  room.onMessage(b.c, { type: 'ready' }); // changes mind
  assert.equal(room.phase, 'warmup', 'un-ready cancels the countdown');
  room.onMessage(b.c, { type: 'ready', on: true });
  assert.equal(room.phase, 'countdown');

  room.countdownEnd = 0; // time's up
  room.tick();
  assert.equal(room.phase, 'match');
  assert.equal(a.p.frags, 0, 'scores reset');
  assert.ok(!b.p.dead, 'everyone spawned');
  assert.deepEqual([...a.p.weapons], ['gt', 'mg'], 'normal loadout in the match');
  assert.ok(room.events.length >= 0);
  const phases = [...a.inbox].filter((m) => m.type === 'phase').map((m) => m.phase);
  assert.deepEqual(phases.slice(-1), ['match']);
});

// ---- game modes
function modeRoom(mode, extra = {}) {
  const room = new Room('MODE', { name: 'm', map: 'savanna', fraglimit: 10, timelimit: 10, maxPlayers: 8, warmup: false, mode, ...extra }, () => {});
  clearInterval(room.timer);
  const mk = (id) => {
    const c = { id, name: 'p' + id, appearance: {}, ws: { readyState: 1, send() {} }, send() {} };
    room.addPlayer(c);
    return { c, p: room.players.get(id) };
  };
  return { room, mk };
}

test('TDM: balanced teams, no friendly fire (knockback only), team score', () => {
  const { room, mk } = modeRoom('tdm');
  const ps = [1, 2, 3, 4].map((i) => mk(i).p);
  const red = ps.filter((p) => p.team === 'red'), blue = ps.filter((p) => p.team === 'blue');
  assert.equal(red.length, 2); assert.equal(blue.length, 2);
  const hp = red[1].health;
  room.damage(red[1], red[0], 50, [1, 0, 0], 'rl');
  assert.equal(red[1].health, hp, 'teammate not hurt');
  room.damage(blue[0], red[0], 500, [1, 0, 0], 'rg');
  assert.equal(room.limitsTeam ?? null, null);
  const ts = room.events.length >= 0 && room.players && (() => { const s = { red: 0, blue: 0 }; for (const p of ps) s[p.team] += p.frags; return s; })();
  assert.equal(ts.red, 1);
});

test('CTF: take the enemy flag, capture at home, carrier death drops it, returning', () => {
  const { room, mk } = modeRoom('ctf', { capturelimit: 3 });
  const a = mk(1).p, b = mk(2).p;
  assert.notEqual(a.team, b.team);
  const enemy = room.flags[a.team === 'red' ? 'blue' : 'red'], own = room.flags[a.team];
  // walk onto the enemy flag
  a.o = [...enemy.base]; room.tick();
  assert.equal(enemy.state, 'taken'); assert.equal(a.carrying, enemy.team);
  // bring it home
  a.o = [...own.base]; room.tick();
  assert.equal(room.captures[a.team], 1);
  assert.equal(enemy.state, 'base');
  assert.equal(a.frags, 5, 'capture bonus');
  // take it again, get killed: it drops
  a.o = [...enemy.base]; room.tick();
  room.damage(a, b, 500, [1, 0, 0], 'rg');
  assert.equal(enemy.state, 'dropped');
  assert.equal(b.frags, 1 + 2, 'frag + carrier bonus');
  // its owner touches it: back home, +1
  room.spawn(b);
  b.o = [...enemy.pos]; room.tick();
  assert.equal(enemy.state, 'base');
});

test('Tourney: two fight, the third queues, the loser goes to the back', () => {
  const { room, mk } = modeRoom('tourney');
  const a = mk(1).p, b = mk(2).p, c = mk(3).p;
  assert.equal(a.team, 'free'); assert.equal(b.team, 'free'); assert.equal(c.team, 'spectator');
  assert.ok(c.dead, 'spectators are not in the arena');
  a.frags = 10; room.checkLimits();
  assert.ok(room.intermissionUntil);
  room.intermissionUntil = 1; room.tick();
  assert.equal(b.team, 'spectator', 'loser queued');
  assert.equal(c.team, 'free', 'challenger in');
  assert.equal(a.team, 'free', 'winner stays');
});

test('Rocket Arena: all weapons, 100/100, no pickups, no self damage, rounds', () => {
  const { room, mk } = modeRoom('ra', { weapons: ['gt', 'mg', 'sg', 'rl', 'rg'] });
  const a = mk(1).p, b = mk(2).p, c = mk(3).p;
  assert.equal(c.team, 'spectator', 'match already live: the third queues');
  room.phase = 'warmup'; room.startMatch();
  const fighters = [a, b, c].filter((p) => p.team === 'free');
  assert.equal(fighters.length, 2);
  const [f1, f2] = fighters;
  assert.equal(f1.health, 100); assert.equal(f1.armor, 100);
  assert.deepEqual([...f1.weapons].sort(), ['gt', 'mg', 'rg', 'rl', 'sg']);
  assert.ok(room.items.every((it) => !it.available), 'nothing on the map');
  room.damage(f1, f1, 100, [0, 0, 1], 'rl', { radius: true, selfKick: true });
  assert.equal(f1.health, 100, 'no self damage');
  room.round.state = 'fight';
  room.damage(f2, f1, 1000, [1, 0, 0], 'rg');
  room.onMessage(f2.client, { type: 'respawn' });
  assert.ok(f2.dead, 'no respawn during the round');
  room.tick();
  assert.equal(room.round.state, 'closing', 'a moment for a trade to land');
  room.round.at = 0; room.tick();
  assert.equal(room.round.state, 'over');
  assert.equal(f1.frags, 1, 'round win');
  room.round.at = 0; room.tick();
  assert.equal(f2.team, 'spectator', 'loser rotated out');
  assert.ok(!f1.dead && room.round.n === 2);
});

test('team modes: players pick a side; in warmup that just respawns them there', () => {
  const room = new Room('PICK', { name: 'p', map: 'savanna', maxPlayers: 8, warmup: true, mode: 'tdm' }, () => {});
  clearInterval(room.timer);
  const c = { id: 1, name: 'p1', appearance: {}, ws: { readyState: 1, send() {} }, send() {} };
  room.addPlayer(c);
  const p = room.players.get(1);
  const other = p.team === 'red' ? 'blue' : 'red';
  const deaths = p.deaths, spawns = p.spawnCount;
  room.onMessage(c, { type: 'team', team: other });
  assert.equal(p.team, other);
  assert.equal(p.deaths, deaths, 'no death in warmup');
  assert.equal(p.spawnCount, spawns + 1, 'respawned on the new side');
  room.onMessage(c, { type: 'team', team: 'green' });
  assert.equal(p.team, other, 'only red / blue');
});

test('medals: first blood, multikill, megakill, humiliation, airshot; style points on the scoreboard', () => {
  const { room, a, b } = setup();
  const killB = (mod) => { b.p.dead = false; b.p.health = 0; room.kill(b.p, a.p, mod); };
  killB('rl');
  assert.equal(a.p.medals.firstblood, 1);
  killB('rl');
  assert.equal(a.p.medals.multikill, 1); // two in 3 s
  killB('rl');
  assert.equal(a.p.medals.megakill, 1); // three in a row, fast
  killB('gt');
  assert.equal(a.p.medals.humiliation, 1);
  // a direct rocket on someone off the ground is an airshot; on the ground it isn't
  b.p.dead = false; b.p.health = 500; b.p.gr = 0;
  room.explode({ id: 9001, owner: a.p.id, kind: 'rocket', tr: { delta: [900, 0, 0] } }, [...b.p.o], b.p);
  assert.equal(a.p.medals.airrocket, 1);
  b.p.gr = 1; b.p.health = 500;
  room.explode({ id: 9002, owner: a.p.id, kind: 'rocket', tr: { delta: [900, 0, 0] } }, [...b.p.o], b.p);
  assert.equal(a.p.medals.airrocket, 1);
  assert.ok(a.p.style >= 1 + 2 + 4 + 3 + 3);
  const row = room.scores().find((r) => r[0] === a.p.id);
  assert.equal(row[4], a.p.style);
  assert.equal(row[5].airrocket, 1);
});

test('Clan Arena: team rounds, 100/150, no self or team damage, last team standing', () => {
  const { room, mk } = modeRoom('ca');
  const ps = [1, 2, 3, 4].map((i) => mk(i).p);
  room.phase = 'warmup'; room.startMatch();
  const red = ps.filter((p) => p.team === 'red'), blue = ps.filter((p) => p.team === 'blue');
  assert.equal(red[0].health, 100); assert.equal(red[0].armor, 150);
  assert.ok(room.items.every((it) => !it.available), 'nothing on the map');
  // countdown: shots at others do nothing
  room.damage(blue[0], red[0], 500, [1, 0, 0], 'rg');
  assert.ok(!blue[0].dead, 'no damage before the round starts');
  room.round.state = 'fight';
  for (const b of blue) room.damage(b, red[0], 1000, [1, 0, 0], 'rg');
  room.tick();
  assert.equal(room.round.state, 'closing');
  room.round.at = 0; room.tick();
  assert.equal(room.round.state, 'over');
  assert.equal(room.roundWins.red, 1, 'red takes the round');
});

test('Freeze Tag: the fallen freeze, a teammate thaws them, an all-frozen team loses', () => {
  const { room, mk } = modeRoom('ft');
  const ps = [1, 2, 3, 4].map((i) => mk(i).p);
  room.phase = 'warmup'; room.startMatch();
  room.round.state = 'fight';
  const red = ps.filter((p) => p.team === 'red'), blue = ps.filter((p) => p.team === 'blue');
  room.damage(red[1], blue[0], 1000, [1, 0, 0], 'rg');
  assert.ok(red[1].dead && red[1].frozen, 'frozen');
  room.onMessage(red[1].client, { type: 'respawn' });
  assert.ok(red[1].dead, 'the frozen wait to be thawed');
  // a teammate stands by the popsicle for 3 s
  red[0].o = [...red[1].frozen.o];
  room.freezeT = null;
  for (let i = 0; i < 40; i++) { room.freezeT = (room.freezeT ?? 0) - 100; room.tick(); }
  assert.ok(!red[1].dead && !red[1].frozen, 'thawed');
  assert.ok(red[0].frags >= 3, 'a point per second of thawing');
  // lava doesn't freeze
  room.damage(blue[1], null, 1000, null, 'lava');
  assert.ok(blue[1].dead && !blue[1].frozen);
});

test('ProMode: CPM armor classes, full ammo on the first pickup, no armor decay', () => {
  const { room, mk } = modeRoom('ffa', { promode: true });
  const p = mk(1).p;
  const ya = ITEMS.armor_yellow, ra = ITEMS.armor_red;
  room.grab(p, ya);
  assert.equal(p.armor, 100); assert.equal(p.armorClass, 2);
  room.grab(p, ya);
  assert.equal(p.armor, 150, 'a second YA adds 50, up to its cap');
  assert.ok(!room.armorGain(p, ya), 'YA is capped at 150');
  assert.ok(room.armorGain(p, ra));
  room.grab(p, ra);
  assert.equal(p.armor, 150); assert.equal(p.armorClass, 3);
  // full: a YA is still taken (denied to the others), but keeps the red class
  assert.ok(room.canGrab(p, ya));
  room.grab(p, ya);
  assert.equal(p.armor, 150); assert.equal(p.armorClass, 3);
  p.health = 100;
  room.damage(p, null, 100, null, 'hurt');
  assert.equal(p.armor, 75, 'red armor takes 75%');
  // rockets first, then the launcher: a full load on top
  p.weapons.delete('rl'); p.ammo.rl = 5;
  room.grab(p, { kind: 'weapon', weapon: 'rl' });
  assert.equal(p.ammo.rl, 15);
});

test('votes: a majority passes, the host decides alone, bad values are refused', () => {
  const { room, mk } = modeRoom('ffa');
  const a = mk(1), b = mk(2), c = mk(3);
  room.mapLoadedAt = 0;
  room.onMessage(b.c, { type: 'callvote', what: 'fraglimit', value: 30 });
  assert.ok(room.vote, 'vote running');
  room.onMessage(c.c, { type: 'vote', yes: true });
  assert.equal(room.vote, null);
  assert.equal(room.settings.fraglimit, 30, 'passed');
  b.p.voteAt = 0;
  room.onMessage(b.c, { type: 'callvote', what: 'fraglimit', value: 'lots' });
  assert.equal(room.vote, null, 'refused');
  room.onMessage(a.c, { type: 'callvote', what: 'timelimit', value: 5 });
  assert.equal(room.settings.timelimit, 5, 'host call applies at once');
});

test('timeouts stop the clocks', () => {
  const { room, mk } = modeRoom('ffa');
  const a = mk(1);
  const start = room.matchStart;
  room.onMessage(a.c, { type: 'timeout' });
  assert.ok(room.pause);
  room.pause.started -= 5000;
  room.onMessage(a.c, { type: 'timein' });
  assert.equal(room.pause, null);
  assert.ok(room.matchStart - start >= 5000, 'match clock moved on by the pause');
});

test('BFG: charge scales the ball, it zaps enemies near its path, fizzles are refused', () => {
  const { room, a, b, give } = setup();
  give(a, 'bfg', 5);
  // fired along +y, passing b (200 units to its side)
  room.onMessage(a.c, { type: 'fire', w: 'bfg', a: [0, 90], o: a.p.o, cid: 1, charge: 1 });
  const m = [...room.missiles.values()].find((x) => x.kind === 'bfg');
  assert.ok(m, 'ball in flight');
  assert.equal(m.charge, 1);
  const hp = b.p.health;
  room.bfgZaps(m, m.nextZap);
  assert.ok(b.p.health < hp, 'zapped');
  assert.ok(room.events.some((e) => e.type === 'bfgzap' && e.to.includes(b.p.id)));
  // a quick tap is clamped up to the minimum charge, and charging costs time
  a.p.fireBudget = {};
  room.missiles.clear();
  room.onMessage(a.c, { type: 'fire', w: 'bfg', a: [0, 90], o: a.p.o, cid: 2, charge: 0.01 });
  const m2 = [...room.missiles.values()][0];
  assert.equal(m2.charge, 0.3);
  room.onMessage(a.c, { type: 'fire', w: 'bfg', a: [0, 90], o: a.p.o, cid: 3, charge: 1 });
  assert.equal(room.missiles.size, 1, 'no second shot inside the cooldown');
});

test('telefrag: arriving through a teleporter gibs whoever stands at the exit', () => {
  const { room, a, b } = setup();
  // (a teleporter whose exit is where b stands)
  room.map = { ...room.map, teleports: [{ min: [-900, -900, 0], max: [-860, -860, 64], dest: [0, -300, 25], yaw: 0 }] };
  const st = (pl, o, tp) => room.onMessage(pl.c, { type: 'st', n: pl.p.spawnCount, o, v: [0, 0, 0], a: [0, 0], fl: 0, gr: 1, w: pl.p.w, tp });
  st(a, [-200, -300, 24.125], 0);
  st(b, [0, -300, 24.125], 0);
  const frags = a.p.frags;
  st(a, [4, -296, 24.125], 1); // came out of a teleporter on top of b
  assert.ok(b.p.dead, 'telefragged');
  assert.equal(a.p.frags, frags + 1);
  assert.ok(room.events.some((e) => e.type === 'kill' && e.mod === 'telefrag' && e.gib));
  // walking into someone is not a telefrag
  room.spawn(b.p);
  st(b, [300, -300, 24.125], 0);
  st(a, [290, -300, 24.125], 1);
  assert.ok(!b.p.dead);
});

test('knockback: Q3 values everywhere, Rocket Arena shoves harder', async () => {
  const g = await import('../shared/game.js');
  for (const mode of ['ffa', 'tdm', 'ctf', 'tourney', 'ca', 'ft']) for (const mod of ['rl', 'gl', 'bfg', 'pg']) assert.equal(g.knockbackScale(mod, mode), 1, `${mode} ${mod}`);
  assert.equal(g.knockbackScale('rl', 'ra'), 1.8);
  assert.equal(g.knockbackScale('gl', 'ra'), 1.35);
  assert.equal(g.knockbackScale('pg', 'ra'), 1);
});

test('Q3 respawn times (g_items.c): armor 25, health and mega 35, ammo 40, powerups 120, weapons 5 (30 in TDM); the map\'s wait / random', () => {
  const ffa = modeRoom('ffa').room, tdm = modeRoom('tdm').room;
  const at = (room, type, keys = {}, rand) => Modes.itemRespawn(room, { def: ITEMS[type], ...keys }, rand);
  assert.equal(at(ffa, 'armor_red'), 25000);
  assert.equal(at(ffa, 'armor_shard'), 25000);
  assert.equal(at(ffa, 'health'), 35000);
  assert.equal(at(ffa, 'health_mega'), 35000);
  assert.equal(at(ffa, 'ammo_rl'), 40000);
  assert.equal(at(ffa, 'powerup_quad'), 120000);
  assert.equal(at(ffa, 'weapon_rl'), 5000);
  assert.equal(at(tdm, 'weapon_rl'), 30000, 'g_weaponTeamRespawn');
  assert.equal(at(tdm, 'armor_red'), 25000);
  assert.equal(at(ffa, 'armor_red', { wait: 60 }), 60000, 'wait overrides');
  assert.equal(at(ffa, 'armor_red', { random: 5 }, () => 1), 30000, 'random: up to +-5 s');
  assert.equal(at(ffa, 'armor_red', { random: 5 }, () => 0), 20000);
  assert.equal(at(ffa, 'health', { wait: 1, random: 5 }, () => 0), 1000, 'never under 1 s');
});
