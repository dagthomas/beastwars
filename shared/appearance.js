// Character customization: a beast is a combination of parts + colors +
// painted textures, fine-tuned by a sculpt (shared/sculpt.js) and dressed in
// accessories (shared/accessories.js). Shared so the server can validate
// what clients send.

import { sanitizeSculpt, randomSculpt } from './sculpt.js';
import { sanitizeAcc } from './accessories.js';

export const PARTS = {
  head: ['fox', 'wolf', 'bear', 'rabbit', 'cat', 'boar', 'frog', 'panda', 'croc', 'owl', 'fish', 'hawk', 'deer'],
  ears: ['pointy', 'round', 'long', 'small', 'horns', 'antlers', 'tufts', 'fins', 'crest', 'none'],
  body: ['slim', 'normal', 'bulky', 'round'],
  legs: ['normal', 'stubby', 'long', 'hooves', 'talons'],
  tail: ['bushy', 'long', 'stub', 'pom', 'thin', 'lizard', 'feathers', 'fishtail', 'none'],
  pattern: ['plain', 'stripes', 'spots', 'patches', 'belly', 'chevrons'],
  eyes: ['normal', 'angry', 'sleepy', 'big', 'dots', 'visor'],
  face: ['none', 'mask', 'warpaint', 'scar', 'blush', 'patches', 'skull'],
};

export const PART_LABELS = {
  head: 'Head', ears: 'Ears', body: 'Body', legs: 'Legs', tail: 'Tail',
  pattern: 'Fur pattern', eyes: 'Eyes', face: 'Face paint',
};

export const PRESETS = {
  fox: { head: 'fox', ears: 'pointy', body: 'slim', legs: 'normal', tail: 'bushy', pattern: 'belly', eyes: 'normal', face: 'none', fur: 0xe8742a, belly: 0xfff1e0, accent: 0x2b1d14 },
  wolf: { head: 'wolf', ears: 'pointy', body: 'normal', legs: 'long', tail: 'bushy', pattern: 'belly', eyes: 'angry', face: 'scar', fur: 0x8a8f99, belly: 0xdfe3e8, accent: 0x33363d },
  bear: { head: 'bear', ears: 'round', body: 'bulky', legs: 'stubby', tail: 'stub', pattern: 'belly', eyes: 'dots', face: 'none', fur: 0x7a4a2a, belly: 0xc49a6c, accent: 0x2a1a10 },
  rabbit: { head: 'rabbit', ears: 'long', body: 'slim', legs: 'long', tail: 'pom', pattern: 'plain', eyes: 'big', face: 'blush', fur: 0xf3eee6, belly: 0xffffff, accent: 0xf2a0b0 },
  tiger: { head: 'cat', ears: 'round', body: 'normal', legs: 'normal', tail: 'long', pattern: 'stripes', eyes: 'angry', face: 'none', fur: 0xf28c28, belly: 0xfff4e6, accent: 0x1a1410 },
  boar: { head: 'boar', ears: 'small', body: 'round', legs: 'hooves', tail: 'thin', pattern: 'plain', eyes: 'sleepy', face: 'warpaint', fur: 0x5b4636, belly: 0x8d735c, accent: 0xe8e0c8 },
  frog: { head: 'frog', ears: 'none', body: 'round', legs: 'stubby', tail: 'none', pattern: 'spots', eyes: 'big', face: 'none', fur: 0x5fae3c, belly: 0xd8ecb0, accent: 0x1e3a14 },
  panda: { head: 'panda', ears: 'round', body: 'bulky', legs: 'stubby', tail: 'stub', pattern: 'patches', eyes: 'dots', face: 'patches', fur: 0xf5f5f0, belly: 0xffffff, accent: 0x1c1c1c },
  croc: { head: 'croc', ears: 'none', body: 'bulky', legs: 'stubby', tail: 'lizard', pattern: 'chevrons', eyes: 'angry', face: 'none', fur: 0x4d7a3a, belly: 0xd8d0a0, accent: 0x2c4a22 },
  owl: { head: 'owl', ears: 'tufts', body: 'round', legs: 'long', tail: 'feathers', pattern: 'chevrons', eyes: 'big', face: 'mask', fur: 0x9a7650, belly: 0xefe0c4, accent: 0x4a3420 },
  stag: { head: 'deer', ears: 'antlers', body: 'slim', legs: 'hooves', tail: 'stub', pattern: 'belly', eyes: 'normal', face: 'none', fur: 0xa0683a, belly: 0xf0e2c8, accent: 0x3a2414 },
  fish: { head: 'fish', ears: 'fins', body: 'normal', legs: 'normal', tail: 'fishtail', pattern: 'belly', eyes: 'big', face: 'none', fur: 0x2f7fc0, belly: 0xeaf2ee, accent: 0xff9a2a, shape: { head: 1.15, neck: 0.6, feet: 1.3 } },
  koi: { head: 'fish', ears: 'fins', body: 'round', legs: 'stubby', tail: 'fishtail', pattern: 'patches', eyes: 'normal', face: 'none', fur: 0xf6f0e6, belly: 0xffffff, accent: 0xe4501c, shape: { head: 1.2, neck: 0.5, tail: 1.3 } },
  hawk: { head: 'hawk', ears: 'crest', body: 'slim', legs: 'talons', tail: 'feathers', pattern: 'belly', eyes: 'angry', face: 'none', fur: 0x7a5030, belly: 0xf2e4cc, accent: 0x3a2414, shape: { legs: 0.2, arms: 1.15, neck: 1.2 } },
  falcon: { head: 'hawk', ears: 'none', body: 'normal', legs: 'talons', tail: 'feathers', pattern: 'belly', eyes: 'angry', face: 'mask', fur: 0x56657a, belly: 0xf0ece0, accent: 0x1e2228, shape: { width: 1.1, tail: 1.2 } },
};

