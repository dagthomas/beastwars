// Lag compensation, end to end: a target strafing at full speed, a shooter
// with a real ping, the snapshots it gets, the interpolation it draws with
// and the shot it sends, judged by the real Room. Unlagged's rule: a shot
// aimed at where the target was drawn must hit.
import './fixtures/arenas.js'; // (the 'savanna' and 'frost' test arenas)
import test from 'node:test';
import assert from 'node:assert/strict';
import { Room, MAX_REWIND } from '../shared/room.js';
import { sampleAt, EXTRAP_MS, renderDelay, OUTLIER_MS, SNAP_MARGIN } from '../shared/lagcomp.js';

const Z = 24.125;

function setup() {
  const room = new Room('LAG', { name: 't', map: 'savanna', fraglimit: 0, timelimit: 0, maxPlayers: 8, warmup: false }, () => {});
  clearInterval(room.timer);
  const mk = (id) => {
    const c = { id, name: 'p' + id, appearance: {}, ws: { readyState: 1, send() {} }, send() {} };
    room.addPlayer(c);
    return { c, p: room.players.get(id) };
  };
  return { room, a: mk(1), b: mk(2) };
}

// ADAD strafing along y: full speed (320) both ways, turning round every
// 0.4 s over ~0.1 s (Q3's ground acceleration), tabulated per millisecond
const CYCLE = 800;
const VEL = new Float64Array(CYCLE * 4), POS = new Float64Array(CYCLE * 4);
for (let i = 1; i < VEL.length; i++) {
  VEL[i] = 320 * Math.max(-1, Math.min(1, 3 * Math.sin((2 * Math.PI * i) / CYCLE)));
  POS[i] = POS[i - 1] + VEL[i] / 1000;
}
const strafe = (t) => { const i = ((Math.round(t) % VEL.length) + VEL.length) % VEL.length; return { y: POS[i] - 40, vy: VEL[i] }; };

let seed = 99;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };

// one shot; returns true if the server says it hit
// ping / targetPing: round trips (ms); frame: the shooter's frame time (ms)
// liveVt: the old client (vt = the time of the fire command, not of the drawn frame)
// cap: the old server's rewind cap (ms)
function shoot(room, a, b, { ping, targetPing, frame, liveVt = false, cap = MAX_REWIND, spread = 0 }) {
  const R = Math.floor(performance.now()); // the server receives the shot now
  const L = ping / 2, TL = targetPing / 2;
  const phase = rnd() * 4000 + 1e5;
  const truth = (t) => strafe(t + phase);
  // the target's states, every 15 ms, stamped with when they were sampled
  // (room.onState: client clock + the smallest transit = sample time)
  const hist = [];
  for (let t = R - 900 + Math.floor(rnd() * 15); t + TL <= R; t += 15) {
    const s = truth(t);
    hist.push({ t, o: [0, -300 + s.y, Z], v: [0, s.vy, 0], a: [0, 180], duck: false, top: 32, gr: true });
  }
  // the snapshots (every 32 ms: the newest state the server has) reach the shooter L later
  const fireAt = R - L; // the client sends the shot
  const delta = rnd() * frame; // since the last frame was drawn
  const drawnAt = fireAt - delta;
  const snaps = [];
  for (let s = R - 900 + Math.floor(rnd() * 32); s + L <= drawnAt; s += 32) {
    let last = null;
    for (const h of hist) if (h.t + TL <= s) last = h;
    if (last && (!snaps.length || snaps[snaps.length - 1].t < last.t)) snaps.push(last);
  }
  // the client's interpolation delay (game.js interpTarget): sample age + 36
  const D = Math.max(30, Math.min(250, TL + 16 + L + 36));
  const rt = drawnAt - D;
  const drawn = { o: [0, 0, 0], v: [0, 0, 0], a: [0, 0] };
  sampleAt(snaps, rt, drawn);
  // aim at the drawn chest from the shooter's eye
  const eye = [a.p.o[0], a.p.o[1], a.p.o[2] + 26];
  const tgt = [drawn.o[0], drawn.o[1] + (rnd() * 2 - 1) * spread, drawn.o[2] + 8];
  const dx = tgt[0] - eye[0], dy = tgt[1] - eye[1], dz = tgt[2] - eye[2];
  const ang = [-Math.atan2(dz, Math.hypot(dx, dy)) * 180 / Math.PI, Math.atan2(dy, dx) * 180 / Math.PI];
  let vt = Math.round(liveVt ? fireAt - D : rt);
  vt = Math.max(R - cap, vt);
  b.p.history = hist;
  b.p.o = [...hist[hist.length - 1].o];
  b.p.health = 500; b.p.armor = 0;
  a.p.fireBudget = {};
  a.p.weapons.add('rg'); a.p.ammo.rg = 10;
  room.onMessage(a.c, { type: 'fire', w: 'rg', a: ang, o: a.p.o, vt });
  return b.p.health < 500;
}

