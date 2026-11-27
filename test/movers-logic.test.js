// shared/movers.js, the parts test/movers.test.js doesn't reach: trigger_multiple
// and the target chains (relays, delays, random relays), splash damage on
// shootable movers, remote riders (adjustRider), being shoved by a mover, and
// the static rest views (restWorld, walkOpenDoors) the bots and the menu use.
// Characterization: these assert what the code does today.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CollisionWorld, boxBrush } from '../shared/collision.js';
import { Movers, restWorld, POS1, POS2, MOVE_1TO2, MOVE_2TO1 } from '../shared/movers.js';
import { createPlayerState, ENTITYNUM_NONE, PLAYER_MINS, PLAYER_MAXS } from '../shared/pmove.js';

// A level from a list of movers: [kind, min, max, keys, spawnOffset?]. Map
// index = list index. Every mover is one box brush.
function level({ movers = [], triggers = [], links = [], walls = [], arena } = {}) {
  const world = [boxBrush([-4096, -4096, -64], [4096, 4096, 0]), ...walls.map(([mn, mx]) => boxBrush(mn, mx))];
  const all = [...world];
  const list = movers.map(([kind, min, max, keys = {}, spawnOffset = [0, 0, 0]]) => {
    all.push(boxBrush(min, max));
    return { kind, first: 0, count: 0, brushes: [all.length - 1, 1], staticFallback: false, min, max, spawnOffset, keys: { classname: 'func_' + kind, ...keys } };
  });
  return { id: 'lvl', brushes: world, allBrushes: all, movers: list, triggers, links, arena, items: [], spawns: [], jumppads: [], teleports: [], hurts: [] };
}
const sim = (map, opts) => new Movers(map, new CollisionWorld(map.brushes), opts);
const player = (o, extra = {}) => ({ team: 'free', dead: false, o, mins: PLAYER_MINS, maxs: PLAYER_MAXS, ...extra });
const st = (mv, i) => mv.state.get(i).st;
// a door 16 thick across y, at x..x+16, sliding up
const door = (x, keys = {}) => ['door', [x, -64, 0], [x + 16, 64, 128], { angle: '-1', ...keys }];
// a trigger_multiple volume around x (the converter's string keys)
const trig = (x, keys) => ({ min: [x - 20, -64, 0], max: [x + 20, 64, 100], ...keys });
const inTrig = (x) => player([x, 0, 24.125]);

// with Math.random pinned for the duration of fn
function withRandom(v, fn) {
  const r = Math.random;
  Math.random = () => v;
  try { return fn(); } finally { Math.random = r; }
}

// ------------------------------------------------------------ trigger_multiple

test('trigger_multiple: touching fires its target, and it cannot fire again until `wait` is over', () => {
  const mv = sim(level({ movers: [door(400, { targetname: 'd' })], triggers: [trig(0, { target: 'd', wait: '1' })] }));
  const tr = mv.triggers.find((x) => x.kind === 'multi');
  assert.equal(tr.wait, 1);
  assert.equal(tr.random, 0);
  mv.tick(1000, [inTrig(0)]);
  assert.deepEqual(mv.takeEvents(), [{ type: 'mover', i: 0, st: MOVE_1TO2, t0: 1050 }]);
  assert.equal(tr.next, 2000);
  // still standing in it: nothing (a second use would have reversed the door)
  for (let t = 1016; t < 2000; t += 16) { mv.advance(t); mv.tick(t, [inTrig(0)]); }
  assert.deepEqual(mv.takeEvents().map((e) => e.st), [POS2]); // only the arrival at 1350+
  assert.equal(st(mv, 0), POS2);
  // the wait is over: the door is used again while open, which just holds it open
  const think = mv.state.get(0).think;
  mv.tick(2000, [inTrig(0)]);
  assert.deepEqual(mv.takeEvents(), []);
  assert.equal(mv.state.get(0).think, 2000 + 2000);
  assert.ok(mv.state.get(0).think > think);
  assert.equal(tr.next, 3000);
});

