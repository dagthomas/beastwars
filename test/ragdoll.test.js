// Ragdoll physics against real map collision: corpses must come to rest on
// the floor (never fall through it), whatever the push, and knees only ever
// bend forward.
import './fixtures/arenas.js'; // (the 'savanna' and 'frost' test arenas)
import test from 'node:test';
import assert from 'node:assert/strict';
import { Ragdolls } from '../client/render/ragdoll.js';
import { getMap } from '../shared/maps.js';
import { CollisionWorld } from '../shared/collision.js';

// the joints AnimalModel.ragdollRig() reports, standing at o facing +x
function body(o) {
  const j = (x, y, z) => [o[0] + x, o[1] + y, o[2] + z];
  return {
    head: j(0, 0, 36), neck: j(0, 0, 29), spine: j(0, 0, 12),
    shL: j(1, 8, 24), shR: j(1, -8, 24),
    elbowL: j(4, 9, 15), elbowR: j(4, -9, 15),
    handL: j(12, 4, 12), handR: j(10, -3, 12),
    hipL: j(0, 4.5, 2), hipR: j(0, -4.5, 2),
    kneeL: j(1.5, 4.5, -9), kneeR: j(1.5, -4.5, -9),
    ankleL: j(0, 4.5, -20), ankleR: j(0, -4.5, -20),
    toeL: j(5, 4.5, -20.5), toeR: j(5, -4.5, -20.5),
    tail0: j(-8, 0, 4), tail1: j(-12, 0, 6), tail2: j(-16, 0, 9), tail3: j(-19, 0, 13),
  };
}

// signed knee bend: > 0 when the knee is on the body's forward side
function kneeBend(R, d, s) {
  const P = d.P, i = d.idx;
  const [a, b, c] = [P[i['hip' + s]].x, P[i['knee' + s]].x, P[i['ankle' + s]].x];
  const { right } = R.axes(P, i);
  const line = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const ll = line[0] ** 2 + line[1] ** 2 + line[2] ** 2;
  const t = ((b[0] - a[0]) * line[0] + (b[1] - a[1]) * line[1] + (b[2] - a[2]) * line[2]) / ll;
  const o = [0, 1, 2].map((k) => b[k] - (a[k] + line[k] * t));
  const bend = [line[1] * right[2] - line[2] * right[1], line[2] * right[0] - line[0] * right[2], line[0] * right[1] - line[1] * right[0]];
  const bl = Math.hypot(...bend);
  const sgn = d.H.find((h) => h[1] === i['knee' + s])[3];
  return (o[0] * bend[0] + o[1] * bend[1] + o[2] * bend[2]) / bl * sgn;
}

for (const mapId of ['savanna', 'frost']) {
  test(`ragdolls settle on ${mapId}`, () => {
    const map = getMap(mapId);
    const world = new CollisionWorld(map.brushes);
    const R = new Ragdolls({ add() {}, remove() {} }, { world, mark() {}, blood() {} });
    const kicks = [[0, 0, 0], [350, 0, 250], [-900, 300, 600], [0, 0, 900], [-500, 0, 100]];
    for (const [i, kick] of kicks.entries()) {
      const o = map.spawns[i % map.spawns.length].origin;
      const joints = body(o);
      R.spawn({ root: { rotation: { z: 0 } }, ragdollRig: () => ({ joints, pieces: [] }) }, [0, 0, 0], kick);
    }
    for (const d of R.dolls) for (const s of ['L', 'R']) assert.ok(kneeBend(R, d, s) > 1, 'knees start bent forward');
    for (let i = 0; i < 60 * 8; i++) R.update(1 / 60);
    for (const d of R.dolls) {
      for (const p of d.P) {
        assert.ok(p.x.every(Number.isFinite), 'finite');
        assert.ok(p.x[2] > -200, `particle ${p.n} fell through the floor (z ${p.x[2].toFixed(0)})`);
      }
      for (const s of ['L', 'R']) assert.ok(kneeBend(R, d, s) > -1.5, `knee ${s} bent backwards (${kneeBend(R, d, s).toFixed(2)})`);
      assert.ok(d.asleep, 'came to rest');
    }
  });
}

// the proportion sliders (shared/appearance.js SHAPE) stretch the skeleton:
// long legs under a short body, stubby legs under a long one, long arms, a
// long neck. Joints are rescaled about the hips (legs) and the pelvis
// (everything above), with the whole figure kept inside the same height.
function stretched(o, { legs = 1, trunk = 1, arms = 1, neck = 1 }) {
  const j = body([0, 0, 0]);
  const hipZ = 2;
  const out = {};
  for (const [n, p] of Object.entries(j)) {
    let [x, y, z] = p;
    if (/^(knee|ankle|toe)/.test(n)) z = hipZ + (z - hipZ) * legs;
    else if (z > hipZ && !n.startsWith('tail')) z = hipZ + (z - hipZ) * trunk;
    if (/^(elbow|hand)/.test(n)) {
      const sh = j['sh' + n.slice(-1)];
      x = sh[0] + (x - sh[0]) * arms; y = sh[1] + (y - sh[1]) * arms; z = hipZ + (sh[2] - hipZ) * trunk + (p[2] - sh[2]) * arms;
    }
    if (n === 'head' || n === 'neck') z += (neck - 1) * 6;
    out[n] = [o[0] + x, o[1] + y, o[2] + z * 0.95];
  }
  return out;
}

test('ragdolls settle with stretched proportions', () => {
  const map = getMap('savanna');
  const world = new CollisionWorld(map.brushes);
  const R = new Ragdolls({ add() {}, remove() {} }, { world, mark() {}, blood() {} });
  const shapes = [{ legs: 1.55, trunk: 0.7 }, { legs: 0.45, trunk: 1.3 }, { arms: 1.6, neck: 3 }, { arms: 0.7, legs: 1.4, neck: 0.5 }];
  for (const [i, sh] of shapes.entries()) {
    const o = map.spawns[i % map.spawns.length].origin;
    R.spawn({ root: { rotation: { z: 0 } }, ragdollRig: () => ({ joints: stretched(o, sh), pieces: [] }) }, [0, 0, 0], [(i - 1.5) * 300, 150, 300]);
  }
  for (let i = 0; i < 60 * 8; i++) R.update(1 / 60);
  for (const d of R.dolls) {
    for (const p of d.P) {
      assert.ok(p.x.every(Number.isFinite), 'finite');
      assert.ok(p.x[2] > -200, `particle ${p.n} fell through the floor (z ${p.x[2].toFixed(0)})`);
    }
    assert.ok(d.asleep, 'came to rest');
  }
});
