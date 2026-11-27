// Drawing drops to FOCUS.bgFps while the window isn't focused (client/perf.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderDue, FOCUS } from '../client/perf.js';

// (renderDue keeps a schedule across calls: every measurement gets its own later second)
let base = 100000;
function drawsPerSecond(focused, cap, bgFps) {
  globalThis.document = { hasFocus: () => focused };
  FOCUS.bgFps = bgFps;
  let n = 0;
  base += 10000;
  for (let t = base; t < base + 1000; t += 1000 / 144) if (renderDue(t, cap)) n++; // a 144 Hz display, one second
  delete globalThis.document;
  return n;
}

test('unfocused window: drawing drops to the background rate', () => {
  assert.ok(Math.abs(drawsPerSecond(false, 0, 10) - 10) <= 3); // (frames land on the display's 144 Hz grid)
  assert.ok(Math.abs(drawsPerSecond(false, 125, 30) - 30) <= 3);
});

test('focused window, or no background limit: unchanged', () => {
  assert.ok(drawsPerSecond(true, 0, 10) >= 143);
  assert.ok(drawsPerSecond(false, 0, 0) >= 143);
});
