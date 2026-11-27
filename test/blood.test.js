// Blood tuning (client/render/bloodmath.js): damage -> spray size and count,
// wound duration and decay, healing, the Blood setting and the self tint.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SPRAY_MIN, WOUND_MIN, bloodLevel, sprayParams, woundDuration, woundIntensity,
  dripRate, squirtGap, healedRemaining, selfTint,
} from '../client/render/bloodmath.js';

test('the Blood setting: full by default, reduced, off', () => {
  assert.equal(bloodLevel(undefined), 2);
  assert.equal(bloodLevel('full'), 2);
  assert.equal(bloodLevel('reduced'), 1);
  assert.equal(bloodLevel('off'), 0);
});

test('spray: nothing under the threshold, more and bigger with damage', () => {
  assert.equal(sprayParams(7).count, 0); // a machine-gun bullet
  assert.equal(sprayParams(SPRAY_MIN - 1).count, 0);
  const small = sprayParams(SPRAY_MIN), rail = sprayParams(100), huge = sprayParams(300);
  assert.ok(small.count >= 3 && small.count < rail.count);
  assert.ok(small.size < rail.size && small.speed < rail.speed);
  assert.deepEqual(huge, rail); // capped at 100
  for (const d of [15, 40, 100]) {
    const s = sprayParams(d);
    assert.ok(s.life >= 0.6 && s.life <= 1.2, 'gone within 0.6 .. 1.2 s');
  }
  assert.ok(sprayParams(100, 1).count < rail.count); // reduced
  assert.equal(sprayParams(100, 0).count, 0); // off
});

test('wounds: 1.5 s at 25 damage up to 6 s at 100+, none below', () => {
  assert.equal(woundDuration(WOUND_MIN - 1), 0);
  assert.equal(woundDuration(25), 1.5);
  assert.equal(woundDuration(100), 6);
  assert.equal(woundDuration(250), 6);
  let prev = 0;
  for (let d = 25; d <= 100; d += 5) { const t = woundDuration(d); assert.ok(t >= prev); prev = t; }
  // the bleeding fades out over the duration
  assert.equal(woundIntensity(0, 4), 1);
  assert.ok(woundIntensity(2, 4) < 1 && woundIntensity(2, 4) > 0);
  assert.equal(woundIntensity(4, 4), 0);
  assert.ok(dripRate(100) > dripRate(25));
  assert.ok(squirtGap(100) < squirtGap(25));
});

test('healing shortens wounds; a big heal ends them', () => {
  assert.ok(Math.abs(healedRemaining(5, 25) - 2) < 1e-9);
  assert.equal(healedRemaining(1, 25), 0);
  assert.equal(healedRemaining(6, 50), 0);
  assert.equal(healedRemaining(6, 100), 0);
});

test('self tint pulses, or holds steady and faint with reduced flashing', () => {
  assert.equal(selfTint(0, 1, false), 0);
  const seen = new Set();
  for (let t = 0; t < 1; t += 0.02) seen.add(selfTint(1, t, false).toFixed(2));
  assert.ok(seen.size > 5, 'pulses');
  const a = selfTint(1, 0.1, true), b = selfTint(1, 0.5, true);
  assert.equal(a, b);
  assert.ok(a > 0 && a <= 0.12, 'faint');
});