// the armour each species wears on its character card (bots wear it; a
// player picks their own gear: shared/accessories.js)
const CARD_GEAR = { tiger: 'mech', falcon: 'servo', owl: 'harness', panda: 'mech', rabbit: 'mech', fox: 'harness' };
// a preset as its card shows it: with its armour
export const cardLook = (id) => (CARD_GEAR[id] ? { ...PRESETS[id], acc: { armor: CARD_GEAR[id] } } : PRESETS[id]);

export const PRESET_NAMES = {
  fox: 'Fox', wolf: 'Wolf', bear: 'Bear', rabbit: 'Rabbit', tiger: 'Tiger', boar: 'Boar',
  frog: 'Frog', panda: 'Panda', croc: 'Croc', owl: 'Owl', stag: 'Stag', fish: 'Fish', koi: 'Koi', hawk: 'Hawk', falcon: 'Falcon',
};

// Proportions: cosmetic, except the hitbox's top follows the height they
// give (shared/hitbox.js hitTop; never its width). `legs` trades leg
// length against torso length (-1 short legs and a long body .. 1 long legs
// and a short body); the rest are multipliers. The model keeps the total
// height between fixed limits whatever the mix (render/models.js).
export const SHAPE = {
  legs: { min: -1, max: 1, def: 0, label: 'Legs / body' },
  head: { min: 0.6, max: 1.8, def: 1, label: 'Head' },
  feet: { min: 0.6, max: 2.2, def: 1, label: 'Feet' },
  arms: { min: 0.7, max: 1.6, def: 1, label: 'Arms' },
  width: { min: 0.7, max: 1.5, def: 1, label: 'Width' },
  neck: { min: 0.5, max: 3, def: 1, label: 'Neck' },
  tail: { min: 0.4, max: 2.2, def: 1, label: 'Tail' },
  ears: { min: 0.5, max: 2.2, def: 1, label: 'Ears / fins' },
};

// Body and leg dimensions (model units, before the overall scale). Shared:
// render/models.js builds the beast from them and the server sizes the
// hitbox's top from them (shared/hitbox.js hitTops), so both agree.
const BODY = {
  slim: { r: 6, rb: 7, h: 20, shoulder: 8, hip: 4 },
  normal: { r: 7, rb: 8, h: 20, shoulder: 8.5, hip: 4.5 },
  bulky: { r: 9.5, rb: 9, h: 21, shoulder: 11, hip: 5.5 },
  round: { r: 8, rb: 8, h: 19, shoulder: 9.5, hip: 5, round: true },
};
const LEGS = {
  normal: { thigh: 11, shin: 10, w: 5.5 },
  stubby: { thigh: 7, shin: 7, w: 6 },
  long: { thigh: 13.5, shin: 12.5, w: 4.8 },
  hooves: { thigh: 11, shin: 10, w: 5, hoof: true },
  talons: { thigh: 11, shin: 10.5, w: 4.8, talon: true },
};
// Every beast stands about the same height (world units; the Q3 player box
// is 56 tall): the proportion sliders trade legs against body, neck and
// head, but one overall scale brings the whole to TARGET_H (within the
// scale's limits, SC_MIN..SC_MAX), so nobody gets a much smaller target
const TARGET_H = 58, SC_MIN = 0.7, SC_MAX = 1.5;
const DUCK_SQUAT = 0.68, DUCK_HUNCH = 1;

