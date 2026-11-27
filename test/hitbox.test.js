import './fixtures/arenas.js'; // (the 'savanna' and 'frost' test arenas)
import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../shared/room.js';
import { CollisionWorld } from '../shared/collision.js';
import { railTrace, radiusDamage } from '../shared/game.js';
import { PRESETS } from '../shared/appearance.js';
import { PLAYER_MINS, PLAYER_MAXS } from '../shared/pmove.js';
import {
  buildRig, newRig, rayRig, segmentBox, traceShot, bodySpot, aimPoint, sanitizeHitboxes,
  CAPSULES, RIG_STRIDE, PART, hitTops, hitTop, hitBox, CORPSE_MINS, CORPSE_MAXS,
} from '../shared/hitbox.js';

const Z = 24.125; // standing on the savanna floor
const EMPTY = new CollisionWorld([]);

function setup(extra = {}) {
  const room = new Room('TEST', { name: 't', map: 'savanna', fraglimit: 20, timelimit: 10, maxPlayers: 8, warmup: false, hitboxes: 'precise', ...extra }, () => {});
  clearInterval(room.timer);
  const mk = (id) => {
    const inbox = [];
    const c = { id, name: 'p' + id, appearance: {}, ws: { readyState: 1, send: (s) => inbox.push(JSON.parse(s)) }, send: (o) => inbox.push(o) };
    room.addPlayer(c);
    return { c, p: room.players.get(id), inbox };
  };
  const place = (pl, x, y = -300, extra2 = {}) => room.onMessage(pl.c, { type: 'st', n: pl.p.spawnCount, o: [x, y, Z], v: [0, 0, 0], a: [0, 180], fl: 0, gr: 1, w: pl.p.w, ...extra2 });
  const a = mk(1), b = mk(2);
  place(a, -200); room.onMessage(a.c, { type: 'st', n: a.p.spawnCount, o: [-200, -300, Z], v: [0, 0, 0], a: [0, 0], fl: 0, gr: 1, w: a.p.w });
  place(b, 0);
  const give = (pl, w, n = 10) => { pl.p.weapons.add(w); pl.p.ammo[w] = n; };
  return { room, a, b, mk, place, give };
}

// view angles [pitch (down +), yaw] from a's eye to a point
function aimFrom(o, target, vh = 26) {
  const dx = target[0] - o[0], dy = target[1] - o[1], dz = target[2] - (o[2] + vh);
  return [-Math.atan2(dz, Math.hypot(dx, dy)) * 180 / Math.PI, Math.atan2(dy, dx) * 180 / Math.PI];
}

test('every capsule fits inside the Q3 box, standing and crouched, in any pose', () => {
  const rig = newRig();
  const o = [123.4, -56.7, 89];
  let n = 0;
  for (const duck of [false, true]) for (const gr of [true, false]) {
    const top = duck ? 16 : 32;
    for (let yaw = 0; yaw < 360; yaw += 15) for (let pitch = -90; pitch <= 90; pitch += 15) {
      for (const v of [[0, 0, 0], [320, 0, 0], [0, -400, 270], [-200, 150, -600], [900, 900, 0]]) {
        buildRig({ o, a: [pitch, yaw], duck, gr, v }, rig);
        for (let i = 0; i < CAPSULES; i++) {
          const b = i * RIG_STRIDE, r = rig[b + 6];
          for (const e of [0, 3]) {
            const x = rig[b + e] - o[0], y = rig[b + e + 1] - o[1], z = rig[b + e + 2] - o[2];
            assert.ok(x - r >= -15 - 1e-9 && x + r <= 15 + 1e-9, `x ${x} r ${r} part ${i}`);
            assert.ok(y - r >= -15 - 1e-9 && y + r <= 15 + 1e-9, `y ${y} r ${r} part ${i}`);
            assert.ok(z - r >= -24 - 1e-9 && z + r <= top + 1e-9, `z ${z} r ${r} part ${i} duck ${duck}`);
          }
          n++;
        }
      }
    }
  }
  assert.ok(n > 10000);
});

