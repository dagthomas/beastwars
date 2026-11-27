// Quake 3's hearing rules (client/audio-env.js): a sound past SOUND_RANGE,
// or from somewhere the listener can't see into (the PVS), isn't started.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SOUND_FULLVOLUME, SOUND_RANGE, inEarshot } from '../client/audio-env.js';

test('hearing range is Q3\'s: full volume to 80, silent past 1330', () => {
  assert.equal(SOUND_FULLVOLUME, 80);
  assert.equal(SOUND_RANGE, 1330);
  const L = [0, 0, 0];
  assert.ok(inEarshot(L, [1000, 0, 0]));
  assert.ok(inEarshot(L, [0, 1329, 0]));
  assert.ok(!inEarshot(L, [0, 0, 1331]));
  assert.ok(!inEarshot(L, [3000, 0, 0]));
});

test('a sound from outside the PVS is not heard, however close', () => {
  const audible = (p) => p[0] < 200; // (a wall at x = 200 the PVS can't see past)
  assert.ok(inEarshot([0, 0, 0], [150, 0, 0], audible));
  assert.ok(!inEarshot([0, 0, 0], [250, 0, 0], audible));
});
