// Environmental audio: where you hear a sound from changes how it sounds.
// The pure parts (no WebAudio) so they can be unit-tested:
//
//  occlusionAt / occlusionDepth / occlusionParams
//    A sound behind a wall is muffled (lowpass), quieter and more of it
//    reaches you as reverb. A ray from the ear to the source says whether
//    it's blocked; a reverse ray measures how much is in the way (a thin
//    wall vs a whole building), and two offset rays (over, beside) say
//    whether it only just clips a corner or a low wall (partly blocked).
//
//  ENV_RAYS / probeEnvironment / classifyEnvironment
//    A ring of rays around the listener (8 horizontal, 3 diagonals up,
//    1 straight up) measures the space: how far the walls are, how high the
//    ceiling, how much escapes to the sky. That picks a mix of three
//    reverbs (small room, hall, outdoors) and spots corridors (two close
//    opposite walls with the other axis long) for a flutter echo.
import { MASK_SHOT } from '../shared/collision.js';

export const ENV_RANGE = 2000; // rays reach this far (units)

// ---------------------------------------------------------------- occlusion

const SLOP = 24; // a hit this close to the source doesn't count (it's on a wall)
const LIFT = 8;  // sources at floor level: aim a little above it
const FAR = 2500; // beyond this, no over / beside checks

// How deeply the source is hidden from the ear: 0 in view, 0.35 partly
// blocked (a corner, a low wall), 0.6 .. 1 behind a wall (thicker = more).
// Returns { occ, traces } so the caller can count the work.
export function occlusionAt(world, ear, src) {
  const dx = src[0] - ear[0], dy = src[1] - ear[1], dz = src[2] + LIFT - ear[2];
  const d = Math.hypot(dx, dy, dz);
  if (d < 64) return { occ: 0, traces: 0 };
  const end = [src[0], src[1], src[2] + LIFT];
  const t1 = world.trace(ear, end, undefined, undefined, null, -1, MASK_SHOT);
  if (t1.startsolid || t1.allsolid) return { occ: 0, traces: 1 }; // ear in a wall (noclip): no idea
  if ((1 - t1.fraction) * d < SLOP) return { occ: 0, traces: 1 };
  // blocked: how much solid is between (the gap between the first hits
  // from each end), and does sound get around it (over or beside)?
  const t2 = world.trace(end, ear, undefined, undefined, null, -1, MASK_SHOT);
  const span = t2.startsolid ? d * (1 - t1.fraction) : Math.max(0, d * (1 - t1.fraction - t2.fraction));
  let traces = 2, partial = false;
  // far away, getting around an edge hardly matters: save the traces
  if (d > FAR) return { occ: occlusionDepth(false, span), traces };
  const up = [ear[0], ear[1], ear[2] + 40], upEnd = [end[0], end[1], end[2] + 48];
  const tu = world.trace(up, upEnd, undefined, undefined, null, -1, MASK_SHOT);
  traces++;
  if (!tu.startsolid && (1 - tu.fraction) * d < SLOP) partial = true;
  else {
    // beside: 40 units to the side of the line (horizontally)
    const h = Math.hypot(dx, dy) || 1, sx = -dy / h * 40, sy = dx / h * 40;
    const tl = world.trace([ear[0] + sx, ear[1] + sy, ear[2]], [end[0] + sx, end[1] + sy, end[2]], undefined, undefined, null, -1, MASK_SHOT);
    traces++;
    if (!tl.startsolid && (1 - tl.fraction) * d < SLOP) partial = true;
  }
  return { occ: occlusionDepth(partial, span), traces };
}

// blocked: partial (sound gets around the edge) or how many units of
// solid (and hidden rooms) the straight line passes through
export function occlusionDepth(partial, span) {
  if (partial) return 0.35;
  return Math.min(1, 0.6 + 0.4 * Math.max(0, span) / 400);
}

// What occlusion does to a sound: a lowpass cutoff (Hz), a gain on the dry
// sound and a multiplier on its reverb send. Never silent: the dry gain
// bottoms out at 0.4.
export function occlusionParams(occ) {
  if (!(occ > 0)) return { lp: 20000, gain: 1, wet: 1 };
  const k = Math.min(1, occ);
  return { lp: Math.round(1500 - 600 * k), gain: 0.4 + 0.2 * (1 - k), wet: 1 + 0.9 * k };
}

// Quake 3's hearing range: full volume out to 80 units, then a straight
// fade to silence at 1330 (SOUND_FULLVOLUME, SOUND_ATTENUATE 0.0008; the
// panners use this falloff). Past that a sound isn't started at all, nor
// one from a place the listener can't see into (`audible`: the map's PVS;
// Q3's server only sent you the events in yours).
export const SOUND_FULLVOLUME = 80;
export const SOUND_RANGE = SOUND_FULLVOLUME + 1 / 0.0008;
export function inEarshot(listener, pos, audible) {
  if (!listener) return true;
  if (Math.hypot(pos[0] - listener[0], pos[1] - listener[1], pos[2] - listener[2]) > SOUND_RANGE) return false;
  return !audible || audible(pos);
}

