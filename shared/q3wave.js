// Quake 3's shader waveforms (tr_shade_calc.c EvalWaveForm), shared by the
// map converter (server/bsp.js: which lamps really pulse) and the client
// (render/fx-world.js: every animated surface, halo, shaft and lamp light).
//   value = base + table(phase + time * freq) * amp
// The tables run over one period [0, 1): sin, triangle and square swing
// -1..1, sawtooth 0..1, inversesawtooth 1..0. noise is Q3's smooth random
// (R_NoiseGet4f), -1..1, sampled at (time + phase) * freq.
//
// Ported from the Quake III Arena source code, Copyright (C) 1999-2005 Id
// Software, Inc., and changed for Beastwars. GPL-2.0-or-later: see LICENSE
// and NOTICE.md.

export const WAVE_FUNCS = ['sin', 'triangle', 'square', 'sawtooth', 'inversesawtooth', 'noise'];

function hash1(i) {
  let h = Math.imul(i ^ 0x27d4eb2d, 0x165667b1);
  h ^= h >>> 15; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13;
  return ((h >>> 0) / 4294967295) * 2 - 1;
}

// smooth 1D value noise, -1..1
function noise1(x) {
  const i = Math.floor(x), f = x - i;
  const u = f * f * (3 - 2 * f);
  return hash1(i) * (1 - u) + hash1(i + 1) * u;
}

function waveTable(func, x) {
  const f = x - Math.floor(x);
  switch (func) {
    case 'sin': return Math.sin(f * Math.PI * 2);
    case 'triangle': return f < 0.25 ? f * 4 : f < 0.75 ? 2 - f * 4 : f * 4 - 4;
    case 'square': return f < 0.5 ? 1 : -1;
    case 'sawtooth': return f;
    case 'inversesawtooth': return 1 - f;
    default: return 0;
  }
}

// w: { func, base, amp, phase, freq }
export function evalWave(w, t) {
  if (w.func === 'noise') return w.base + noise1((t + w.phase) * w.freq) * w.amp;
  return w.base + waveTable(w.func, w.phase + t * w.freq) * w.amp;
}

// rgbGen / alphaGen clamp the result to 0..1
export const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