test('trigger_multiple: wait 0 fires once and is gone; the default wait is 0.5 s', () => {
  const mv = sim(level({
    movers: [door(400, { targetname: 'a' }), door(800, { targetname: 'b' })],
    triggers: [trig(0, { target: 'a', wait: '0' }), trig(200, { target: 'b' })],
  }));
  const [once, dflt] = mv.triggers.filter((x) => x.kind === 'multi');
  assert.equal(dflt.wait, 0.5);
  mv.tick(1000, [inTrig(0), inTrig(200)]);
  assert.equal(once.gone, true);
  assert.equal(dflt.next, 1500);
  assert.equal(st(mv, 0), MOVE_1TO2);
  // let door a get all the way back down, then touch the spent trigger again
  for (let t = 1016; t < 5000; t += 16) { mv.advance(t); mv.tick(t, []); }
  assert.equal(st(mv, 0), POS1);
  mv.tick(5000, [inTrig(0)]);
  assert.equal(st(mv, 0), POS1);
});

test('trigger_multiple: red-only / blue-only spawnflags, dead players and a trigger with nothing to fire', () => {
  const mv = sim(level({
    movers: [door(400, { targetname: 'r' }), door(800, { targetname: 'b' })],
    triggers: [trig(0, { target: 'r', spawnflags: '1' }), trig(200, { target: 'b', spawnflags: '2' }), trig(-200, {})],
  }));
  // the one with neither target nor targetname isn't built at all
  assert.equal(mv.triggers.filter((x) => x.kind === 'multi').length, 2);
  mv.tick(1000, [inTrig(0, {}), player([0, 0, 24.125], { team: 'blue' }), player([200, 0, 24.125], { team: 'red' })]);
  assert.equal(st(mv, 0), POS1);
  assert.equal(st(mv, 1), POS1);
  mv.tick(1001, [player([0, 0, 24.125], { team: 'red', dead: true }), player([200, 0, 24.125], { team: 'blue', dead: true })]);
  assert.equal(st(mv, 0), POS1);
  assert.equal(st(mv, 1), POS1);
  mv.tick(1002, [player([0, 0, 24.125], { team: 'red' }), player([200, 0, 24.125], { team: 'blue' })]);
  assert.equal(st(mv, 0), MOVE_1TO2);
  assert.equal(st(mv, 1), MOVE_1TO2);
});

test('trigger_multiple: random is clamped below wait (wait - one frame) and jitters the next time', () => {
  const mv = sim(level({ movers: [door(400, { targetname: 'd' })], triggers: [trig(0, { target: 'd', wait: '1', random: '5' })] }));
  const tr = mv.triggers.find((x) => x.kind === 'multi');
  assert.equal(tr.random, 0.95);
  withRandom(1, () => mv.tick(1000, [inTrig(0)])); // crandom = +1
  assert.equal(tr.next, 1000 + 1950);
  tr.next = 0;
  mv.state.get(0).st = POS1;
  withRandom(0, () => mv.tick(4000, [inTrig(0)])); // crandom = -1
  assert.ok(Math.abs(tr.next - (4000 + 50)) < 1e-9);
});

test('trigger_multiple with a targetname is fired by a chain (Use_Multi), bypassing its team flags', () => {
  const mv = sim(level({
    movers: [door(400, { targetname: 'd' }), ['button', [-400, -16, 32], [-392, 16, 64], { angle: '0', target: 'mt' }]],
    triggers: [{ min: [3000, 0, 0], max: [3010, 10, 10], targetname: 'mt', target: 'd', spawnflags: '1' }],
  }));
  // press the button; it reaches the end of its move and fires 'mt'
  mv.tick(1000, [player([-392 + 15 + 0.125, 0, 24.125], { team: 'blue' })]);
  assert.equal(st(mv, 1), MOVE_1TO2);
  for (let t = 1016; t < 1300; t += 16) { mv.advance(t); mv.tick(t, []); }
  assert.equal(st(mv, 1), POS2);
  // the blue presser's activator reaches the red-only trigger... and is refused
  assert.equal(st(mv, 0), POS1);
  // a chain with no activator (null) gets through
  mv.useTargets('mt', null, 2000);
  assert.equal(st(mv, 0), MOVE_1TO2);
});

// ------------------------------------------------------------ target chains