test('the box is a true broad phase: a ray that hits a capsule always enters the box', () => {
  let seed = 7;
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
  const rig = newRig();
  let hits = 0;
  for (let k = 0; k < 4000; k++) {
    const duck = rnd() < 0.3;
    const pose = { o: [0, 0, 0], a: [rnd() * 180 - 90, rnd() * 360], duck, gr: rnd() < 0.7, v: [rnd() * 640 - 320, rnd() * 640 - 320, 0] };
    buildRig(pose, rig);
    const s = [rnd() * 200 - 100, rnd() * 200 - 100, rnd() * 200 - 100];
    const t = [rnd() * 40 - 20, rnd() * 40 - 20, rnd() * 60 - 26];
    const d = [t[0] - s[0], t[1] - s[1], t[2] - s[2]];
    const len = Math.hypot(...d) * 2;
    const e = [s[0] + d[0] * 2, s[1] + d[1] * 2, s[2] + d[2] * 2];
    const f = rayRig(rig, s[0], s[1], s[2], d[0] * 2 / len, d[1] * 2 / len, d[2] * 2 / len, len);
    if (f < 0) continue;
    hits++;
    const box = segmentBox(s, e, [-15, -15, -24], [15, 15, duck ? 16 : 32]);
    assert.ok(box >= 0 && box * len <= f + 1e-6, 'box entered no later than the capsule');
  }
  assert.ok(hits > 200, `enough hits to mean something (${hits})`);
});

test('bodySpot: where a box hit lands on the body (head, chest), never outside the box', () => {
  const pose = { o: [0, 0, 0], a: [0, 180], duck: false, gr: true, v: [0, 0, 0] };
  const body = { id: 5, min: [-15, -15, -24], max: [15, 15, 32], pose };
  const spot = (s, e) => {
    const tr = traceShot(EMPTY, s, e, [body], -1);
    assert.equal(tr.entityNum, 5, 'the box decides the hit');
    assert.ok(Math.abs(tr.endpos[0] + 15) < 0.2, 'the trace stops on the box');
    return bodySpot(body, s, e, tr.endpos);
  };
  const head = spot([-200, 0, 23], [200, 0, 23]);
  assert.equal(head.part, PART.head);
  assert.ok(head.exact && head.pos[0] > -15 && head.pos[0] < 0, 'on the head, inside the box');
  const chest = spot([-200, 0, 8], [200, 0, 8]);
  assert.equal(chest.part, PART.torso);
  assert.ok(chest.exact && chest.pos[0] > -15 && chest.pos[0] < 0);
  // over the shoulder, in the box's empty corner: still a hit, the blood on
  // the nearest point of the body
  const corner = spot([-200, 13, 30], [200, 13, 30]);
  assert.equal(corner.exact, false);
  assert.ok(corner.part >= 0);
  for (let k = 0; k < 3; k++) assert.ok(corner.pos[k] >= body.min[k] - 1e-6 && corner.pos[k] <= body.max[k] + 1e-6, 'inside the box');
  // a corpse (no pose): the box entry point
  const c = { id: 6, min: [-15, -15, -24], max: [15, 15, -8] };
  const cs = bodySpot(c, [-200, 0, -10], [200, 0, -10], [-15, 0, -10]);
  assert.deepEqual(cs.pos, [-15, 0, -10]);
});

