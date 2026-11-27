// Quake 3 gameplay movers (shared/movers.js): doors, plats, buttons, their
// triggers, riding / pushing / blocking and the networked state.
import './fixtures/arenas.js'; // (the 'savanna' and 'frost' test arenas)
import test from 'node:test';
import assert from 'node:assert/strict';
import { CollisionWorld, boxBrush } from '../shared/collision.js';
import { Movers, moverOffset, POS1, POS2, MOVE_1TO2, MOVE_2TO1 } from '../shared/movers.js';
import { Pmove, createPlayerState, createUserCmd, ENTITYNUM_NONE, PLAYER_MINS } from '../shared/pmove.js';
import { Room, setMapProvider } from '../shared/room.js';
import { getMap } from '../shared/maps.js';

const STAND_MAXS = [15, 15, 32];

// A test level: a floor, a low ceiling over one plat, and
//  0 auto door (opens when approached)        x 200..216, moves up 120
//  1 plat (rises when stood on)                x -300..-172, 0..16 down, 128 up
//  2 button (targets "d2")                     x 400..408
//  3 door "d2" (opened by the button)          x 600..616
//  4 plat under a ceiling (blocked going up)   x -600..-472
//  5 crusher door "d5" (spawnflags 4)          x 800..816
function testMap() {
  const world = [
    boxBrush([-2048, -2048, -64], [2048, 2048, 0]), // floor
    boxBrush([-600, -64, 100], [-472, 64, 132]), // ceiling over plat 4
  ];
  const all = [...world];
  const movers = [];
  const add = (kind, min, max, keys, spawnOffset = [0, 0, 0]) => {
    all.push(boxBrush(min, max));
    movers.push({ kind, first: 0, count: 0, brushes: [all.length - 1, 1], staticFallback: false, min, max, spawnOffset, keys: { classname: 'func_' + kind, ...keys } });
  };
  add('door', [200, -64, 0], [216, 64, 128], { angle: '-1' });
  add('plat', [-300, -64, 0], [-172, 64, 16], { height: '128' }, [0, 0, -128]);
  add('button', [400, -16, 32], [408, 16, 64], { angle: '0', target: 'd2' });
  add('door', [600, -64, 0], [616, 64, 128], { angle: '-1', targetname: 'd2', wait: '1' });
  add('plat', [-600, -64, 0], [-472, 64, 16], { height: '128' }, [0, 0, -128]);
  add('door', [800, -64, 0], [816, 64, 128], { angle: '-2', targetname: 'd5', spawnflags: '4', dmg: '5' }, [0, 0, 0]);
  return {
    id: 'movertest', name: 'Mover test', brushes: world, allBrushes: all, movers, triggers: [], links: [],
    items: [], spawns: [{ origin: [0, -800, 24.125], yaw: 0 }, { origin: [0, 800, 24.125], yaw: 180 }],
    jumppads: [], teleports: [], hurts: [],
  };
}

const player = (o, extra = {}) => ({ team: 'free', dead: false, o, mins: PLAYER_MINS, maxs: STAND_MAXS, ...extra });

test('door: opens as you come up to it, stays open while you are near, closes `wait` after you leave', () => {
  const map = testMap();
  const mv = new Movers(map, new CollisionWorld(map.brushes));
  const d = mv.byIndex.get(0);
  assert.equal(d.dur, 300); // 120 units at the default 400 u/s
  assert.equal(d.wait, 2000);
  // closed: blocks the way through
  mv.advance(1000);
  assert.ok(mv.world.trace([150, 0, 40], [260, 0, 40], PLAYER_MINS, STAND_MAXS).fraction < 1);
  const p = player([150, 0, 24.125]); // inside the auto trigger (120 out from the thin axis)
  mv.tick(1000, [p]);
  assert.deepEqual(mv.takeEvents(), [{ type: 'mover', i: 0, st: MOVE_1TO2, t0: 1050 }]); // Use_BinaryMover: 50 ms later
  let t = 1000;
  for (; t <= 2000; t += 16) { mv.advance(t); mv.tick(t, [p]); }
  assert.equal(mv.state.get(0).st, POS2);
  assert.deepEqual(mv.offset(0), [0, 0, 120]);
  // open: walk through under it
  assert.equal(mv.world.trace([150, 0, 24.125], [260, 0, 24.125], PLAYER_MINS, STAND_MAXS).fraction, 1);
  // leave; it waits 2 s from the last touch, then closes
  const last = t - 16;
  for (; t < last + 2000; t += 16) { mv.advance(t); mv.tick(t, []); }
  assert.equal(mv.state.get(0).st, POS2);
  for (; t < last + 2000 + 400; t += 16) { mv.advance(t); mv.tick(t, []); }
  assert.equal(mv.state.get(0).st, POS1);
});