test('useTargets: nothing for no target; opens every mover with the name', () => {
  const mv = sim(level({ movers: [door(400, { targetname: 'x' }), door(800, { targetname: 'x' }), door(1200, { targetname: 'y' })] }));
  mv.useTargets(undefined, null, 1000);
  mv.useTargets('', null, 1000);
  assert.deepEqual(mv.takeEvents(), []);
  mv.useTargets('x', null, 1000);
  assert.deepEqual(mv.takeEvents().map((e) => e.i), [0, 1]);
  assert.equal(st(mv, 2), POS1);
});

test('target_relay: passes the use on; red-only / blue-only flags check the activator team', () => {
  const mv = sim(level({
    movers: [door(400, { targetname: 'any' }), door(800, { targetname: 'red' }), door(1200, { targetname: 'blue' })],
    links: [
      { classname: 'target_relay', targetname: 'r0', target: 'any' },
      { classname: 'target_relay', targetname: 'r1', target: 'red', spawnflags: '1' },
      { classname: 'target_relay', targetname: 'r2', target: 'blue', spawnflags: '2' },
    ],
  }));
  mv.useTargets('r0', null, 1000);
  assert.equal(st(mv, 0), MOVE_1TO2);
  mv.useTargets('r1', { team: 'blue' }, 1000);
  mv.useTargets('r2', { team: 'red' }, 1000);
  assert.equal(st(mv, 1), POS1);
  assert.equal(st(mv, 2), POS1);
  mv.useTargets('r1', { team: 'red' }, 1000);
  assert.equal(st(mv, 1), MOVE_1TO2);
  // no player behind the use (a chain from the world): Q3 only tests the team of a client
  mv.useTargets('r2', null, 1000);
  assert.equal(st(mv, 2), MOVE_1TO2);
});

test('target_relay RANDOM (spawnflags 4): uses one of its movers', () => {
  const map = level({
    movers: [door(400, { targetname: 'pick' }), door(800, { targetname: 'pick' })],
    links: [{ classname: 'target_relay', targetname: 'rr', target: 'pick', spawnflags: '4' }],
  });
  const a = sim(map);
  withRandom(0, () => a.useTargets('rr', null, 1000));
  assert.deepEqual([st(a, 0), st(a, 1)], [MOVE_1TO2, POS1]);
  const b = sim(map);
  withRandom(0.99, () => b.useTargets('rr', null, 1000));
  assert.deepEqual([st(b, 0), st(b, 1)], [POS1, MOVE_1TO2]);
  // nothing by that name: nothing happens
  const c = sim(level({ movers: [door(400)], links: [{ classname: 'target_relay', targetname: 'rr', target: 'nobody', spawnflags: '4' }] }));
  c.useTargets('rr', null, 1000);
  assert.deepEqual(c.takeEvents(), []);
});

// Q3's Use_target_relay RANDOM picks ONE entity (G_PickTarget) and uses only
// it, a relay or delay sharing the name included: not every entity by that name
test('target_relay RANDOM picking a link uses only that link, not the movers sharing its name', () => {
  const mv = sim(level({
    movers: [door(400, { targetname: 'pick' })],
    links: [
      { classname: 'target_relay', targetname: 'rr', target: 'pick', spawnflags: '4' },
      { classname: 'target_relay', targetname: 'pick', target: 'other' },
    ],
  }));
  // candidates: [door 0, the 'pick' relay]; 0.99 picks the relay
  withRandom(0.99, () => mv.useTargets('rr', null, 1000));
  assert.equal(st(mv, 0), POS1);
});

