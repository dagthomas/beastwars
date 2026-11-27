// Untrusted client input reaching the room, the lobby and the map lookups:
// it must not crash a room (and with it a room thread or the server) nor
// give a player anything the rules don't.
import './fixtures/arenas.js'; // (the 'savanna' and 'frost' test arenas)
import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../shared/room.js';
import { getMap } from '../shared/maps.js';
import { sanitizeMode } from '../shared/modes.js';
import { sanitizeWeaponSettings } from '../shared/game.js';

function setup(extra = {}) {
  const room = new Room('TEST', { name: 't', map: 'savanna', fraglimit: 20, timelimit: 10, maxPlayers: 8, warmup: false, ...extra }, () => {});
  clearTimeout(room.timer);
  room.closed = true;
  const mk = (id) => {
    const inbox = [];
    const c = { id, name: 'p' + id, appearance: {}, ws: { readyState: 1, send: (s) => inbox.push(typeof s === 'string' ? JSON.parse(s) : s) }, send: (o) => inbox.push(o) };
    room.addPlayer(c);
    return { c, p: room.players.get(id), inbox };
  };
  return { room, a: mk(1), b: mk(2) };
}

test('names inherited from Object.prototype are not game keys (fall damage, modes, loadouts, maps)', () => {
  const { room, a } = setup();
  for (const kind of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    a.p.lastFall = 0;
    room.onMessage(a.c, { type: 'fall', kind });
  }
  assert.equal(a.p.health, 125, 'no damage, and above all no NaN health (which never dies)');
  for (const m of ['constructor', '__proto__', 'toString']) assert.equal(sanitizeMode(m), 'ffa');
  assert.equal(sanitizeWeaponSettings(null, 'constructor').loadout, 'standard');
  assert.equal(getMap('constructor'), null);
  assert.equal(getMap('__proto__'), null);
});

test('the host asking for a map that does not exist keeps the current one (it used to throw out of the room)', () => {
  const { room, a } = setup();
  assert.equal(room.ownerId, a.p.id);
  for (const map of ['nope', 'bsp:nope', 'constructor', { id: 'savanna' }, 42]) {
    assert.doesNotThrow(() => room.onMessage(a.c, { type: 'settings', map }), String(map));
    assert.equal(room.settings.map, 'savanna');
    assert.ok(room.map && room.world);
  }
  // (a real one still switches)
  room.onMessage(a.c, { type: 'settings', map: 'frost' });
  assert.equal(room.settings.map, 'frost');
});

function tourney() {
  const { room } = setup({ mode: 'tourney' });
  room.players.clear(); room.ownerId = null; // (fresh: the setup's two players gone)
  const mk = (id) => { room.addPlayer({ id, name: 'p' + id, appearance: {}, ws: { readyState: 1, send() {} }, send() {} }); return room.players.get(id); };
  return { room, mk };
}

test('Tourney: a fighter who leaves forfeits; the next challenger then fights the winner, not straight to the back', () => {
  const { room, mk } = tourney();
  const a = mk(1), b = mk(2), c = mk(3), d = mk(4);
  assert.deepEqual([a, b, c, d].map((p) => p.team), ['free', 'free', 'spectator', 'spectator']);
  b.frags = 5;
  room.removePlayer(a.client); // a forfeits: b wins
  assert.ok(room.intermissionUntil);
  room.intermissionUntil = 1; room.tick();
  assert.equal(b.team, 'free', 'the winner stays');
  assert.equal(c.team, 'free', 'the first in the queue fights');
  assert.equal(d.team, 'spectator');
});

test('Tourney: the loser leaving during the intermission does not cost the next challenger their turn', () => {
  const { room, mk } = tourney();
  const a = mk(1), b = mk(2), c = mk(3), d = mk(4);
  a.frags = 20; room.checkLimits(); // a wins
  assert.ok(room.intermissionUntil);
  room.removePlayer(b.client); // the loser goes
  room.intermissionUntil = 1; room.tick();
  assert.equal(a.team, 'free', 'the winner stays');
  assert.equal(c.team, 'free', 'the next challenger is in');
  assert.equal(d.team, 'spectator');
});

test('a map without spawn points: players still spawn (somewhere) instead of the room throwing', async () => {
  const { registerMap } = await import('../shared/maps.js');
  registerMap('nospawns', () => ({ ...getMap('savanna'), id: 'nospawns', spawns: [] }));
  const room = new Room('BARE', { name: 'b', map: 'nospawns', fraglimit: 20, timelimit: 10, maxPlayers: 8, warmup: false }, () => {});
  clearTimeout(room.timer); room.closed = true;
  assert.doesNotThrow(() => room.addPlayer({ id: 1, name: 'p1', appearance: {}, ws: { readyState: 1, send() {} }, send() {} }));
  const p = room.players.get(1);
  assert.equal(p.dead, false);
  assert.ok(p.o.every(Number.isFinite));
});

