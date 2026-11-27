// The trace's broadphase (shared/collision.js: the packed BVH, and long
// traces culled by the segment itself) changes how fast, never what: every
// trace gives what testing every brush gives.
import './fixtures/arenas.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { getMap } from '../shared/maps.js';
import { ARENAS } from './fixtures/arenas.js';
import { CollisionWorld, boxBrush, rampBrush, MASK_SHOT, MASK_PLAYERSOLID } from '../shared/collision.js';

let seed = 12345;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

function compare(world, brushes, n, span) {
  const shapes = [[undefined, undefined, MASK_SHOT], [[-15, -15, -24], [15, 15, 32], MASK_PLAYERSOLID], [[-4, -4, -4], [4, 4, 4], MASK_SHOT]];
  for (let i = 0; i < n; i++) {
    const s = [rnd() * span - span / 2, rnd() * span - span / 2, rnd() * 400 - 50];
    // short and long, axial and diagonal
    const len = i % 3 === 0 ? 16 : i % 3 === 1 ? 200 : span;
    const d = i % 7 === 0 ? [1, 0, 0] : [rnd() - 0.5, rnd() - 0.5, (rnd() - 0.5) * 0.5];
    const m = Math.hypot(...d);
    const e = [s[0] + d[0] / m * len, s[1] + d[1] / m * len, s[2] + d[2] / m * len];
    const [mins, maxs, mask] = shapes[i % shapes.length];
    const a = world.trace(s, e, mins, maxs, null, -1, mask);
    const b = world.traceBrushes(brushes, s, e, mins, maxs, mask);
    assert.equal(a.fraction, b.fraction, `trace ${i}: ${s} -> ${e}`);
    assert.equal(a.startsolid, b.startsolid);
    assert.equal(a.allsolid, b.allsolid);
    // (two brushes hit at the same fraction: either is right, the walk's order picks)
    if (a.fraction < 1 && a.brush !== b.brush) {
      assert.equal(world.traceBrushes([a.brush], s, e, mins, maxs, mask).fraction, a.fraction, `trace ${i}: a tie`);
    } else if (a.fraction < 1 && !a.allsolid) assert.deepEqual(a.normal, b.normal); // (in solid: the normal is whatever an earlier brush left)
  }
}

test('the test arenas: the tree gives what every brush gives', () => {
  for (const id of Object.keys(ARENAS)) {
    const map = getMap(id);
    const world = new CollisionWorld(map.brushes);
    compare(world, world.brushes, 3000, 3000);
  }
});

test('a field of small brushes and ramps, lines crossing it in every direction', () => {
  const brushes = [];
  for (let i = 0; i < 600; i++) {
    const x = rnd() * 4000 - 2000, y = rnd() * 4000 - 2000, z = rnd() * 300;
    const sx = 8 + rnd() * 120, sy = 8 + rnd() * 120, sz = 8 + rnd() * 120;
    brushes.push(i % 5 ? boxBrush([x, y, z], [x + sx, y + sy, z + sz]) : rampBrush([x, y, z], [x + sx, y + sy, z + sz], ['+x', '-x', '+y', '-y'][i % 4]));
  }
  const world = new CollisionWorld(brushes);
  compare(world, world.brushes, 6000, 4000);
});

test('point contents through the tree', () => {
  const world = new CollisionWorld([boxBrush([0, 0, 0], [10, 10, 10]), boxBrush([5, 5, 5], [20, 20, 20], { contents: 8 })]);
  assert.equal(world.pointContents([1, 1, 1]), 1);
  assert.equal(world.pointContents([7, 7, 7]), 9);
  assert.equal(world.pointContents([15, 15, 15]), 8);
  assert.equal(world.pointContents([30, 30, 30]), 0);
  assert.equal(new CollisionWorld([]).pointContents([0, 0, 0]), 0);
  assert.equal(new CollisionWorld([]).trace([0, 0, 0], [100, 0, 0]).fraction, 1);
});
