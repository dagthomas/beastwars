import './fixtures/arenas.js'; // (the 'savanna' and 'frost' test arenas)
import test from 'node:test';
import assert from 'node:assert/strict';
import { CollisionWorld, boxBrush } from '../shared/collision.js';
import { Pmove, createPlayerState, createUserCmd } from '../shared/pmove.js';
import { Room } from '../shared/room.js';

const world = new CollisionWorld([boxBrush([-2000, -2000, -64], [2000, 2000, 0])]);
const box = (x, y, z = 24.125) => ({ id: 7, min: [x - 15, y - 15, z - 24], max: [x + 15, y + 15, z + 32] });

function runInto(bodies, from = 0) {
  const ps = createPlayerState();
  ps.origin[0] = from;
  ps.origin[2] = 24.125;
  const cmd = createUserCmd();
  cmd.forwardmove = 127;
  let t = 0;
  for (let i = 0; i < 125; i++) { t += 8; cmd.serverTime = t; Pmove({ ps, cmd, world, bodies }); } // 1 s
  return ps.origin[0];
}

test('players block each other: running into a beast stops at its box', () => {
  assert.ok(runInto(null) > 250, 'free run');
  const x = runInto([box(100, 0)]);
  assert.ok(x <= 100 - 30 + 0.5 && x > 50, `stopped against it (${x.toFixed(1)})`);
});

test('a player overlapping another (a spawn, a teleport) walks out instead of sticking', () => {
  const x = runInto([box(10, 0)], 0);
  assert.ok(x > 250, `walked out (${x.toFixed(1)})`);
});

test('the dead drop their powerups with the time they had left', () => {
  const room = new Room('PWD', { name: 't', map: 'savanna', fraglimit: 0, timelimit: 0, maxPlayers: 8, warmup: false }, () => {});
  clearInterval(room.timer);
  const mk = (id) => {
    const c = { id, name: 'p' + id, appearance: {}, ws: { readyState: 1, send() {} }, send() {} };
    room.addPlayer(c);
    return room.players.get(id);
  };
  const a = mk(1), b = mk(2);
  const t = Math.floor(performance.now()); // (the room's clock)
  a.powerups = { quad: t + 12500 }; // (whole seconds left go with it, as Q3's drop->count: 12)
  room.kill(a, b, 'rl');
  const drop = [...room.drops.values()].find((d) => d.pw === 'quad');
  assert.ok(drop, 'the quad was dropped');
  assert.equal(drop.left, 12000, 'with its time left');
  assert.equal(Object.keys(a.powerups).length, 0, 'the dead lose it');
  // b walks onto it
  b.o = [...drop.keys[drop.keys.length - 1].slice(1)];
  room.checkDrops(drop.t0 + 5000);
  assert.ok(b.powerups.quad > drop.t0 + 5000 + 11000, 'the taker gets the time it had left');
  assert.ok(!room.drops.has(drop.id), 'and it is gone');
});