// A beast's proportions and size, from its (sanitized) appearance alone:
// longer legs make a shorter torso (and the other way), width fattens the
// trunk, and one overall scale brings every mix to the same height
// (TARGET_H). topZ is the top of the head (ears, horns
// and antlers left out) over the player origin, the feet being at -24.
export function beastSize(a) {
  const S = a.shape;
  const legK = 1 + 0.55 * S.legs, bodyK = 1 - 0.3 * S.legs;
  const B0 = BODY[a.body] || BODY.normal, L0 = LEGS[a.legs] || LEGS.normal;
  const B = { ...B0, h: B0.h * bodyK, r: B0.r * S.width, rb: B0.rb * S.width, shoulder: B0.shoulder * S.width, hip: B0.hip * (0.5 + 0.5 * S.width) };
  const L = { ...L0, thigh: L0.thigh * legK, shin: L0.shin * legK, w: L0.w * (0.9 + 0.1 * S.width) };
  const neckLen = 3.4 * S.neck;
  const hipHeight = L.thigh + L.shin + 1;
  // the sculpt's tall / wide head stretches it up (the hitbox follows)
  const headK = S.head * headTallK(a.sculpt);
  const total = hipHeight + B.h + (neckLen - 3.4) + 16 * headK;
  const sc = Math.min(SC_MAX, Math.max(SC_MIN, TARGET_H / total));
  const topZ = (hipHeight + B.h + (neckLen - 3.4) + 1 + 13 * headK) * sc - 24;
  // Crouched, the head drops like Q3's box (16 of 56: by 16/56 of the
  // standing height) as far as the legs allow: the pelvis sinks up to
  // DUCK_SQUAT of the hip height, the hunched spine adds ~DUCK_HUNCH.
  const want = (topZ + 24) * (16 / 56);
  const duckDrop = Math.min(want, (DUCK_SQUAT * hipHeight + DUCK_HUNCH) * sc);
  const duckHip = duckDrop / sc - DUCK_HUNCH; // model units
  return { B, L, neckLen, hipHeight, sc, topZ, duckDrop, duckHip };
}

// the head's vertical stretch from the sculpt (render/models.js scales the
// head by it; 1 for an unsculpted beast)
export function headTallK(sculpt) {
  const t = sculpt && Number.isFinite(sculpt.headTall) ? Math.max(-1, Math.min(1, sculpt.headTall)) : 0;
  return 1 + 0.16 * t;
}

function sanitizeShape(s) {
  const out = {};
  for (const [k, r] of Object.entries(SHAPE)) {
    const v = s && typeof s === 'object' ? Number(s[k]) : NaN;
    out[k] = Number.isFinite(v) ? Math.round(Math.min(r.max, Math.max(r.min, v)) * 100) / 100 : r.def;
  }
  return out;
}