test('plat: rises with a rider, who rides it all the way up (pmove), and goes back down after they step off', () => {
  const map = testMap();
  const mv = new Movers(map, new CollisionWorld(map.brushes));
  const ps = createPlayerState();
  ps.origin.set ? ps.origin.set([-236, 0, 41]) : (ps.origin[0] = -236, ps.origin[1] = 0, ps.origin[2] = 41);
  const cmd = createUserCmd();
  let t = 1000;
  const frame = (touch = true) => {
    mv.advance(t);
    assert.equal(mv.pushPlayer(ps), -1);
    cmd.serverTime = ps.commandTime + 8;
    Pmove({ ps, cmd, world: mv.world });
    mv.tick(t, touch ? [player([...ps.origin])] : []);
    t += 8;
  };
  for (let i = 0; i < 30; i++) frame(false); // (settle on it first)
  assert.notEqual(ps.groundEntityNum, ENTITYNUM_NONE);
  assert.equal(ps.groundMover, 1); // standing on the plat
  assert.ok(Math.abs(ps.origin[2] - (16 + 24)) < 0.5);
  frame();
  assert.equal(mv.state.get(1).st, MOVE_1TO2); // the centre trigger started it
  const d = mv.byIndex.get(1);
  assert.equal(d.dur, 640); // 128 units at 200 u/s
  let airborne = 0;
  for (let i = 0; i < 100; i++) { frame(); if (ps.groundEntityNum === ENTITYNUM_NONE) airborne++; }
  assert.equal(mv.state.get(1).st, POS2);
  assert.equal(airborne, 0); // carried smoothly, never falling
  assert.ok(Math.abs(ps.origin[2] - (144 + 24)) < 0.5, `rode up to ${ps.origin[2]}`);
  // Touch_Plat keeps it up while someone is on it
  for (let i = 0; i < 250; i++) frame();
  assert.equal(mv.state.get(1).st, POS2);
  // step off (teleport away): it waits a second, then comes down
  const tOff = t;
  for (; t < tOff + 1000 + 700; t += 16) { mv.advance(t); mv.tick(t, []); }
  assert.equal(mv.state.get(1).st, POS1);
});

test('button: touching it pushes it in, and at the end of its move it opens its target door', () => {
  const map = testMap();
  const mv = new Movers(map, new CollisionWorld(map.brushes));
  const b = mv.byIndex.get(2);
  assert.deepEqual(b.pos2, [4, 0, 0]); // 8 wide - lip 4, along +x
  assert.equal(b.dur, 100); // at 40 u/s
  const p = player([408 + 15 + 0.125, 0, 24.125]); // against its face
  let t = 1000;
  mv.advance(t); mv.tick(t, [p]);
  assert.equal(mv.state.get(2).st, MOVE_1TO2);
  assert.equal(mv.state.get(3).st, POS1);
  for (t += 16; t < 1200; t += 16) { mv.advance(t); mv.tick(t, []); }
  assert.equal(mv.state.get(2).st, POS2);
  assert.equal(mv.state.get(3).st, MOVE_1TO2); // G_UseTargets on arrival
  // the door has no trigger of its own: walking up to it does nothing
  const mv2 = new Movers(map, new CollisionWorld(map.brushes));
  mv2.tick(1000, [player([580, 0, 24.125])]);
  assert.equal(mv2.state.get(3).st, POS1);
  // button returns after its wait (1 s)
  for (; t < 2300; t += 16) { mv.advance(t); mv.tick(t, []); }
  assert.notEqual(mv.state.get(2).st, POS2);
});