test('target_delay: fires its target `wait` seconds later, from tick, with the original activator', () => {
  const mv = sim(level({
    movers: [door(400, { targetname: 'late' }), ['button', [-400, -16, 32], [-392, 16, 64], { angle: '0', target: 'dl' }]],
    links: [
      { classname: 'target_delay', targetname: 'dl', target: 'late', wait: '2' },
      { classname: 'target_delay', targetname: 'dl2', target: 'late', wait: '2', random: '1' },
    ],
  }));
  const who = player([-392 + 15 + 0.125, 0, 24.125]);
  mv.tick(1000, [who]); // press the button: it moves for 100 ms (t0 1050)
  let t = 1000;
  for (t += 16; t <= 1160; t += 16) { mv.advance(t); mv.tick(t, []); }
  assert.equal(st(mv, 1), POS2);
  const fired = 1160; // the first frame at or after 1050 + 100
  assert.deepEqual(mv.delays.map((d) => d.at), [fired + 2000]);
  assert.equal(mv.delays[0].activator, who);
  for (; t < fired + 2000; t += 16) { mv.advance(t); mv.tick(t, []); }
  assert.equal(st(mv, 0), POS1);
  mv.advance(fired + 2000); mv.tick(fired + 2000, []);
  assert.equal(st(mv, 0), MOVE_1TO2);
  assert.equal(mv.state.get(0).activator, who);
  assert.deepEqual(mv.delays, []);
  // random: wait + random * crandom
  withRandom(1, () => mv.useTargets('dl2', null, 10000));
  withRandom(0, () => mv.useTargets('dl2', null, 10000));
  assert.deepEqual(mv.delays.map((d) => d.at), [13000, 11000]);
});

// Q3's SP_target_delay reads the "delay" key first (wait only when there is
// no delay key), and a wait of 0 becomes 1
test('target_delay: the "delay" key wins over wait, and a wait of 0 is 1 s', () => {
  const mv = sim(level({
    movers: [door(400, { targetname: 'a' }), door(800, { targetname: 'b' })],
    links: [
      { classname: 'target_delay', targetname: 'd3', target: 'a', delay: '3' },
      { classname: 'target_delay', targetname: 'd0', target: 'b', wait: '0' },
    ],
  }));
  mv.useTargets('d3', null, 1000);
  mv.useTargets('d0', null, 1000);
  assert.deepEqual(mv.delays.map((d) => d.at), [4000, 2000]);
  mv.tick(1000, []);
  assert.equal(st(mv, 1), POS1);
});

test('a mover keyed to another Rocket Arena arena ignores uses; a team is used through its master and every member fires its targets', () => {
  const mv = sim(level({
    arena: '1',
    movers: [
      door(400, { targetname: 'other', arena: '2' }),
      door(800, { team: 't', target: 'fromMaster' }), // master (first)
      ['door', [800, 64, 0], [816, 192, 128], { angle: '-1', team: 't', targetname: 'slave', target: 'fromSlave' }],
      door(1200, { targetname: 'fromMaster' }),
      door(1600, { targetname: 'fromSlave' }),
    ],
  }));
  mv.useTargets('other', null, 1000);
  assert.equal(st(mv, 0), POS1);
  assert.equal(mv.state.has(2), false); // only the master has state
  mv.useTargets('slave', null, 1000);
  assert.equal(st(mv, 1), MOVE_1TO2);
  // both doors share the master's pose
  mv.setTime(1200);
  assert.deepEqual(mv.offset(2), mv.offset(1));
  mv.tick(1050 + 300, []);
  assert.equal(st(mv, 1), POS2);
  assert.equal(st(mv, 3), MOVE_1TO2);
  assert.equal(st(mv, 4), MOVE_1TO2);
});

// ------------------------------------------------------------ blocked / damage

test('blocked: buttons hold for a frame without damage; nothing when not moving; damage() only uses shootable closed movers', () => {
  const mv = sim(level({ movers: [['button', [0, -16, 32], [8, 16, 64], { angle: '0' }], door(400, { targetname: 'locked' }), door(800, { health: '10' })] }));
  assert.equal(mv.blocked(0, 1000), 0); // at rest
  assert.equal(mv.blocked(99, 1000), 0); // no such mover
  mv.use(mv.byIndex.get(0), null, 1000);
  mv.takeEvents();
  assert.equal(mv.blocked(0, 1100), 0);
  assert.deepEqual(mv.takeEvents(), [{ type: 'mover', i: 0, st: MOVE_1TO2, t0: 1100 }]);
  mv.damage(1, null, 1000); // a targeted door without health: not shootable
  assert.equal(st(mv, 1), POS1);
  mv.damage(99, null, 1000);
  mv.damage(2, null, 1000);
  assert.equal(st(mv, 2), MOVE_1TO2);
  mv.damage(2, null, 1200); // already moving: ignored (not reversed)
  assert.equal(st(mv, 2), MOVE_1TO2);
});

