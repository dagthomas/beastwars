// The main thread's limits on what it relays to a room on a worker thread
// (server/relaylimit.js): the room's own per-player limits, applied before
// the postMessage, plus a cap on all frames. Legit play never hits them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RelayLimiter } from '../server/relaylimit.js';
import { CMD_BURST, CMD_RATE } from '../shared/room.js';
import { TAG_STATE } from '../shared/netcodec.js';

const st = JSON.stringify({ type: 'st', n: 1, o: [123.4, -567.8, 24.1], v: [320.5, -12.25, 0], a: [12.3, 178.9], fl: 0, gr: 1, w: 'rocket', lg: 0, tp: 0, ct: 123456789 });

test('a client at its fastest (states every 15 ms, machine gun fire, voice relay, chat) is never cut', () => {
  const lim = new RelayLimiter();
  let t = 0, cut = 0;
  for (let ms = 0; ms < 60000; ms++) {
    t = ms;
    if (ms % 15 === 0 && !lim.text(st, t)) cut++;
    if (ms % 100 === 0 && !lim.text(JSON.stringify({ type: 'fire', w: 'machinegun', o: [1, 2, 3], a: [1, 2], t: ms }), t)) cut++;
    if (ms % 20 === 0 && !lim.binary(new Uint8Array(160).fill(1), t)) cut++; // 20 ms voice frames (8 kB/s)
    if (ms % 15 === 7 && !lim.binary(new Uint8Array(60).fill(TAG_STATE), t)) cut++; // (a v2 client's binary states)
    if (ms % 2000 === 0 && !lim.text(JSON.stringify({ type: 'chat', text: 'gg' }), t)) cut++;
  }
  assert.equal(cut, 0);
});

test('commands the room broadcasts: cut past the room\'s own burst, at its rate after', () => {
  const lim = new RelayLimiter();
  const chat = JSON.stringify({ type: 'chat', text: 'spam' });
  let ok = 0;
  for (let i = 0; i < 100; i++) if (lim.text(chat, 1000)) ok++;
  assert.equal(ok, CMD_BURST);
  ok = 0;
  for (let ms = 1000; ms < 11000; ms += 10) if (lim.text(chat, ms)) ok++;
  assert.ok(ok <= 10 * CMD_RATE + 1, `${ok} chats in 10 s`);
  // (states still go through)
  assert.equal(lim.text(st, 11000), true);
});

test('the type is found wherever the client put it', () => {
  const lim = new RelayLimiter();
  const chat = '{"text":"x","type":"chat"}';
  let ok = 0;
  for (let i = 0; i < 50; i++) if (lim.text(chat, 0)) ok++;
  assert.equal(ok, CMD_BURST);
});

test('a flood of anything is cut: frames per second and bytes per second', () => {
  const lim = new RelayLimiter();
  let ok = 0;
  for (let i = 0; i < 5000; i++) if (lim.text(st, 0)) ok++;
  assert.ok(ok < 1000, `${ok} of 5000 states at once`);
  const big = new Uint8Array(16000).fill(TAG_STATE);
  const lim2 = new RelayLimiter();
  let bytes = 0;
  for (let ms = 0; ms < 10000; ms += 5) if (lim2.binary(big, ms)) bytes += big.length;
  assert.ok(bytes < 2e6, `${bytes} bytes in 10 s`);
});

test('voice: no more than the room relays (its byte bucket)', () => {
  const lim = new RelayLimiter();
  let bytes = 0;
  for (let ms = 0; ms < 10000; ms += 2) if (lim.binary(new Uint8Array(700).fill(1), ms)) bytes += 700;
  assert.ok(bytes < 130000, `${bytes} voice bytes in 10 s`);
});
