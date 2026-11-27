// The HUD match clock (client/clock.js): time left, WARMUP, SUDDEN DEATH.
import test from 'node:test';
import assert from 'node:assert/strict';
import { matchClock, SUDDEN_DEATH_GRACE_MS } from '../client/clock.js';

test('counts down to the time limit, red in the last 30 s', () => {
  assert.deepEqual(matchClock({ timelimit: 10, elapsedMs: 0, phase: 'match' }), { text: '10:00', low: false });
  assert.deepEqual(matchClock({ timelimit: 10, elapsedMs: 9.5 * 60000 + 1, phase: 'match' }), { text: '0:29', low: true });
});

test('counts up with no time limit, and says WARMUP before the match', () => {
  assert.equal(matchClock({ timelimit: 0, elapsedMs: 75000, phase: 'match' }).text, '1:15');
  assert.equal(matchClock({ timelimit: 0, elapsedMs: 1e9, phase: 'match', suddenDeath: true }).text, '16666:40');
  assert.equal(matchClock({ timelimit: 10, elapsedMs: 0, phase: 'warmup' }).text, 'WARMUP');
});

test('a tie at the time limit shows SUDDEN DEATH', () => {
  const c = matchClock({ timelimit: 5, elapsedMs: 5 * 60000 + 100, phase: 'match', suddenDeath: true });
  assert.equal(c.text, 'SUDDEN DEATH');
  assert.equal(c.low, true);
});

test('past the limit without the event (joined late): SUDDEN DEATH after the grace, 0:00 before it', () => {
  assert.equal(matchClock({ timelimit: 5, elapsedMs: 5 * 60000 + 100, phase: 'match' }).text, '0:00');
  assert.equal(matchClock({ timelimit: 5, elapsedMs: 5 * 60000 + SUDDEN_DEATH_GRACE_MS, phase: 'match' }).text, 'SUDDEN DEATH');
  assert.equal(matchClock({ timelimit: 5, elapsedMs: 5 * 60000 + SUDDEN_DEATH_GRACE_MS, phase: 'match', intermission: true }).text, '0:00');
});
