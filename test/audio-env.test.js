// Environmental audio (client/audio-env.js): the ray-derived environment
// classifier and the occlusion traces / parameter mapping.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CollisionWorld, boxBrush } from '../shared/collision.js';
import {
  ENV_RAYS, ENV_RANGE, classifyEnvironment, probeEnvironment, flutterFor,
  occlusionAt, occlusionDepth, occlusionParams, reverbSend,
} from '../client/audio-env.js';

// 12 rays from horizontal distances (8, i * 45 degrees), the ceiling and
// the 3 upward diagonals; Infinity = escaped (open)
const rays = (h, up, diag = [up, up, up]) => [...h, up, ...diag].map((d) => (d === Infinity ? { d: ENV_RANGE, open: true } : { d, open: false }));
const ring = (a, b = a) => [a, b, a, b, a, b, a, b]; // a on the 0/90/180/270 axes, b on the diagonals

test('ray pattern: 8 horizontal (opposites 4 apart), up, 3 diagonals up', () => {
  assert.equal(ENV_RAYS.length, 12);
  for (let i = 0; i < 8; i++) {
    assert.equal(ENV_RAYS[i][2], 0);
    assert.ok(Math.abs(ENV_RAYS[i][0] + ENV_RAYS[(i + 4) % 8][0]) < 1e-9);
  }
  assert.deepEqual(ENV_RAYS[8], [0, 0, 1]);
  for (const r of ENV_RAYS) assert.ok(Math.abs(Math.hypot(...r) - 1) < 1e-9);
});

test('classifier: small room, hall, outdoors, corridor', () => {
  const small = classifyEnvironment(rays(ring(160, 220), 140));
  assert.equal(small.label, 'room');
  assert.ok(small.mix.room > 0.9, JSON.stringify(small.mix));

  const hall = classifyEnvironment(rays(ring(1200, 1500), 700));
  assert.equal(hall.label, 'hall');
  assert.ok(hall.mix.hall > 0.8);

  const outside = classifyEnvironment(rays(ring(900, Infinity), Infinity, [Infinity, Infinity, 600]));
  assert.equal(outside.label, 'outdoor');
  assert.ok(outside.mix.outdoor > 0.8 && outside.open > 0.65);

  // walls 80 units away on +-x, 1500 along +-y, a low ceiling
  const h = [80, 113, 1500, 113, 80, 113, 1500, 113];
  const cor = classifyEnvironment(rays(h, 128));
  assert.equal(cor.label, 'corridor');
  assert.ok(cor.corridor > 0.8 && cor.width === 160);
  assert.ok(cor.mix.room > 0.9, 'a corridor sounds tight');
  const fl = flutterFor(cor);
  assert.ok(fl.gain > 0.2 && fl.delay > 0.02 && fl.delay < 0.04, JSON.stringify(fl));
  // the same walls without a roof (a canyon): not a corridor
  const canyon = classifyEnvironment(rays(h, Infinity, [Infinity, Infinity, Infinity]));
  assert.ok(canyon.corridor < 0.1 && canyon.label === 'outdoor', JSON.stringify(canyon));
  // a square room is not a corridor
  assert.equal(classifyEnvironment(rays(ring(150), 128)).corridor, 0);
});

test('classifier: the mix always sums to 1 and moves smoothly with size', () => {
  let last = null;
  for (let d = 100; d <= 2000; d += 50) {
    const e = classifyEnvironment(rays(ring(d), Math.min(d, 800)));
    const s = e.mix.room + e.mix.hall + e.mix.outdoor;
    assert.ok(Math.abs(s - 1) < 1e-9);
    if (last) assert.ok(e.mix.hall >= last.mix.hall - 1e-9 && e.mix.hall - last.mix.hall < 0.25);
    last = e;
  }
  assert.equal(classifyEnvironment(null).mix.hall, 1); // no probe: the classic reverb
});