// Far sounds lose their highs in the air (as before) and send more to the
// reverb; occluded ones send more still. Near sounds stay clear.
export function airLowpass(dist) { return Math.max(1200, Math.min(20000, 20000 * Math.exp(-dist / 1600))); }
export function reverbSend(verb, dist, occ = 0) {
  return verb * (1 + Math.min(2, dist / 1200)) * occlusionParams(occ).wet;
}

// ---------------------------------------------------------------- environment

// ray directions: 0..7 a horizontal ring (i * 45 degrees, so i and i + 4
// are opposite and i + 2 is at right angles), 8 straight up, 9..11
// diagonals up (45 degrees, 120 apart)
export const ENV_RAYS = (() => {
  const r = [];
  for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; r.push([Math.cos(a), Math.sin(a), 0]); }
  r.push([0, 0, 1]);
  const s = Math.SQRT1_2;
  for (let i = 0; i < 3; i++) { const a = Math.PI / 6 + i * 2 * Math.PI / 3; r.push([Math.cos(a) * s, Math.sin(a) * s, s]); }
  return r;
})();

// Cast the rays from pos: [{ d, open }] (open: nothing within range, or an
// upward ray that ends on the sky, which in Q3 maps is a brush at the top
// of the world). Returns null when pos is inside a wall. from / to cast
// only some of the rays (the game spreads a probe over a few frames).
export function probeEnvironment(world, pos, out = [], from = 0, to = ENV_RAYS.length) {
  const top = world.root?.max?.[2] ?? Infinity;
  if (from === 0) out.length = 0;
  for (let i = from; i < to; i++) {
    const r = ENV_RAYS[i];
    const end = [pos[0] + r[0] * ENV_RANGE, pos[1] + r[1] * ENV_RANGE, pos[2] + r[2] * ENV_RANGE];
    const tr = world.trace(pos, end, undefined, undefined, null, -1, MASK_SHOT);
    if (tr.startsolid) return null;
    const d = tr.fraction * ENV_RANGE;
    const sky = r[2] > 0 && tr.fraction < 1 && tr.brush && tr.brush.max[2] >= top - 1;
    out.push({ d, open: tr.fraction >= 1 || !!sky });
  }
  return out;
}

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// ray weights for openness: the sky above counts most
const OPEN_W = [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 3, 1.5, 1.5, 1.5];

// From the 12 rays: how open (0 walled in .. 1 under the sky), how big
// (typical distance, units), how corridor-like (0..1) and how wide, and
// the reverb mix { room, hall, outdoor } (sums to 1), with a label.
export function classifyEnvironment(rays, range = ENV_RANGE) {
  if (!rays || rays.length < 12) return { open: 0, size: 600, corridor: 0, width: 0, mix: { room: 0, hall: 1, outdoor: 0 }, label: 'hall' };
  const h = [];
  for (let i = 0; i < 8; i++) h.push(rays[i].open ? range : Math.min(range, rays[i].d));
  let ow = 0, wsum = 0;
  for (let i = 0; i < 12; i++) { wsum += OPEN_W[i]; if (rays[i].open) ow += OPEN_W[i]; }
  const open = ow / wsum;
  const meanH = h.reduce((a, b) => a + b, 0) / 8;
  const ceil = rays[8].open ? range : Math.min(range, rays[8].d);
  const size = (2 * meanH + Math.min(ceil, 1500)) / 3;
  // corridor: two close opposite walls, the axis across them long
  let corridor = 0, width = 0;
  for (let i = 0; i < 4; i++) {
    const w = h[i] + h[i + 4], len = h[(i + 2) % 8] + h[(i + 6) % 8];
    const score = (1 - smooth(300, 560, w)) * smooth(2.5, 5, len / Math.max(1, w));
    if (score > corridor) { corridor = score; width = w; }
  }
  corridor *= 1 - smooth(0.2, 0.5, open); // roofless canyons aren't corridors
  const outdoor = smooth(0.2, 0.6, open);
  const big = smooth(250, 900, size) * (1 - corridor);
  const mix = { room: (1 - outdoor) * (1 - big), hall: (1 - outdoor) * big, outdoor };
  const label = corridor > 0.5 ? 'corridor'
    : mix.outdoor >= mix.room && mix.outdoor >= mix.hall ? 'outdoor'
      : mix.hall >= mix.room ? 'hall' : 'room';
  return { open, size, corridor, width, mix, label };
}

// the flutter echo between a corridor's walls: the round trip across it
// (Q3 units are about 3 cm), and how much of it to feed back
export function flutterFor(env) {
  const delay = Math.max(0.008, Math.min(0.05, (2 * (env.width || 200) * 0.03) / 343));
  return { delay, gain: 0.35 * env.corridor * (1 - env.mix.outdoor) };
}