test('the box decides hits: a box hit with a precise miss still damages and still bleeds', () => {
  for (const mode of ['precise', 'classic']) {
    const { room, a, b, give } = setup({ hitboxes: mode });
    give(a, 'rg');
    const hp = b.p.health;
    // between the legs: inside the box, no capsule there
    room.onMessage(a.c, { type: 'fire', w: 'rg', a: aimFrom(a.p.o, [0, -300, Z - 16]), o: a.p.o });
    assert.equal(b.p.health, hp - 100, `${mode}: the Q3 box stops it`);
    const pain = room.events.find((e) => e.type === 'pain');
    assert.ok(Array.isArray(pain.at), `${mode}: the pain event says where to bleed`);
    if (mode === 'classic') assert.ok(Math.abs(pain.at[0] + 15) < 0.2, 'classic blood: on the box surface');
    else {
      assert.ok(pain.at[0] > -14, `precise blood: on the body, not the box surface (${pain.at})`);
      assert.ok(pain.at[2] < -2 && pain.at[2] > -24, 'near the legs the shot went between');
    }
  }
});

test('the body never adds a hit: a shot past the box misses whatever the room setting', () => {
  let seed = 3;
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
  const box = { min: [-15, -15, -24], max: [15, 15, 32] };
  let miss = 0;
  for (let k = 0; k < 3000; k++) {
    const pose = { o: [0, 0, 0], a: [rnd() * 180 - 90, rnd() * 360], duck: false, gr: rnd() < 0.7, v: [rnd() * 640 - 320, rnd() * 640 - 320, 0] };
    const body = { id: 1, ...box, pose };
    const s = [rnd() * 400 - 200, rnd() * 400 - 200, rnd() * 400 - 200];
    const t = [rnd() * 60 - 30, rnd() * 60 - 30, rnd() * 80 - 34];
    const e = [s[0] + (t[0] - s[0]) * 2, s[1] + (t[1] - s[1]) * 2, s[2] + (t[2] - s[2]) * 2];
    const tr = traceShot(EMPTY, s, e, [body], -1);
    // (Q3's brush trace keeps an eighth of a unit off surfaces: compare with a
    // slightly bigger and a slightly smaller box)
    const grow = (d) => [box.min.map((v) => v - d), box.max.map((v) => v + d)];
    const [gmin, gmax] = grow(0.5), [smin, smax] = grow(-0.5);
    const inside = s.every((v, k) => v >= gmin[k] && v <= gmax[k]);
    if (inside) continue;
    if (tr.entityNum === 1) assert.ok(segmentBox(s, e, gmin, gmax) >= 0, 'a hit is in the box');
    else { assert.ok(segmentBox(s, e, smin, smax) < 0, 'a box hit is never dropped'); miss++; }
  }
  assert.ok(miss > 500);
});

test('lag compensation rewinds the box: a shot at where the shooter saw them hits, at where they are now misses', () => {
  const { room, a, b, give } = setup();
  give(a, 'rg', 10);
  const T = Math.floor(performance.now());
  const snap = (t, y) => ({ t, o: [0, y, Z], duck: false, top: 32, a: [0, 180], gr: true, v: [0, 0, 0] });
  // they were at y = -300 until T - 200, then moved 60 units aside
  const reset = () => { b.p.history = [snap(T - 400, -300), snap(T - 200, -300), snap(T - 150, -240), snap(T - 10, -240)]; b.p.o = [0, -240, Z]; a.p.fireBudget = {}; };
  const chest = aimFrom(a.p.o, [0, -300, Z + 8]);
  reset();
  let hp = b.p.health;
  room.onMessage(a.c, { type: 'fire', w: 'rg', a: chest, o: a.p.o, vt: T - 250 });
  assert.equal(b.p.health, hp - 100, 'rewound to what the shooter saw: a hit');
  reset();
  hp = b.p.health;
  room.onMessage(a.c, { type: 'fire', w: 'rg', a: chest, o: a.p.o, vt: T + 1000 });
  assert.equal(b.p.health, hp, 'now: they have moved on, a miss');
  // a 400 ms rewind (a 300 ms ping at the largest interpolation delay) is still honoured
  reset();
  b.p.history = [snap(T - 520, -300), snap(T - 380, -300), snap(T - 330, -240), snap(T - 10, -240)];
  hp = b.p.health;
  room.onMessage(a.c, { type: 'fire', w: 'rg', a: chest, o: a.p.o, vt: T - 420 });
  assert.equal(b.p.health, hp - 100, 'a long rewind is not cut short');
  // the history keeps the box height and the pose the blood needs
  room.onMessage(b.c, { type: 'st', n: b.p.spawnCount, o: [0, -300, Z], v: [10, 20, 30], a: [12, 90], fl: 1, gr: 0, w: b.p.w });
  const h = b.p.history[b.p.history.length - 1];
  assert.deepEqual([h.a, h.gr, h.v, h.duck, h.top], [[12, 90], false, [10, 20, 30], true, 16]);
});