// ------------------------------------------------------------ splash

test('splash: opens auto doors and shootable movers in range and in sight, nothing else', () => {
  const map = level({
    walls: [[[940, -200, 0], [950, 200, 300]]],
    movers: [
      door(200), // 0 auto
      door(600, { targetname: 'locked' }), // 1 needs a button
      door(1000, { targetname: 'shot', health: '5' }), // 2 shootable, behind the wall from x 900
      ['button', [1400, -16, 32], [1408, 16, 64], { angle: '0', health: '1' }], // 3 shootable button
      ['plat', [-300, -64, 0], [-172, 64, 16], { height: '128' }, [0, 0, -128]], // 4
    ],
  });
  // the edge of the radius: 100 units from x 100 to the door's face at 200
  let mv = sim(map);
  mv.splash([100, 0, 40], 100, null, 1000);
  assert.deepEqual(mv.takeEvents(), []);
  mv.splash([100, 0, 40], 100.01, { team: 'red' }, 1000);
  assert.deepEqual(mv.takeEvents(), [{ type: 'mover', i: 0, st: MOVE_1TO2, t0: 1050 }]);
  assert.deepEqual(mv.state.get(0).activator, { team: 'red' });
  // already moving: not used again
  mv.splash([100, 0, 40], 200, null, 1100);
  assert.deepEqual(mv.takeEvents(), []);

  mv = sim(map);
  mv.splash([560, 0, 40], 120, null, 1000); // the locked door
  mv.splash([-236, 0, 40], 120, null, 1000); // on the plat
  assert.deepEqual(mv.takeEvents(), []);
  // the wall hides the shootable door from x 900; from x 980 it's in sight
  mv.splash([900, 0, 40], 120, null, 1000);
  assert.deepEqual(mv.takeEvents(), []);
  mv.splash([980, 0, 40], 120, null, 1000);
  assert.deepEqual(mv.takeEvents().map((e) => e.i), [2]);
  mv.splash([1440, 0, 48], 64, null, 1000);
  assert.deepEqual(mv.takeEvents().map((e) => e.i), [3]);
});

test('splash: a door hidden at its centre is still reached through a corner point 15 units off', () => {
  // a pillar between the blast and the door's centre line only
  const map = level({ walls: [[[150, -4, 0], [160, 4, 300]]], movers: [door(200)] });
  const mv = sim(map);
  mv.splash([100, 0, 64], 150, null, 1000);
  assert.equal(st(mv, 0), MOVE_1TO2);
});

// ------------------------------------------------------------ riding / pushing

const PLAT = ['plat', [-300, -64, 0], [-172, 64, 16], { height: '128' }, [0, 0, -128]];

test('adjustRider: someone drawn standing on a plat as it was then is carried to where it is now', () => {
  const mv = sim(level({ movers: [PLAT] }));
  const d = mv.byIndex.get(0);
  assert.deepEqual(d.pos1, [0, 0, 0]);
  assert.deepEqual(d.pos2, [0, 0, 128]);
  mv.use(d, null, 1000); // rises 1050..1690
  mv.setTime(1370); // halfway: 64 up
  assert.deepEqual(mv.offset(0), [0, 0, 64]);
  const ride = (o, then) => { const p = [...o]; mv.adjustRider(p, then); return p; };
  // stood on its top (16) at 1050: up by 64
  assert.deepEqual(ride([-236, 10, 40], 1050), [-236, 10, 104]);
  // within 6 units of standing on it still counts; more doesn't
  assert.deepEqual(ride([-236, 0, 46], 1050), [-236, 0, 110]);
  assert.deepEqual(ride([-236, 0, 47], 1050), [-236, 0, 47]);
  // up to 15 units past its edge (the player box) counts
  assert.deepEqual(ride([-172 + 15, 0, 40], 1050), [-157, 0, 104]);
  assert.deepEqual(ride([-172 + 16, 0, 40], 1050), [-156, 0, 40]);
  // then = 1210 (32 up): on it there, up by the remaining 32
  assert.deepEqual(ride([-236, 0, 72], 1210), [-236, 0, 104]);
  // the plat hasn't moved since then: nothing
  assert.deepEqual(ride([-236, 0, 104], 1370), [-236, 0, 104]);
});