test('round modes without warmup start their rounds (the dead used to wait forever, Freeze Tag never froze)', () => {
  for (const mode of ['ra', 'ca', 'ft']) {
    const { room } = setup({ mode });
    assert.ok(room.round, `${mode}: a round is on`);
    const fighters = [...room.players.values()].filter((p) => p.team !== 'spectator');
    const [a, b] = mode === 'ra' ? fighters : [fighters.find((p) => p.team === 'red'), fighters.find((p) => p.team === 'blue')];
    assert.ok(a && b && !a.dead && !b.dead, `${mode}: both sides in the arena`);
    room.round.state = 'fight';
    room.damage(b, a, 1000, [1, 0, 0], 'rg');
    assert.ok(b.dead);
    if (mode === 'ft') assert.ok(b.frozen, 'frozen, not just dead');
    room.tick(); // decided
    room.round.at = 0; room.tick(); // over
    room.round.at = 0; room.tick(); // the next round
    assert.equal(room.round.n, 2, `${mode}: next round`);
    assert.ok(!b.dead, `${mode}: back for the next round`);
  }
});

test('a player who leaves is forgotten by the others (voice relays, snapshot interest)', () => {
  const { room, a, b } = setup();
  a.p.netSeen = new Map([[b.p.id, 1]]);
  a.p.vrTo.add(b.p.id);
  room.removePlayer(b.c);
  assert.equal(a.p.vrTo.has(b.p.id), false);
  assert.equal(a.p.netSeen.has(b.p.id), false, 'no growing map of everyone who ever left (bots come and go)');
});

test('bots: a goal the graph has no route to is not re-planned every think (a full A* each 100 ms)', () => {
  const { room } = setup();
  room.addBot();
  const bot = [...room.bots.values()][0];
  let searches = 0;
  const node = { id: 0, o: [0, 0, 0] };
  Object.defineProperty(bot, 'nav', { value: { nearest: () => node, route: () => { searches++; return null; } } });
  bot.goal = { origin: [500, 0, 0], item: -1, until: Infinity }; // e.g. roaming to a spawn point it can't reach
  bot.stuck = { t: 1000, pos: [...bot.ps.origin], since: 0 }; // (not long enough to count as stuck)
  for (let t = 1000; t <= 2400; t += 100) bot.moveToGoal(t);
  assert.equal(searches, 1, 'searched once, then straight at it until the route is due again');
});

test('bots: reaching the look-ahead node of a route counts for the nodes it cut past', () => {
  const { room } = setup();
  room.addBot();
  const bot = [...room.bots.values()][0];
  const n = (x, y) => ({ node: { o: [x, y, 0] }, type: 0 });
  // a corner: the bot cut it, aiming at node 3, and never came within reach of node 0
  bot.goal = { origin: [400, 400, 0], item: -1, until: Infinity };
  bot.route = [n(0, 0), n(100, 0), n(100, 100), n(200, 100), n(300, 100), n(400, 400)];
  bot.routeI = 0; bot.routeLook = 3;
  bot.ps.origin = [200, 105, 0];
  assert.deepEqual(bot.waypoint(), [300, 100, 0], 'on to the node after the one it reached');
  assert.equal(bot.routeI, 4);
});

test('a timeout stops the air clock too: whoever is under water when it ends does not drown on the spot', () => {
  const { room, a } = setup();
  room.world = { pointContents: () => 32, trace: room.world.trace.bind(room.world) };
  const t0 = Math.floor(performance.now());
  room.worldEffects(t0 - 60000); // under water a minute ago: 12 s of air
  room.onMessage(a.c, { type: 'timeout' });
  room.pause.started = t0 - 60000; // ...and a timeout called at once, which lasted that minute
  room.onMessage(a.c, { type: 'timein' });
  for (let k = 0; k < 60; k++) room.worldEffects(t0 + 1000 + k * 16); // a second of ticks
  assert.equal(a.p.health, 125, 'still 11 s of air left');
});