test('rail multi-hit: boxes are hit nearest first, whatever order they are listed in', () => {
  const { room, a, mk, place } = setup();
  const far = mk(3), mid = mk(4);
  place(far, 200); place(mid, 100);
  const bodies = room.bodies(a.p.id);
  assert.deepEqual(bodies.filter((x) => x.pose).map((x) => x.id), [2, 3, 4]);
  const eye = [a.p.o[0], a.p.o[1], a.p.o[2] + 26];
  const rail = railTrace(room.world, [eye[0] + 14, eye[1], eye[2] - 6], [1, 0, 0], bodies, a.p.id);
  assert.deepEqual(rail.hits, [2, 4, 3]);
  assert.ok(rail.points[0][0] < rail.points[1][0] && rail.points[1][0] < rail.points[2][0]);
  rail.points.forEach((p, i) => assert.ok(Math.abs(p[0] - [-15, 85, 185][i]) < 0.2, 'each stops on its box'));
});

test('missile direct hits use the whole box in both modes: a rocket between the legs still hits', () => {
  const run = (mode, target) => {
    const { room, a, b, give } = setup({ hitboxes: mode });
    give(a, 'rl');
    room.onMessage(a.c, { type: 'fire', w: 'rl', a: aimFrom(a.p.o, target), o: a.p.o, cid: 1 });
    for (let i = 0; i < 100 && room.missiles.size; i++) {
      for (const m of room.missiles.values()) { m.born -= 25; m.lastT -= 25; m.tr.time -= 25; }
      for (const m of [...room.missiles.values()]) room.runMissile(m, Math.floor(performance.now()));
    }
    return { ex: room.events.find((e) => e.type === 'explode'), b };
  };
  const legs = [0, -300, Z - 16];
  assert.equal(run('precise', legs).ex.direct, 2, 'precise: the box takes it too');
  assert.equal(run('classic', legs).ex.direct, 2, 'classic: the box takes it');
  const chest = run('precise', [0, -300, Z + 8]);
  assert.equal(chest.ex.direct, 2, 'precise: the chest takes it');
});