test('occlusion mapping: never silent, deeper = darker and more reverb', () => {
  assert.deepEqual(occlusionParams(0), { lp: 20000, gain: 1, wet: 1 });
  const part = occlusionParams(occlusionDepth(true, 999));
  const thin = occlusionParams(occlusionDepth(false, 8));
  const thick = occlusionParams(occlusionDepth(false, 2000));
  assert.ok(part.lp > thin.lp && thin.lp > thick.lp);
  assert.ok(part.gain > thin.gain && thin.gain > thick.gain);
  assert.ok(thick.gain >= 0.4 && thick.lp >= 900 && part.lp <= 1500);
  assert.ok(thick.wet > thin.wet && thin.wet > 1);
  assert.ok(reverbSend(0.3, 2000, 1) > reverbSend(0.3, 2000, 0));
  assert.ok(reverbSend(0.3, 2000) > reverbSend(0.3, 100));
});

// a 512 x 512 floor with a 16-thick wall across x = 0 (from y -100 to 100,
// up to z 80), and a room box around the origin elsewhere
function wallWorld() {
  return new CollisionWorld([
    boxBrush([-512, -512, -16], [512, 512, 0]),     // floor
    boxBrush([-8, -100, 0], [8, 100, 80]),           // a low wall
    boxBrush([-8, -600, 0], [8, -300, 400]),         // a tall wall further along y
    boxBrush([200, -600, 0], [600, -300, 400]),      // a thick block
  ]);
}

test('occlusion traces: clear, around a low wall, behind a wall, deep', () => {
  const w = wallWorld();
  assert.equal(occlusionAt(w, [-200, 0, 40], [-100, 50, 30]).occ, 0);   // same side
  // a low wall: the ray over it (40 up) is clear -> partial
  assert.equal(occlusionAt(w, [-200, 0, 40], [200, 0, 30]).occ, 0.35);
  // the tall wall, straight through its middle: fully blocked, thin
  const behind = occlusionAt(w, [-200, -450, 40], [100, -450, 40]);
  assert.ok(behind.occ >= 0.6 && behind.occ < 0.7, JSON.stringify(behind));
  // wall and thick block in the way: deeper
  const deep = occlusionAt(w, [-200, -450, 40], [800, -450, 40]);
  assert.ok(deep.occ > behind.occ, JSON.stringify(deep));
  assert.ok(deep.traces <= 4);
  // a source sitting on the far face of a wall (an explosion on it) is in view
  assert.equal(occlusionAt(w, [300, 0, 40], [9, 0, 40]).occ, 0);
});

test('probe: an enclosed box and an open field', () => {
  const box = new CollisionWorld([
    boxBrush([-200, -200, -16], [200, 200, 0]), boxBrush([-200, -200, 160], [200, 200, 176]),
    boxBrush([-216, -200, 0], [-200, 200, 160]), boxBrush([200, -200, 0], [216, 200, 160]),
    boxBrush([-200, -216, 0], [200, -200, 160]), boxBrush([-200, 200, 0], [200, 216, 160]),
    boxBrush([-5000, -5000, 3000], [5000, 5000, 3016]), // (a far "sky" so the box isn't the top)
  ]);
  const r = probeEnvironment(box, [0, 0, 60]);
  assert.equal(r.length, 12);
  assert.ok(r.every((x) => !x.open));
  assert.equal(classifyEnvironment(r).label, 'room');
  // open ground under a sky brush at the top of the world
  const field = new CollisionWorld([boxBrush([-4000, -4000, -16], [4000, 4000, 0]), boxBrush([-4000, -4000, 1200], [4000, 4000, 1216])]);
  const f = probeEnvironment(field, [0, 0, 60]);
  assert.ok(f[8].open, 'the ray up ends on the sky');
  assert.equal(classifyEnvironment(f).label, 'outdoor');
  assert.equal(probeEnvironment(box, [0, 0, 170]), null); // inside the ceiling
});