test('blocked: a plat that cannot carry its rider up hurts them and reverses; a crusher holds and keeps hurting', () => {
  const map = testMap();
  const mv = new Movers(map, new CollisionWorld(map.brushes));
  const ps = createPlayerState();
  ps.origin[0] = -536; ps.origin[1] = 0; ps.origin[2] = 41;
  const cmd = createUserCmd();
  let t = 1000, blocked = -1, at = 0;
  for (let i = 0; i < 200 && blocked < 0; i++) {
    mv.advance(t);
    blocked = mv.pushPlayer(ps);
    if (blocked >= 0) { at = t; break; }
    cmd.serverTime = ps.commandTime + 8;
    Pmove({ ps, cmd, world: mv.world });
    mv.tick(t, [player([...ps.origin])]);
    t += 8;
  }
  assert.equal(blocked, 4); // the head hits the ceiling at 100
  mv.takeEvents();
  const d4 = mv.byIndex.get(4), before = moverOffset(d4, MOVE_1TO2, mv.state.get(4).t0, at);
  assert.ok(before[2] > 20 && before[2] < 40, `stopped at ${before[2]}`);
  const dmg = mv.blocked(4, at);
  assert.equal(dmg, 2); // Blocked_Door: the plat's default dmg
  assert.equal(mv.state.get(4).st, MOVE_2TO1); // reversed
  assert.equal(mv.takeEvents()[0].st, MOVE_2TO1);
  // the reversal is seamless: same place at the moment it turns, then down
  assert.ok(Math.abs(moverOffset(d4, MOVE_2TO1, mv.state.get(4).t0, at)[2] - before[2]) < 1e-9);
  assert.ok(moverOffset(d4, MOVE_2TO1, mv.state.get(4).t0, at + 50)[2] < before[2]);
  // a crusher door (spawnflags 4) doesn't reverse: it stays put and hurts every frame
  mv.use(mv.byIndex.get(5), null, 5000);
  const t0 = mv.state.get(5).t0;
  assert.equal(mv.blocked(5, 5100), 5);
  assert.equal(mv.state.get(5).st, MOVE_1TO2);
  assert.equal(mv.state.get(5).t0, t0 + 50); // held for a frame
  assert.equal(mv.blocked(5, 5120), 0); // at most once per 50 ms frame
  assert.equal(mv.blocked(5, 5150), 5);
});

test('everyone sees the same thing: clients following the server events get identical positions for the same server time', () => {
  const map = testMap();
  const server = new Movers(map, new CollisionWorld(map.brushes));
  const early = new Movers(map, new CollisionWorld(map.brushes)); // gets every event
  let t = 1000;
  server.advance(t);
  server.tick(t, [player([150, 0, 24.125])]);
  for (const ev of server.takeEvents()) early.apply(ev.i, ev.st, ev.t0);
  for (t = 1016; t < 1600; t += 16) {
    server.advance(t); server.tick(t, []);
    for (const ev of server.takeEvents()) early.apply(ev.i, ev.st, ev.t0);
  }
  const late = new Movers(map, new CollisionWorld(map.brushes)); // joins now with the snapshot
  late.load(server.snapshot());
  for (const time of [1100, 1234.5, 1349, 1600, 5000]) {
    for (const c of [early, late, server]) c.setTime(time);
    assert.deepEqual(early.offset(0), server.offset(0), `t=${time}`);
    assert.deepEqual(late.offset(0), server.offset(0), `t=${time}`);
  }
  assert.deepEqual(server.snapshot(), [[0, POS2, 1352]]); // (arrived: the first frame at or after 1050 + 300)
});