test('headshot zone: x1.5 for hitscan shots entering the box\'s top fifth, only when the room turns it on', () => {
  const lg = (extra, target, app) => {
    const { room, a, b, give, place } = setup(extra);
    if (app) { b.p.appearance = app; place(b, 0); }
    give(a, 'lg', 50);
    const hp = b.p.health;
    room.onMessage(a.c, { type: 'fire', w: 'lg', a: aimFrom(a.p.o, target), o: a.p.o });
    const pain = room.events.find((e) => e.type === 'pain');
    return { dmg: hp - b.p.health, pain };
  };
  // the zone starts at 32 - 0.2 * 56 = 20.8 over the origin
  const head = [-2, -300, Z + 26], below = [0, -300, Z + 19], chest = [0, -300, Z + 8];
  assert.equal(lg({}, head).dmg, 8, 'off by default');
  const on = lg({ headshots: true }, head);
  assert.equal(on.dmg, 12, 'on: 8 x 1.5');
  assert.equal(on.pain.hs, 1);
  assert.ok(Array.isArray(on.pain.at) && on.pain.at[2] > 15, 'the pain event says where it hit (relative to the body)');
  assert.equal(lg({ headshots: true }, below).dmg, 8, 'just under the zone: no bonus');
  assert.equal(lg({ headshots: true }, chest).dmg, 8, 'chest: no bonus');
  assert.equal(lg({ headshots: true, hitboxes: 'classic' }, head).dmg, 12, 'the blood setting does not change it');
  // it never turns a hit into a miss: the corner over the shoulder (no capsule) is a headshot too
  assert.equal(lg({ headshots: true }, [-2, -287, Z + 30]).dmg, 12, 'the box\'s corner');
  // the zone follows the beast's box: a tall beast's chest height is not its head
  const tall = hitTops(TALL).stand;
  assert.equal(lg({ headshots: true }, [-2, -300, Z + 24], TALL).dmg, 8, `a tall beast (${tall}) is hit in the chest there`);
  assert.equal(lg({ headshots: true }, [-2, -300, Z + tall - 3], TALL).dmg, 12, 'and in the head near its top');
  // crouched: the zone drops with the box (16 - 0.2 * 40 = 8)
  const duck = (() => {
    const { room, a, b, give, place } = setup({ headshots: true });
    place(b, 0, -300, { fl: 1 });
    give(a, 'lg', 50);
    const hp = b.p.health;
    room.onMessage(a.c, { type: 'fire', w: 'lg', a: aimFrom(a.p.o, [-2, -300, Z + 12]), o: a.p.o });
    return hp - b.p.health;
  })();
  assert.equal(duck, 12, 'crouched head');
  // rockets are not hitscan: a direct hit on the head is the usual 100
  const { room, a, b, give } = setup({ headshots: true });
  give(a, 'rl');
  room.onMessage(a.c, { type: 'fire', w: 'rl', a: aimFrom(a.p.o, head), o: a.p.o, cid: 1 });
  for (let i = 0; i < 100 && room.missiles.size; i++) {
    for (const m of room.missiles.values()) { m.born -= 25; m.lastT -= 25; m.tr.time -= 25; }
    for (const m of [...room.missiles.values()]) room.runMissile(m, Math.floor(performance.now()));
  }
  assert.equal(room.events.find((e) => e.type === 'explode').direct, 2);
  assert.equal(125 - b.p.health, 100);
});

test('room settings: the blood setting (hitboxes) and headshots are sanitized, host-changeable and in the summary', () => {
  assert.equal(sanitizeHitboxes('classic'), 'classic');
  assert.equal(sanitizeHitboxes('precise'), 'precise');
  assert.equal(sanitizeHitboxes('box<script>'), 'precise');
  assert.equal(sanitizeHitboxes(undefined), 'precise', 'the default: blood on the body');
  const { room, a } = setup({ hitboxes: 'nonsense', headshots: 'yes' });
  assert.equal(room.settings.hitboxes, 'precise');
  assert.equal(room.settings.headshots, true);
  room.onMessage(a.c, { type: 'settings', hitboxes: 'classic', headshots: 0 });
  assert.equal(room.settings.hitboxes, 'classic');
  assert.equal(room.settings.headshots, false);
  const s = room.summary();
  assert.equal(s.hitboxes, 'classic');
  assert.equal(s.headshots, false);
});

test('bots aim at the middle of the chest, standing or crouched', () => {
  const rig = newRig();
  for (const duck of [false, true]) {
    const o = [10, 20, 30];
    buildRig({ o, a: [0, 0], duck, gr: true, v: [0, 0, 0] }, rig);
    const p = aimPoint(o, duck);
    const b = PART.torso * RIG_STRIDE;
    // distance from the aim point to the torso's axis is under its radius
    const ax = [rig[b], rig[b + 1], rig[b + 2]], bx = [rig[b + 3], rig[b + 4], rig[b + 5]];
    const d = [bx[0] - ax[0], bx[1] - ax[1], bx[2] - ax[2]];
    const h = Math.max(0, Math.min(1, ((p[0] - ax[0]) * d[0] + (p[1] - ax[1]) * d[1] + (p[2] - ax[2]) * d[2]) / (d[0] ** 2 + d[1] ** 2 + d[2] ** 2)));
    const dist = Math.hypot(p[0] - ax[0] - d[0] * h, p[1] - ax[1] - d[1] * h, p[2] - ax[2] - d[2] * h);
    assert.ok(dist < rig[b + 6] * 0.5, `aim point well inside the torso (duck ${duck}, ${dist})`);
  }
});

