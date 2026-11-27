// Voice relay packets and the fallback codec (no browser APIs here, so the
// tests can run it in Node).
//
// When two players can't reach each other with WebRTC, their voice goes
// through the game server as binary WebSocket frames:
//   client -> server: [1][codec][seq u16 LE][payload]
//   server -> client: [1][speaker id u32 LE][codec][seq u16 LE][payload]
// Opus packets come from WebCodecs' AudioEncoder (20 ms each); without
// WebCodecs the payload is 40 ms of 8 kHz G.711 mu-law (320 bytes).

const PKT_VOICE = 1;
export const CODEC_OPUS = 1;
export const CODEC_MULAW = 2;
export const MULAW_RATE = 8000;
export const MULAW_FRAME = 320; // samples per packet: 40 ms at 8 kHz

// G.711 mu-law, one sample in [-1, 1] -> a byte
const BIAS = 0x84, CLIP = 32635;
export function mulawEncode(s) {
  let x = Math.round(Math.max(-1, Math.min(1, s)) * 32767);
  const sign = x < 0 ? 0x80 : 0;
  if (sign) x = -x;
  if (x > CLIP) x = CLIP;
  x += BIAS;
  let exp = 7;
  for (let mask = 0x4000; (x & mask) === 0 && exp > 0; exp--, mask >>= 1);
  const man = (x >> (exp + 3)) & 0x0f;
  return ~(sign | (exp << 4) | man) & 0xff;
}
export function mulawDecode(u) {
  u = ~u & 0xff;
  const sign = u & 0x80, exp = (u >> 4) & 7, man = u & 0x0f;
  const x = (((man << 3) + BIAS) << exp) - BIAS;
  return (sign ? -x : x) / 32768;
}
export function mulawEncodeInto(f32, out, at = 0) {
  for (let i = 0; i < f32.length; i++) out[at + i] = mulawEncode(f32[i]);
  return out;
}
export function mulawDecodeBlock(u8) {
  const out = new Float32Array(u8.length);
  for (let i = 0; i < u8.length; i++) out[i] = mulawDecode(u8[i]);
  return out;
}

// Streaming linear resampler (the capture runs at the AudioContext's rate:
// 48 or 44.1 kHz). Keeps its phase and last sample between blocks, so
// consecutive blocks join without clicks.
export class Resampler {
  constructor(from, to) { this.step = from / to; this.t = 0; this.last = 0; }
  run(x) {
    const out = new Float32Array(Math.ceil((x.length + 1) / this.step) + 1);
    let n = 0, t = this.t;
    while (t < x.length - 1) {
      const i = Math.floor(t);
      const a = i < 0 ? this.last : x[i];
      out[n++] = a + (x[i + 1] - a) * (t - i);
      t += this.step;
    }
    this.t = t - x.length;
    this.last = x[x.length - 1] ?? this.last;
    return out.subarray(0, n);
  }
}

// a relay packet from the server: who spoke, how it's coded, the payload
export function parseRelay(buf) {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (u.length < 9 || u[0] !== PKT_VOICE) return null;
  const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
  return { from: dv.getUint32(1, true), codec: u[5], seq: dv.getUint16(6, true), data: u.subarray(8) };
}