test('adjustRider: non-solid movers (bot / attract views with solidDoors false) carry nobody', () => {
  const map = level({ movers: [door(200)] });
  for (const [solidDoors, z] of [[true, 152 + 60], [false, 152]]) {
    const mv = sim(map, { solidDoors });
    mv.use(mv.byIndex.get(0), null, 1000); // up 120 over 300 ms
    mv.setTime(1200);
    const o = [208, 0, 152]; // on its top when it was shut
    mv.adjustRider(o, 1000);
    assert.equal(o[2], z);
  }
});

test('pushPlayer: a door sliding sideways shoves a player standing in its way, and is blocked against a wall', () => {
  // a 64-thick door sliding +x (angle 0) by 64 - 8 lip = 56 units, a wall at x 140
  const map = level({ walls: [[[140, -200, 0], [180, 200, 300]]], movers: [['door', [0, -64, 0], [64, 64, 128], { angle: '0', targetname: 'slide' }]] });
  const mv = sim(map);
  const d = mv.byIndex.get(0);
  assert.deepEqual(d.pos2, [56, 0, 0]);
  assert.equal(d.dur, 140);
  const ps = createPlayerState();
  ps.origin[0] = 64 + 15 + 0.5; ps.origin[1] = 0; ps.origin[2] = 24.125;
  ps.groundEntityNum = 0; // on something that isn't the door
  mv.use(d, null, 1000); // moves 1050..1190
  mv.advance(1050);
  assert.equal(mv.pushPlayer(ps), -1); // not moved yet: untouched
  assert.equal(ps.origin[0], 79.5);
  mv.advance(1100); // 20 units on, into them
  assert.equal(mv.pushPlayer(ps), -1);
  assert.ok(Math.abs(ps.origin[0] - (79.5 + 20)) < 1e-9, `pushed to ${ps.origin[0]}`);
  assert.equal(ps.groundEntityNum, ENTITYNUM_NONE); // shoved: off the ground
  // the rest of the way (36 more) would put them into the wall, and where
  // they are now the door overlaps them: it can't push them, they block it
  mv.advance(1190);
  assert.equal(mv.pushPlayer(ps), 0);
  assert.ok(Math.abs(ps.origin[0] - 99.5) < 1e-9); // left where they were
  // standing clear to the side, they're not touched at all
  const by = createPlayerState();
  by.origin[0] = 30; by.origin[1] = 200; by.origin[2] = 24.125;
  mv.advance(1050);
  assert.equal(mv.pushPlayer(by), -1);
  assert.deepEqual([...by.origin], [30, 200, 24.125]);
});

// ------------------------------------------------------------ rest views

// A level for the bots' 'nav' view: which doors open for someone walking up
const NAV = level({
  movers: [
    door(0), // 0 auto: open
    door(200, { targetname: 'byTouchButton' }), // 1 a touch button opens it: solid
    ['button', [400, -16, 32], [408, 16, 64], { angle: '0', target: 'byTouchButton' }], // 2
    door(600, { targetname: 'byTrigger' }), // 3 a trigger_multiple targets it: open
    door(800, { targetname: 'byChain' }), // 4 trigger -> relay -> delay -> door: open
    ['button', [1000, -16, 32], [1008, 16, 64], { angle: '0', targetname: 'trigButton', target: 'viaButton' }], // 5
    door(1200, { targetname: 'viaButton' }), // 6 trigger -> relay -> button 5 -> door: open
    door(1400, { team: 'pair', targetname: 'unreached' }), // 7 master of a team...
    ['door', [1400, 64, 0], [1416, 192, 128], { angle: '-1', team: 'pair', targetname: 'byTrigger' }], // 8 ...whose other half a trigger reaches: both open
    door(1600, { targetname: 'never' }), // 9 nothing reaches it: solid
    door(1800, { health: '10' }), // 10 shoot to open: solid
    PLAT, // 11
  ],
  triggers: [trig(-500, { target: 'byTrigger' }), trig(-700, { target: 'r1' }), trig(-900, { target: 'r2' }), trig(-1100, { targetname: 'onlyNamed' })],
  links: [
    { classname: 'target_relay', targetname: 'r1', target: 'dl' },
    { classname: 'target_delay', targetname: 'dl', target: 'byChain' },
    { classname: 'target_relay', targetname: 'r2', target: 'trigButton' },
  ],
});
const solidity = (w) => Object.fromEntries(w.movers.map((s) => [s.d.i, s.solid]));