test('telefrag: only a teleport that comes out at one of the map\'s teleporter exits gibs (no telefrag by a made-up teleport count)', () => {
  const { room, a, b } = setup();
  const st = (pl, o, tp) => room.onMessage(pl.c, { type: 'st', n: pl.p.spawnCount, o, v: [0, 0, 0], a: [0, 0], fl: 0, gr: 1, w: pl.p.w, tp });
  st(a, [-200, -300, 24.125], 0);
  st(b, [400, -300, 24.125], 0);
  // savanna has no teleporters at all: walking into b with tp + 1 is no telefrag
  st(a, [404, -296, 24.125], 1);
  assert.ok(!b.p.dead, 'not a teleporter exit');
  // one whose exit is elsewhere: no telefrag either
  room.map = { ...room.map, teleports: [{ min: [-900, -900, 0], max: [-860, -860, 64], dest: [0, -300, 25], yaw: 0 }] };
  st(a, [408, -296, 24.125], 2);
  assert.ok(!b.p.dead);
  // at the exit: yes
  st(b, [2, -300, 24.125], 0);
  st(a, [0, -300, 25], 3);
  assert.ok(b.p.dead, 'telefragged at the exit');
});

test('a direct grenade hit pushes along the grenade\'s velocity at impact, not its launch velocity (G_MissileImpact)', () => {
  const { room, a, b } = setup();
  const t = Math.floor(performance.now());
  // launched up and forward a second ago: falling by now (300 - 800 = -500 u/s up)
  const m = { id: 99, kind: 'grenade', owner: a.p.id, tr: { type: 'gravity', base: [0, 0, 0], delta: [700, 0, 300], time: t - 1000 }, cid: 0, quad: 1 };
  b.inbox.length = 0;
  room.explode(m, [b.p.o[0] - 16, b.p.o[1], b.p.o[2]], b.p);
  const kick = b.inbox.find((x) => x.type === 'kick');
  assert.ok(kick, 'pushed');
  assert.ok(kick.v[2] < 0, `pushed down, as it was falling (got ${kick.v})`);
});

test('rate limits: chat and the other broadcast commands, per player; play at human speed never meets them', () => {
  const { room, a, b } = setup();
  const said = () => b.inbox.filter((m) => m.type === 'chat' && m.from === a.p.id).length;
  // a human: a few lines, a ready toggle, a vote now and then
  for (let i = 0; i < 6; i++) room.onMessage(a.c, { type: 'chat', text: `line ${i}` });
  assert.equal(said(), 6);
  // a flood: cut off after the burst
  for (let i = 0; i < 200; i++) room.onMessage(a.c, { type: 'chat', text: 'spam' });
  assert.ok(said() <= 12, `flood capped (${said()} lines)`);
  for (let i = 0; i < 200; i++) room.onMessage(a.c, { type: 'ready' });
  const readies = b.inbox.filter((m) => m.type === 'chat' && m.from == null && /ready/.test(m.text)).length;
  assert.ok(readies <= 2, `ready toggles capped too (${readies})`);
  // it refills: a second later a line goes through again
  a.p.cmdBucket.t -= 1000;
  const before = said();
  room.onMessage(a.c, { type: 'chat', text: 'later' });
  assert.equal(said(), before + 1);
  // b has its own budget
  room.onMessage(b.c, { type: 'chat', text: 'hi' });
  assert.ok(a.inbox.some((m) => m.type === 'chat' && m.from === b.p.id));
  // the host clicking bots up to 15 quickly: every click counts
  for (let n = 1; n <= 15; n++) room.onMessage(a.c, { type: 'settings', bots: n });
  assert.equal(room.settings.bots, 15);
  assert.equal(room.bots.size, 6, '(8 slots, 2 humans)');
});

test('nav: a route search counts only real expansions toward its limit, not queue entries gone stale', async () => {
  const { getNav } = await import('../shared/nav.js');
  // nodes 0..M at one spot (no heuristic): a chain of cost-1 links, plus
  // from every node a slightly worse shortcut to every later one, so each
  // node popped improves all the rest (~M^2 / 2 stale queue entries)
  const M = 250;
  const nav = getNav({ id: 'synthetic' }, null);
  nav.nodes = Array.from({ length: M + 1 }, (_, id) => ({ id, o: [0, 0, 0], links: [] }));
  for (let i = 0; i < M; i++) {
    nav.nodes[i].links.push({ to: i + 1, cost: 1, type: 0 });
    for (let j = i + 2; j <= M; j++) nav.nodes[i].links.push({ to: j, cost: (j - i) + (M - i) * 0.001, type: 0 });
  }
  const r = nav.route(nav.nodes[0], nav.nodes[M]);
  assert.ok(r, 'found');
  assert.equal(r.length, M, 'the chain: the cheapest way');
});