// colour schemes that suit each species (the Beast tab offers them)
// suggested colour schemes per species (fur, belly, accent), shown under
// the colour pickers; the species' presets are added in front of these
export const PALETTES = {
  fox: [[0xd8661e, 0xf6ecdc, 0x2a1a12], [0xb8b0a8, 0xf4f0ea, 0x3a3432], [0x5a3a2a, 0xe8d8c4, 0x1a1210], [0xf2e6d4, 0xffffff, 0x3a2a20]],
  wolf: [[0x7a7a80, 0xe8e6e0, 0x2a2a2e], [0x3a3a40, 0xa8a8b0, 0xe8c040], [0xe8e4dc, 0xffffff, 0x5a5a60], [0x8a6a4a, 0xe8dcc8, 0x2a1e14]],
  bear: [[0x6a4428, 0xc8a07a, 0x2a1a10], [0x2a2626, 0x8a7a6a, 0xe8c890], [0xf2eee6, 0xffffff, 0x2a2a30], [0xb07a40, 0xf0d8b0, 0x3a2410]],
  rabbit: [[0xe8e0d8, 0xffffff, 0xf2a0b0], [0x8a6a50, 0xe8dccc, 0x2a1a12], [0x3a3432, 0xd8d0c8, 0xf2a0b0], [0xc8b8a8, 0xf4ece4, 0x6a5a4a]],
  cat: [[0xe08a3a, 0xf8ead8, 0x6a3a1a], [0x3a3a3e, 0xe8e8e8, 0x2a8a3a], [0xe8e4de, 0xffffff, 0x3a6ab0], [0x7a6a5a, 0xd8ccbc, 0x2a2420]],
  boar: [[0x5a3e2e, 0xa8866a, 0xf0e6d4], [0x2a2422, 0x6a5a50, 0xe8dcc8], [0xd8a0a0, 0xf2d8d8, 0x6a3a3a], [0x8a6a4a, 0xc8b090, 0x2a1a10]],
  frog: [[0x4aa83a, 0xe8f0a0, 0x1a3a1a], [0x2a7ac8, 0xd8eef8, 0x10202a], [0xe8a020, 0xfff0b0, 0x1a1a1a], [0xc83a2a, 0xf8d8a0, 0x1a2a8a]],
  panda: [[0xf2f0ea, 0xffffff, 0x1e1e22], [0xa84a2a, 0xe8c8a0, 0x1e1412], [0xe8e4dc, 0xffffff, 0x5a3a2a]],
  croc: [[0x4a6a3a, 0xd8d0a0, 0x1a2a14], [0x6a6a5a, 0xe8e0c0, 0x2a2a20], [0xe8e4d8, 0xffffff, 0x8a6a4a], [0x2a3a2a, 0x9a9a70, 0xe8c030]],
  owl: [[0x8a6a4a, 0xf2e8d8, 0xe8a020], [0xe8e6e0, 0xffffff, 0x2a2a2e], [0x5a4a3e, 0xd8ccbc, 0xf0c030], [0x6a6a70, 0xe0dcd4, 0xe86a20]],
  fish: [[0x2f7fc0, 0xeaf2ee, 0xff9a2a], [0xf6f0e6, 0xffffff, 0xe4501c], [0xf08a1c, 0xfff0d8, 0xffffff], [0x3a4a2a, 0xd8d8b0, 0xc83a2a], [0x7a3aa8, 0xf0e0ff, 0xffd23a], [0x9aa6b0, 0xf4f6f8, 0x3a4450]],
  deer: [[0xa0683a, 0xf0e2c8, 0x3a2414], [0x8a5a3a, 0xe8d8c0, 0x2a1a10], [0xc8a070, 0xf8f0e0, 0x4a3420], [0x6a5a4a, 0xd8ccbc, 0x2a2420]],
  hawk: [[0x7a5030, 0xf2e4cc, 0x3a2414], [0x56657a, 0xf0ece0, 0x1e2228], [0x3a2a1e, 0xf8f6f0, 0xf0c030], [0xb0703a, 0xfff0d8, 0x2a1a10], [0xe8e4dc, 0xffffff, 0x2a2a30], [0x2a2a30, 0x8a8a90, 0xe8a020]],
};

export function sanitizeAppearance(a) {
  const base = PRESETS.fox;
  const out = { ...base, shape: sanitizeShape(base.shape), sculpt: sanitizeSculpt(null), acc: {} };
  if (!a || typeof a !== 'object') return out;
  for (const k of Object.keys(PARTS)) if (PARTS[k].includes(a[k])) out[k] = a[k];
  for (const k of ['fur', 'belly', 'accent']) {
    const v = Number(a[k]);
    if (Number.isInteger(v) && v >= 0 && v <= 0xffffff) out[k] = v;
  }
  out.shape = sanitizeShape(a.shape);
  out.sculpt = sanitizeSculpt(a.sculpt);
  out.acc = sanitizeAcc(a.acc);
  return out;
}

// opts.sculpt: 'mild' (a little personality, sometimes), 'wonky' (anything
// goes) or 'none'; opts.acc: the gear to keep wearing
export function randomAppearance(opts = {}) {
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const a = {};
  for (const k of Object.keys(PARTS)) a[k] = pick(PARTS[k]);
  const hsl = (h, s, l) => {
    // tiny hsl -> int
    const f = (n) => {
      const k = (n + h / 30) % 12;
      const c = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
      return Math.round(c * 255);
    };
    return (f(0) << 16) | (f(8) << 8) | f(4);
  };
  const h = Math.random() * 360;
  a.fur = hsl(h, 0.35 + Math.random() * 0.45, 0.35 + Math.random() * 0.3);
  a.belly = hsl(h + 20, 0.3, 0.85);
  a.accent = hsl(h + 180 * Math.random(), 0.4, 0.15 + Math.random() * 0.2);
  if (PALETTES[a.head] && Math.random() < 0.6) [a.fur, a.belly, a.accent] = pick(PALETTES[a.head]);
  // proportions: mostly near normal, now and then one or two go wild
  const wild = Math.random() < 0.35;
  a.shape = {};
  for (const [k, r] of Object.entries(SHAPE)) {
    const u = Math.random() * 2 - 1;
    a.shape[k] = r.def + (wild && Math.random() < 0.3 ? u : u * 0.3) * (u < 0 ? r.def - r.min : r.max - r.def);
  }
  a.shape = sanitizeShape(a.shape);
  const mode = opts.sculpt || 'mild';
  a.sculpt = mode === 'none' || (mode === 'mild' && Math.random() < 0.5) ? sanitizeSculpt(null) : randomSculpt(mode === 'wonky');
  a.acc = sanitizeAcc(opts.acc);
  return a;
}