function rate(opts, n = 400) {
  const { room, a, b } = setup();
  room.onMessage(a.c, { type: 'st', n: a.p.spawnCount, o: [-200, -300, Z], v: [0, 0, 0], a: [0, 0], fl: 0, gr: 1, w: a.p.w });
  let hits = 0;
  for (let i = 0; i < n; i++) if (shoot(room, a, b, opts)) hits++;
  return hits / n;
}

test('a target strafing at 320 ups, the shooter at 150 ms: shots at the drawn chest hit', () => {
  for (const frame of [8, 16]) {
    const r = rate({ ping: 150, targetPing: 150, frame, spread: 13 }); // anywhere across the box
    assert.ok(r >= 0.99, `hit rate ${(r * 100).toFixed(1)}% at ${frame} ms frames`);
  }
});

test('high pings too: a 300 ms shooter at the largest interpolation delay is rewound in full', () => {
  assert.ok(MAX_REWIND >= 250 + 150, `the cap (${MAX_REWIND}) covers the delay plus the one-way trip`);
  // (before: the rewind was capped at 300 ms, and these hit 46% / 14%)
  for (const [ping, targetPing] of [[200, 200], [300, 200]]) {
    const r = rate({ ping, targetPing, frame: 16, spread: 13 });
    assert.ok(r >= 0.99, `${ping} / ${targetPing}: hit rate ${(r * 100).toFixed(1)}%`);
  }
});

test('sampleAt: Hermite between samples, the newest of equal stamps, a short extrapolation', () => {
  const s = [
    { t: 0, o: [0, 0, 0], v: [100, 0, 0], a: [0, 350] },
    { t: 100, o: [10, 0, 0], v: [100, 0, 0], a: [10, 10] },
    { t: 100, o: [12, 0, 0], v: [100, 0, 0], a: [10, 10] },
  ];
  const out = { o: [0, 0, 0], v: [0, 0, 0], a: [0, 0] };
  assert.equal(sampleAt(s, 50, out), s[2]);
  assert.ok(Math.abs(out.a[1] - 0) < 1e-9 || Math.abs(out.a[1] - 360) < 1e-9, 'yaw the short way round');
  sampleAt(s, 100 + EXTRAP_MS * 3, out);
  assert.ok(Math.abs(out.o[0] - (12 + 100 * EXTRAP_MS / 1000)) < 1e-9, 'extrapolates at most EXTRAP_MS');
  assert.equal(sampleAt([], 0, out), null);
});

test('render delay: one snapshot past the typical player, an outlier only up to OUTLIER_MS more', () => {
  assert.equal(renderDelay([]), 30);
  assert.equal(renderDelay([20]), 20 + SNAP_MARGIN); // a duel: the one opponent decides
  assert.equal(renderDelay([20, 25, 30]), 30 + SNAP_MARGIN);
  // one 200 ms player among 40 ms ones: not drawn 200 ms back for everyone
  assert.equal(renderDelay([40, 40, 40, 200]), 40 + OUTLIER_MS + SNAP_MARGIN);
  // everyone laggy: the delay follows, capped
  assert.equal(renderDelay([180, 190, 200]), 200 + SNAP_MARGIN);
  assert.equal(renderDelay([400, 400]), 250);
  assert.ok(OUTLIER_MS < EXTRAP_MS); // (what an outlier isn't covered for is extrapolated)
});
