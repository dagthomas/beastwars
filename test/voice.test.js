// Voice chat: the room's forwarding rules (signalling and the relay
// fallback) and the relay's fallback codec.
import './fixtures/arenas.js'; // (the 'savanna' and 'frost' test arenas)
import test from 'node:test';
import assert from 'node:assert/strict';
import { Room, RTC_MAX_BYTES, RTC_BURST, VOICE_MAX_BYTES, VOICE_BURST } from '../shared/room.js';
import { mulawEncode, mulawDecode, Resampler, parseRelay } from '../client/voice-codec.js';

function setup(extra = {}) {
  const room = new Room('VOIC', { name: 't', map: 'savanna', fraglimit: 20, timelimit: 10, maxPlayers: 8, warmup: false, ...extra }, () => {});
  clearInterval(room.timer);
  const mk = (id) => {
    const inbox = [], bin = [];
    const c = {
      id, name: 'p' + id, appearance: {},
      ws: { readyState: 1, send: (s) => { if (typeof s === 'string') inbox.push(JSON.parse(s)); else bin.push(s); } },
      send: (o) => inbox.push(o),
    };
    room.addPlayer(c);
    const pl = { c, p: room.players.get(id), inbox, bin, of: (type) => inbox.filter((m) => m.type === type) };
    return pl;
  };
  return { room, mk };
}
const on = (room, pl) => room.onMessage(pl.c, { type: 'voice', on: true });

test('voice presence is broadcast and shows in player info', () => {
  const { room, mk } = setup();
  const a = mk(1), b = mk(2);
  on(room, a);
  assert.deepEqual(b.of('voice').at(-1), { type: 'voice', id: 1, on: true });
  assert.equal(room.playerInfo(a.p).vo, 1);
  assert.equal(room.playerInfo(b.p).vo, 0);
});

test('rtc signalling goes to the one target, only between voice users in the same room', () => {
  const { room, mk } = setup();
  const a = mk(1), b = mk(2), c = mk(3);
  // b hasn't turned voice on: nothing is forwarded
  on(room, a);
  room.onMessage(a.c, { type: 'rtc', to: 2, d: { t: 'offer', sdp: 'x' } });
  assert.equal(b.of('rtc').length, 0);
  on(room, b); on(room, c);
  room.onMessage(a.c, { type: 'rtc', to: 2, d: { t: 'offer', sdp: 'x' } });
  assert.deepEqual(b.of('rtc'), [{ type: 'rtc', from: 1, d: { t: 'offer', sdp: 'x' } }]);
  assert.equal(c.of('rtc').length, 0, 'only the target gets it');
  assert.equal(a.of('rtc').length, 0);
  // not to yourself, not to someone who isn't here, not a non-object payload
  room.onMessage(a.c, { type: 'rtc', to: 1, d: { t: 'x' } });
  room.onMessage(a.c, { type: 'rtc', to: 99, d: { t: 'x' } });
  room.onMessage(a.c, { type: 'rtc', to: 2, d: 'string' });
  room.onMessage(a.c, { type: 'rtc', to: 2, d: [1, 2] });
  assert.equal(b.of('rtc').length, 1);
  assert.equal(a.of('rtc').length, 0);
});

test('rtc: a player in another room is out of reach', () => {
  const r1 = setup(), r2 = setup();
  const a = r1.mk(1), b = r2.mk(2);
  on(r1.room, a); on(r2.room, b);
  r1.room.onMessage(a.c, { type: 'rtc', to: 2, d: { t: 'req' } });
  assert.equal(b.of('rtc').length, 0);
});

test('rtc: bots never take part, spectators only reach spectators', () => {
  const { room, mk } = setup();
  const a = mk(1), b = mk(2);
  on(room, a); on(room, b);
  room.addBot();
  const botId = [...room.bots.keys()][0];
  const bot = room.players.get(botId);
  room.onMessage(bot.client, { type: 'voice', on: true });
  assert.equal(bot.voice, false);
  room.onMessage(a.c, { type: 'rtc', to: botId, d: { t: 'req' } });
  b.p.team = 'spectator';
  room.onMessage(a.c, { type: 'rtc', to: 2, d: { t: 'req' } });
  assert.equal(b.of('rtc').length, 0);
  a.p.team = 'spectator';
  room.onMessage(a.c, { type: 'rtc', to: 2, d: { t: 'req' } });
  assert.equal(b.of('rtc').length, 1);
});

test('rtc: payloads over the size cap are dropped', () => {
  const { room, mk } = setup();
  const a = mk(1), b = mk(2);
  on(room, a); on(room, b);
  room.onMessage(a.c, { type: 'rtc', to: 2, d: { t: 'offer', sdp: 'x'.repeat(RTC_MAX_BYTES) } });
  assert.equal(b.of('rtc').length, 0);
  room.onMessage(a.c, { type: 'rtc', to: 2, d: { t: 'offer', sdp: 'x'.repeat(RTC_MAX_BYTES - 40) } });
  assert.equal(b.of('rtc').length, 1);
});