// ------------------------------------------------------------ the Q3 box, at the beast's height

const SHORT = { ...PRESETS.frog, legs: 'stubby', body: 'round', shape: { legs: -1, head: 0.6, neck: 0.5 } };
const TALL = { ...PRESETS.wolf, legs: 'long', body: 'bulky', shape: { legs: 1, head: 1.8, neck: 3 } };

test('the hitbox is Q3\'s: 30 x 30 from the feet, its top at the beast\'s height', () => {
  // movement keeps the exact Q3 box
  assert.deepEqual(PLAYER_MINS, [-15, -15, -24]);
  assert.deepEqual(PLAYER_MAXS, [15, 15, 32]);
  // a standard beast is exactly Q3: 32 standing, 16 crouched
  assert.deepEqual(hitTops(PRESETS.fox), { stand: 32, duck: 16 });
  assert.deepEqual(hitTops({}), { stand: 32, duck: 16 }, 'the default beast');
  for (const k of Object.keys(PRESETS)) {
    const t = hitTops(PRESETS[k]);
    assert.ok(t.stand >= 31 && t.stand <= 33, `${k} stands near Q3's 32 (${t.stand})`);
    assert.ok(t.duck >= 15.5 && t.duck <= 20, `${k} crouches near Q3's 16 (${t.duck})`);
  }
  // every mix is scaled to about the same height (shared/appearance.js
  // TARGET_H): even the shortest and tallest proportions stand near Q3's 32
  const s = hitTops(SHORT), l = hitTops(TALL);
  assert.ok(s.stand >= 29 && s.stand <= 35, `stubby legs, small head: about standard (${s.stand})`);
  assert.ok(l.stand > 32 && l.stand <= 38, `long legs, big head and neck: a little taller (${l.stand})`);
  assert.ok(s.duck < s.stand && l.duck < l.stand && l.duck <= 24 && s.duck >= 8);
  assert.equal(hitTop(TALL, true), l.duck);
  // deterministic: a copy (as the server gets it over the wire) gives the same numbers
  assert.deepEqual(hitTops(JSON.parse(JSON.stringify(TALL))), l);
  // the width never changes; dead bodies are Q3's flat box
  for (const a of [PRESETS.fox, SHORT, TALL]) for (const duck of [0, 1]) {
    const b = hitBox([100, 200, 300], hitTop(a, duck));
    assert.deepEqual([b.max[0] - b.min[0], b.max[1] - b.min[1], b.min[2]], [30, 30, 276]);
  }
  assert.deepEqual([CORPSE_MINS, CORPSE_MAXS], [[-15, -15, -24], [15, 15, -8]]);
});

test('the server tests each player\'s own box: standing, crouched, rewound', () => {
  const { room, a, b, place } = setup({ hitboxes: 'classic' });
  b.p.appearance = TALL;
  place(b, 0);
  let body = room.bodies(a.p.id).find((x) => x.id === 2);
  assert.deepEqual([body.min, body.max], [[-15, -315, Z - 24], [15, -285, Z + hitTops(TALL).stand]]);
  place(b, 0, -300, { fl: 1 });
  body = room.bodies(a.p.id).find((x) => x.id === 2);
  assert.equal(body.max[2], Z + hitTops(TALL).duck, 'crouched: lower');
  const h = b.p.history;
  assert.equal(h[h.length - 1].top, hitTops(TALL).duck, 'the history keeps the box height');
  // rewound to before the crouch: the standing box
  const T = 1000, s = hitTops(TALL);
  const snap = (t, duck) => ({ t, o: [0, -300, Z], duck, top: duck ? s.duck : s.stand, a: [0, 180], gr: true, v: [0, 0, 0] });
  b.p.history = [snap(T - 100, false), snap(T - 50, false), snap(T, true)];
  assert.equal(room.bodies(a.p.id, T - 70).find((x) => x.id === 2).max[2], Z + s.stand);
  assert.equal(room.bodies(a.p.id, T).find((x) => x.id === 2).max[2], Z + s.duck);
});