test('restWorld nav (walkOpenDoors): doors that open for someone walking up are see-through, button doors stay solid', () => {
  const w = restWorld(NAV, new CollisionWorld(NAV.brushes), { doors: 'nav' });
  assert.deepEqual(solidity(w), {
    0: false, 1: true, 2: true, 3: false, 4: false, 5: true, 6: false, 7: false, 8: false, 9: true, 10: true, 11: true,
  });
  assert.equal(w.ridesPlats, true);
  // traces agree: walk through the auto door, not through the button door
  assert.equal(w.trace([-50, 0, 24.125], [70, 0, 24.125], PLAYER_MINS, PLAYER_MAXS).fraction, 1);
  assert.ok(w.trace([150, 0, 24.125], [270, 0, 24.125], PLAYER_MINS, PLAYER_MAXS).fraction < 1);
});

test('restWorld open (the attract mode): no door collides, plats and buttons do at rest; cached per base', () => {
  const base = new CollisionWorld(NAV.brushes);
  const w = restWorld(NAV, base);
  const s = solidity(w);
  for (const d of NAV.movers.keys()) assert.equal(s[d], NAV.movers[d].kind !== 'door', `mover ${d}`);
  assert.equal(w.ridesPlats, false);
  // the plat is down (its rest pose) and solid
  assert.deepEqual(w.movers.find((x) => x.d.i === 11).off, [0, 0, 0]);
  assert.ok(w.trace([-236, 0, 100], [-236, 0, 0], PLAYER_MINS, PLAYER_MAXS).endpos[2] > 39);
  // the same base and mode: the same view; a new base or the other mode: a new one
  assert.equal(restWorld(NAV, base), w);
  assert.equal(restWorld(NAV, base, { doors: 'open' }), w);
  const nav = restWorld(NAV, base, { doors: 'nav' });
  assert.notEqual(nav, w);
  assert.equal(restWorld(NAV, base, { doors: 'nav' }), nav);
  const base2 = new CollisionWorld(NAV.brushes);
  const w2 = restWorld(NAV, base2);
  assert.notEqual(w2, w);
  assert.equal(w2.base, base2);
});

test('restWorld: a map without gameplay movers is just the base world', () => {
  const map = level();
  const base = new CollisionWorld(map.brushes);
  assert.equal(restWorld(map, base), base);
  assert.equal(restWorld({ ...map, movers: [{ kind: 'rotate', brushes: [0, 1], min: [0, 0, 0], max: [1, 1, 1], keys: {} }] }, base, { doors: 'nav' }), base);
});

test('target loops: an entity never uses itself (G_UseTargets), and a relay cycle stops instead of overflowing the stack', () => {
  const mv = sim(level({
    movers: [door(400, { targetname: 'loop' })],
    links: [
      { classname: 'target_relay', targetname: 'self', target: 'self' },
      { classname: 'target_relay', targetname: 'a', target: 'b' },
      { classname: 'target_relay', targetname: 'b', target: 'a loop' },
      { classname: 'target_relay', targetname: 'b', target: 'loop' },
      { classname: 'target_relay', targetname: 'loop', target: 'a' },
      { classname: 'target_relay', targetname: 'rnd', target: 'rnd', spawnflags: '4' },
    ],
    triggers: [{ kind: 'multi', targetname: 'm', target: 'm', wait: 1, random: 0, spawnflags: 0, min: [0, 0, 0], max: [1, 1, 1] }],
  }));
  assert.doesNotThrow(() => mv.useTargets('self', null, 1000));
  assert.doesNotThrow(() => mv.useTargets('a', null, 1000));
  assert.notEqual(st(mv, 0), POS1, 'the door on the loop was used');
  assert.doesNotThrow(() => mv.useTargets('rnd', null, 1000));
  assert.doesNotThrow(() => mv.useTargets('m', null, 1000));
});