test('rtc: the per-player rate limit stops a flood', () => {
  const { room, mk } = setup();
  const a = mk(1), b = mk(2);
  on(room, a); on(room, b);
  for (let i = 0; i < 500; i++) room.onMessage(a.c, { type: 'rtc', to: 2, d: { t: 'ice', c: [] } });
  const got = b.of('rtc').length;
  assert.ok(got >= RTC_BURST - 5 && got <= RTC_BURST + 5, `forwarded ${got}`);
});

test('relay: voice goes only to players who asked for it, tagged with the speaker', () => {
  const { room, mk } = setup();
  const a = mk(1), b = mk(2), c = mk(3);
  on(room, a); on(room, b); on(room, c);
  const pkt = new Uint8Array([1, 2, 7, 0, 10, 20, 30]); // [1][mu-law][seq 7][payload]
  assert.equal(room.onVoice(a.c, pkt), 0, 'nobody asked yet');
  room.onMessage(b.c, { type: 'vrq', id: 1, on: true, opus: false });
  assert.deepEqual(a.of('vrq').at(-1), { type: 'vrq', from: 2, on: true, opus: false });
  assert.equal(room.onVoice(a.c, pkt), 1);
  assert.equal(c.bin.length, 0);
  const got = parseRelay(b.bin[0]);
  assert.equal(got.from, 1);
  assert.equal(got.codec, 2);
  assert.equal(got.seq, 7);
  assert.deepEqual([...got.data], [10, 20, 30]);
  // oversize and malformed packets are dropped
  assert.equal(room.onVoice(a.c, new Uint8Array(VOICE_MAX_BYTES + 1).fill(1)), 0);
  assert.equal(room.onVoice(a.c, new Uint8Array([9, 9, 9, 9])), 0);
  // b stops asking; a leaving voice clears everything
  room.onMessage(b.c, { type: 'vrq', id: 1, on: false });
  assert.equal(room.onVoice(a.c, pkt), 0);
  room.onMessage(b.c, { type: 'vrq', id: 1, on: true });
  room.onMessage(a.c, { type: 'voice', on: false });
  assert.equal(room.onVoice(a.c, pkt), 0);
});

test('relay: a listener who turned voice off, left, or is a spectator gets nothing', () => {
  const { room, mk } = setup();
  const a = mk(1), b = mk(2);
  on(room, a); on(room, b);
  room.onMessage(b.c, { type: 'vrq', id: 1, on: true });
  const pkt = new Uint8Array([1, 2, 0, 0, 1]);
  assert.equal(room.onVoice(a.c, pkt), 1);
  b.p.team = 'spectator';
  assert.equal(room.onVoice(a.c, pkt), 0);
  b.p.team = 'free';
  room.onMessage(b.c, { type: 'vrq', id: 1, on: true });
  room.onMessage(b.c, { type: 'voice', on: false });
  assert.equal(room.onVoice(a.c, pkt), 0);
  on(room, b);
  room.onMessage(b.c, { type: 'vrq', id: 1, on: true });
  room.removePlayer(b.c);
  assert.equal(room.onVoice(a.c, pkt), 0);
});

test('relay: a speaker is capped in bytes per second', () => {
  const { room, mk } = setup();
  const a = mk(1), b = mk(2);
  on(room, a); on(room, b);
  room.onMessage(b.c, { type: 'vrq', id: 1, on: true });
  const pkt = new Uint8Array(324).fill(1);
  let sent = 0;
  for (let i = 0; i < 200; i++) sent += room.onVoice(a.c, pkt);
  const cap = Math.ceil(VOICE_BURST / 324) + 2;
  assert.ok(sent > 0 && sent <= cap, `forwarded ${sent} of 200 (cap ${cap})`);
});

test('mu-law round trip stays within its quantisation error', () => {
  for (let i = -100; i <= 100; i++) {
    const s = i / 100;
    const back = mulawDecode(mulawEncode(s));
    assert.ok(Math.abs(back - s) <= Math.max(0.002, Math.abs(s) * 0.07), `${s} -> ${back}`);
  }
  assert.equal(mulawDecode(mulawEncode(0)), 0);
});

test('resampler: 48 kHz to 8 kHz keeps a tone and joins blocks', () => {
  const rs = new Resampler(48000, 8000);
  const out = [];
  for (let b = 0; b < 10; b++) {
    const x = new Float32Array(960);
    for (let i = 0; i < 960; i++) x[i] = Math.sin(2 * Math.PI * 440 * (b * 960 + i) / 48000);
    out.push(...rs.run(x));
  }
  assert.ok(Math.abs(out.length - 1600) <= 2, `${out.length} samples`);
  // compare with the ideal 8 kHz tone
  let err = 0;
  for (let i = 0; i < out.length; i++) err = Math.max(err, Math.abs(out[i] - Math.sin(2 * Math.PI * 440 * i / 8000)));
  assert.ok(err < 0.01, `max error ${err}`);
});