test('room: server-authoritative movers, the joined snapshot for late joiners, restart resets, blocked damage', () => {
  setMapProvider((id) => (id === 'movertest' ? testMap() : getMap(id)));
  const room = new Room('MOVE', { name: 't', map: 'movertest', fraglimit: 20, timelimit: 10, maxPlayers: 8, warmup: false }, () => {});
  clearInterval(room.timer);
  const mk = (id) => {
    const inbox = [];
    const c = { id, name: 'p' + id, appearance: {}, ws: { readyState: 1, send: (s) => inbox.push(JSON.parse(s)) }, send: (o) => inbox.push(o) };
    room.addPlayer(c);
    return { c, p: room.players.get(id), inbox };
  };
  const a = mk(1);
  assert.ok(room.movers);
  // no static fallback: the static set has only the world
  assert.equal(room.map.brushes.length, 2);
  // walk up to the auto door
  room.onMessage(a.c, { type: 'st', n: a.p.spawnCount, o: [150, 0, 24.125], v: [0, 0, 0], a: [0, 0], fl: 0, gr: 1, w: a.p.w });
  const t = Math.floor(performance.now());
  room.movers.advance(t);
  room.tickMovers(t);
  const ev = room.events.find((e) => e.type === 'mover');
  assert.deepEqual(ev, { type: 'mover', i: 0, st: MOVE_1TO2, t0: t + 50 });
  // a late joiner gets the states in 'joined' and computes the same pose
  const b = mk(2);
  const joined = b.inbox.find((m) => m.type === 'joined');
  assert.deepEqual(joined.movers, [[0, MOVE_1TO2, t + 50]]);
  const client = new Movers(testMap(), new CollisionWorld(testMap().brushes));
  client.load(joined.movers);
  client.setTime(t + 200); room.movers.setTime(t + 200);
  assert.deepEqual(client.offset(0), room.movers.offset(0));
  // blocked by a player: damage and reverse
  room.onMessage(a.c, { type: 'st', n: a.p.spawnCount, o: [208, 0, 24.125], v: [0, 0, 0], a: [0, 0], fl: 0, gr: 1, w: a.p.w });
  const hp = a.p.health;
  room.onMessage(a.c, { type: 'mblock', i: 0 });
  assert.equal(a.p.health, hp - 2);
  assert.equal(room.movers.state.get(0).st, MOVE_2TO1);
  // too far away to be blocking it: ignored
  room.onMessage(a.c, { type: 'st', n: a.p.spawnCount, o: [-1500, 0, 24.125], v: [0, 0, 0], a: [0, 0], fl: 0, gr: 1, w: a.p.w });
  room.movers.state.get(0).blockT = -Infinity;
  room.onMessage(a.c, { type: 'mblock', i: 0 });
  assert.equal(a.p.health, hp - 2);
  // restart: everything back at rest
  room.restart('movertest');
  const rs = a.inbox.filter((m) => m.type === 'restart').pop();
  assert.deepEqual(rs.movers, []);
  assert.equal(room.movers.state.get(0).st, POS1);
});

test('room: shooting a shootable door opens it (G_Damage on a mover)', () => {
  const map = testMap();
  map.movers[3].keys.health = '5';
  setMapProvider((id) => (id === 'movertest2' ? { ...map, id: 'movertest2' } : getMap(id)));
  const room = new Room('SHOT', { name: 't', map: 'movertest2', fraglimit: 20, timelimit: 10, maxPlayers: 8, warmup: false }, () => {});
  clearInterval(room.timer);
  const inbox = [];
  const c = { id: 1, name: 'p', appearance: {}, ws: { readyState: 1, send: (s) => inbox.push(JSON.parse(s)) }, send: (o) => inbox.push(o) };
  room.addPlayer(c);
  const p = room.players.get(1);
  room.onMessage(c, { type: 'st', n: p.spawnCount, o: [500, 0, 24.125], v: [0, 0, 0], a: [0, 0], fl: 0, gr: 1, w: p.w });
  room.movers.advance(Math.floor(performance.now()));
  room.onMessage(c, { type: 'fire', w: 'mg', a: [0, 0], o: p.o, seed: 1 });
  assert.equal(room.movers.state.get(3).st, MOVE_1TO2);
});