test('a shot over a standard beast\'s head misses; the same shot hits a taller mix', () => {
  for (const [app, hits] of [[PRESETS.fox, false], [TALL, true]]) {
    for (const mode of ['classic', 'precise']) { // (the same either way now)
      const { room, a, b, place, give } = setup({ hitboxes: mode });
      b.p.appearance = app;
      place(b, 0);
      give(a, 'rg');
      const hp = b.p.health;
      // just over a standard beast's box (its top at 32), under the tall one's
      const target = [0, -300, Z + 34.5];
      room.onMessage(a.c, { type: 'fire', w: 'rg', a: aimFrom(a.p.o, target), o: a.p.o });
      assert.equal(b.p.health < hp, hits, `${mode} ${app === TALL ? 'tall' : 'fox'}`);
    }
  }
});

test('splash measures to the nearest point of the box, like G_RadiusDamage', () => {
  // Q3: v = the distance to the box per axis (0 inside), points = damage * (1 - |v| / radius)
  const o = [0, 0, 0];
  const rStd = radiusDamage([0, 0, 32 + 50], o, [-15, -15, -24], [15, 15, 32], 100, 120);
  assert.equal(rStd.points, Math.floor(100 * (1 - 50 / 120)));
  const rCorner = radiusDamage([15 + 30, 15 + 40, 0], o, [-15, -15, -24], [15, 15, 32], 100, 120);
  assert.equal(rCorner.points, Math.floor(100 * (1 - 50 / 120)), 'to the nearest edge, not the origin');
  assert.equal(radiusDamage([0, 0, 10], o, [-15, -15, -24], [15, 15, 32], 100, 120).points, 100, 'inside: full damage');
  // in the room: an explosion over the head hurts a taller beast more (its box is nearer)
  const hurt = (app) => {
    const { room, a, b, place } = setup();
    b.p.appearance = app;
    place(b, 0);
    const hp = b.p.health;
    room.explodeMissile({ id: 99, kind: 'rocket', owner: a.p.id, tr: { delta: [0, 0, 0] } }, [0, -300, Z + 32 + 40], null, a.p, 'rl');
    return hp - b.p.health;
  };
  const std = hurt(PRESETS.fox), tall = hurt(TALL);
  assert.ok(std > 0 && tall > 0 && tall > std, `fox ${std}, tall ${tall}`);
});

test('precise capsules stretch with the box and stay inside it', () => {
  const rig = newRig();
  const o = [0, 0, 0];
  for (const app of [SHORT, TALL, PRESETS.fox]) for (const duck of [false, true]) {
    const top = hitTop(app, duck);
    for (let pitch = -90; pitch <= 90; pitch += 30) {
      buildRig({ o, a: [pitch, 37], duck, gr: true, v: [200, 0, 0], top }, rig);
      let hi = -Infinity;
      for (let i = 0; i < CAPSULES; i++) {
        const b = i * RIG_STRIDE, r = rig[b + 6];
        for (const e of [0, 3]) {
          assert.ok(rig[b + e + 2] - r >= -24 - 1e-9 && rig[b + e + 2] + r <= top + 1e-9, `inside (${top})`);
          hi = Math.max(hi, rig[b + e + 2] + r);
        }
      }
      if (pitch === 0) assert.ok(hi > top - 3, `the head reaches the top (${hi} of ${top})`);
    }
  }
});
