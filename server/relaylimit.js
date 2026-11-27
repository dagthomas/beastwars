// What the main thread relays to a room on a worker thread, limited per
// client before the postMessage (server/rooms.js). The room checks the same
// limits itself, but only after the frame has crossed to its thread: a
// flood still cost the main thread a copy per frame and the room's thread a
// parse. Here the room's own buckets (shared/room.js: commands it
// broadcasts, the host's settings, voice signalling, relayed voice bytes),
// and a cap on every frame and byte, far above what a client sends at its
// fastest (a state each 15 ms, its shots, voice frames, the odd command).

import { spend, CMD_LIMITED, CMD_BURST, CMD_RATE, SETTINGS_BURST, SETTINGS_RATE, RTC_BURST, RTC_RATE, VOICE_BURST, VOICE_RATE } from '../shared/room.js';
import { TAG_VOICE } from '../shared/netcodec.js';

const RELAY_BURST = 300, RELAY_RATE = 250;              // frames: burst, then per second (a client sends ~100/s at most)
const RELAY_BYTES_BURST = 128 * 1024, RELAY_BYTES_RATE = 96 * 1024; // bytes (a client sends ~30 kB/s at most)
const RTC_TYPES = new Set(['voice', 'rtc', 'vrq']);

const TYPE_AT_START = /^\{"type":"([A-Za-z_]{1,16})"/;
// the message's type, cheaply: a client puts it first; anything else is parsed
function typeOf(text) {
  const m = TYPE_AT_START.exec(text);
  if (m) return m[1];
  try { const msg = JSON.parse(text); return typeof msg?.type === 'string' ? msg.type : null; } catch { return null; }
}

export class RelayLimiter {
  constructor() {
    const t = -Infinity; // (full at the first frame)
    this.all = { v: RELAY_BURST, t };
    this.bytes = { v: RELAY_BYTES_BURST, t };
    this.cmd = { v: CMD_BURST, t };
    this.set = { v: SETTINGS_BURST, t };
    this.rtc = { v: RTC_BURST, t };
    this.voice = { v: VOICE_BURST, t };
  }

  // false: drop the frame
  frame(size, t) {
    return spend(this.all, 1, RELAY_BURST, RELAY_RATE, t) && spend(this.bytes, size, RELAY_BYTES_BURST, RELAY_BYTES_RATE, t);
  }

  // a text frame (JSON)
  text(text, t = Math.floor(performance.now())) {
    if (!this.frame(text.length, t)) return false;
    const type = typeOf(text);
    if (type == null) return false; // (the room would ignore it)
    if (CMD_LIMITED.has(type)) return spend(this.cmd, 1, CMD_BURST, CMD_RATE, t);
    if (type === 'settings') return spend(this.set, 1, SETTINGS_BURST, SETTINGS_RATE, t);
    if (RTC_TYPES.has(type)) return spend(this.rtc, 1, RTC_BURST, RTC_RATE, t);
    return true;
  }

  // a binary frame: a v2 client's state, or a relayed voice packet
  binary(u8, t = Math.floor(performance.now())) {
    if (!this.frame(u8.length, t)) return false;
    if (u8[0] === TAG_VOICE) return spend(this.voice, u8.length, VOICE_BURST, VOICE_RATE, t);
    return true;
  }
}
