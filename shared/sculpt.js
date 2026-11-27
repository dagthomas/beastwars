// Sculpt: the Beast tab's deep customization (face, eyes, snout, ears,
// whiskers, head, body, tail, fur and a few per-species parts). Shared so
// the server sanitizes what clients send exactly like the clients do.
//
// An appearance's `sculpt` is compact: { v: 1, ...only the values that differ
// from the default }. Missing keys (and a missing sculpt) are the default,
// which is the beast exactly as it looked before sculpting existed. Numbers
// are clamped to their range and rounded to 2 decimals, enums and flags
// checked against fixed lists, unknown keys dropped, NaN rejected.
//
// Everything here is cosmetic. The one value that changes the beast's height
// (headTall) goes through shared/appearance.js beastSize, so the hitbox's
// top follows it (and stays inside its clamps like every other slider).

export const SCULPT_VERSION = 1;

// numeric sliders: range, default, label, editor group; `only` lists the
// species the slider does anything for (the editor hides it for the others)
export const SCULPT = {
  // ---- eyes
  eyeGap: { min: -1, max: 1, def: 0, label: 'Spacing', group: 'eyes' },
  eyeY: { min: -1, max: 1, def: 0, label: 'Height', group: 'eyes' },
  eyeSize: { min: -1, max: 1, def: 0, label: 'Size', group: 'eyes' },
  eyeTilt: { min: -1, max: 1, def: 0, label: 'Tilt', group: 'eyes' },
  eyeAsym: { min: -1, max: 1, def: 0, label: 'Lopsided', group: 'eyes' },
  eyeAsymY: { min: -1, max: 1, def: 0, label: 'Wonky', group: 'eyes' },
  pupilSize: { min: -1, max: 1, def: 0, label: 'Pupils', group: 'eyes' },
  lids: { min: -1, max: 1, def: 0, label: 'Lids', group: 'eyes' },
  lidTilt: { min: -1, max: 1, def: 0, label: 'Lid angle', group: 'eyes' },
  crazy: { min: 0, max: 1, def: 0.35, label: 'Craziness', group: 'eyes' },
  lazy: { min: 0, max: 1, def: 0, label: 'Lazy eye', group: 'eyes' },
  // ---- brows and face
  brow: { min: 0, max: 1, def: 0, label: 'Brows', group: 'face' },
  browY: { min: -1, max: 1, def: 0, label: 'Brow height', group: 'face' },
  browTilt: { min: -1, max: 1, def: 0, label: 'Brow angle', group: 'face' },
  freckles: { min: 0, max: 1, def: 0, label: 'Freckles', group: 'face' },
  cheeks: { min: -1, max: 1, def: 0, label: 'Cheeks', group: 'face' },
  // ---- snout, nose, mouth
  snoutLen: { min: -1, max: 1, def: 0, label: 'Length', group: 'snout' },
  snoutW: { min: -1, max: 1, def: 0, label: 'Width', group: 'snout' },
  snoutH: { min: -1, max: 1, def: 0, label: 'Up / down', group: 'snout' },
  noseSize: { min: -1, max: 1, def: 0, label: 'Nose', group: 'snout' },
  jaw: { min: -1, max: 1, def: 0, label: 'Jaw', group: 'snout' },
  mouthW: { min: -1, max: 1, def: 0, label: 'Mouth width', group: 'snout' },
  teeth: { min: -1, max: 1, def: 0, label: 'Teeth', group: 'snout' },
  fangs: { min: 0, max: 1, def: 0, label: 'Fangs', group: 'snout' },
  tongue: { min: 0, max: 1, def: 0, label: 'Tongue out', group: 'snout' },
  // ---- ears
  earLen: { min: -1, max: 1, def: 0, label: 'Length', group: 'ears' },
  earW: { min: -1, max: 1, def: 0, label: 'Width', group: 'ears' },
  earTilt: { min: -1, max: 1, def: 0, label: 'Tilt', group: 'ears' },
  earSpread: { min: -1, max: 1, def: 0, label: 'Spread', group: 'ears' },
  earDroop: { min: -1, max: 1, def: 0, label: 'Floppy', group: 'ears' },
  earAsym: { min: -1, max: 1, def: 0, label: 'Lopsided', group: 'ears' },
  // ---- whiskers (cats have them; anyone can grow them)
  whiskLen: { min: -1, max: 1, def: 0, label: 'Length', group: 'whiskers' },
  whiskN: { min: 0, max: 1, def: 0.34, label: 'Count', group: 'whiskers' },
  whiskDroop: { min: -1, max: 1, def: 0, label: 'Droop', group: 'whiskers' },
  // ---- head
  headTilt: { min: -1, max: 1, def: 0, label: 'Cock', group: 'head' },
  headLean: { min: -1, max: 1, def: 0, label: 'Nod', group: 'head' },
  headTall: { min: -1, max: 1, def: 0, label: 'Tall / wide', group: 'head' },
  // ---- body
  belly: { min: -1, max: 1, def: 0, label: 'Belly', group: 'body' },
  chest: { min: -1, max: 1, def: 0, label: 'Chest', group: 'body' },
  shoulders: { min: -1, max: 1, def: 0, label: 'Shoulders', group: 'body' },
  hunch: { min: 0, max: 1, def: 0, label: 'Hunch', group: 'body' },
  // ---- tail
  tailCurl: { min: -1, max: 1, def: 0, label: 'Curl', group: 'tail' },
  tailAngle: { min: -1, max: 1, def: 0, label: 'Angle', group: 'tail' },
  tailSway: { min: -1, max: 1, def: 0, label: 'Sway', group: 'tail' },
  tailSide: { min: -1, max: 1, def: 0, label: 'Direction', group: 'tail' },
  tailThick: { min: -1, max: 1, def: 0, label: 'Thickness', group: 'tail' },
  // ---- fur
  furLen: { min: -1, max: 1, def: 0, label: 'Length', group: 'fur' },
  furClump: { min: -1, max: 1, def: 0, label: 'Clumps', group: 'fur' },
  furMess: { min: -1, max: 1, def: 0, label: 'Messy', group: 'fur' },
  furVar: { min: 0, max: 1, def: 0, label: 'Mottling', group: 'fur' },
  // ---- species parts
  mane: { min: -1, max: 1, def: 0, label: 'Mane', group: 'species', only: ['wolf', 'fox', 'rabbit'] },
  tusks: { min: -1, max: 1, def: 0, label: 'Tusks', group: 'species', only: ['boar'] },
  puff: { min: 0, max: 1, def: 0, label: 'Throat puff', group: 'species', only: ['frog'] },
  patch: { min: -1, max: 1, def: 0, label: 'Eye patches', group: 'species', only: ['panda'] },
  fins: { min: -1, max: 1, def: 0, label: 'Fins', group: 'species', only: ['fish'] },
  lips: { min: -1, max: 1, def: 0, label: 'Lips', group: 'species', only: ['fish'] },
  beak: { min: -1, max: 1, def: 0, label: 'Beak hook', group: 'species', only: ['hawk', 'owl'] },
  scutes: { min: -1, max: 1, def: 0, label: 'Back plates', group: 'species', only: ['croc'] },
};

// pick-one options ('auto': what the eye style / species has anyway)
export const SCULPT_ENUMS = {
  pupil: ['auto', 'round', 'slit', 'goat', 'star', 'heart', 'spiral', 'x', 'dot', 'ring', 'pinpoint'],
  nose: ['auto', 'button', 'clown', 'pig', 'heart'],
};
export const PUPIL_LABELS = { auto: 'Auto', round: 'Round', slit: 'Slit', goat: 'Goat', star: 'Star', heart: 'Heart', spiral: 'Spiral', x: 'X', dot: 'Dot', ring: 'Ring', pinpoint: 'Pinpoint' };
export const NOSE_LABELS = { auto: 'Auto', button: 'Button', clown: 'Clown', pig: 'Pig', heart: 'Heart' };
// on / off
export const SCULPT_FLAGS = { googly: 'Googly eyes', unibrow: 'Unibrow', lashes: 'Lashes', glow: 'Glowing pupils', snaggle: 'Snaggletooth' };
// colours: -1 is "auto" (the eye style's own)
export const SCULPT_COLORS = { iris: 'Iris', sclera: 'Whites' };

// the editor's groups, in order
export const SCULPT_GROUPS = [
  ['eyes', 'Eyes'], ['face', 'Brows & face'], ['snout', 'Snout & mouth'], ['ears', 'Ears'], ['whiskers', 'Whiskers'],
  ['head', 'Head'], ['body', 'Body'], ['tail', 'Tail'], ['fur', 'Fur'], ['species', 'Species'],
];

const round2 = (v) => Math.round(v * 100) / 100;

// compact and safe: { v, ...non-default values }
export function sanitizeSculpt(s) {
  const out = { v: SCULPT_VERSION };
  if (!s || typeof s !== 'object' || Array.isArray(s)) return out;
  for (const [k, r] of Object.entries(SCULPT)) {
    if (s[k] === undefined || s[k] === null || typeof s[k] === 'boolean') continue;
    const n = Number(s[k]);
    if (!Number.isFinite(n)) continue;
    const v = round2(Math.min(r.max, Math.max(r.min, n)));
    if (v !== r.def) out[k] = v;
  }
  for (const [k, list] of Object.entries(SCULPT_ENUMS)) if (list.includes(s[k]) && s[k] !== 'auto') out[k] = s[k];
  for (const k of Object.keys(SCULPT_FLAGS)) if (s[k] === 1 || s[k] === true) out[k] = 1;
  for (const k of Object.keys(SCULPT_COLORS)) {
    const n = Number(s[k]);
    if (s[k] != null && s[k] !== '' && Number.isInteger(n) && n >= 0 && n <= 0xffffff) out[k] = n;
  }
  return out;
}

// every key filled in (defaults for the missing ones): what the model reads
export function fullSculpt(s) {
  const o = {};
  for (const [k, r] of Object.entries(SCULPT)) o[k] = s && Number.isFinite(s[k]) ? s[k] : r.def;
  for (const k of Object.keys(SCULPT_ENUMS)) o[k] = (s && s[k]) || 'auto';
  for (const k of Object.keys(SCULPT_FLAGS)) o[k] = s && s[k] === 1 ? 1 : 0;
  for (const k of Object.keys(SCULPT_COLORS)) o[k] = s && Number.isInteger(s[k]) ? s[k] : -1;
  return o;
}

// how far from normal a sculpt is, 0..100 (analytics, the editor's meter)
export function wonkiness(s) {
  if (!s) return 0;
  let sum = 0, n = 0;
  for (const [k, r] of Object.entries(SCULPT)) {
    if (k === 'crazy') continue;
    const span = Math.max(r.max - r.def, r.def - r.min) || 1;
    const d = Math.abs((Number.isFinite(s[k]) ? s[k] : r.def) - r.def) / span;
    sum += d * d; n++;
  }
  let w = Math.sqrt(sum / n) * 150;
  for (const k of Object.keys(SCULPT_FLAGS)) if (s[k] === 1) w += 6;
  if (s.pupil && s.pupil !== 'auto') w += 4;
  return Math.min(100, Math.round(w));
}

// a random sculpt: mild (a little personality) or wonky (anything goes)
export function randomSculpt(wonky = false, rnd = Math.random) {
  const s = {};
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  for (const [k, r] of Object.entries(SCULPT)) {
    if (!wonky && rnd() < 0.55) continue;
    const u = rnd() * 2 - 1;
    const amt = wonky ? (rnd() < 0.35 ? 1 : 0.6) : 0.22;
    const span = u < 0 ? r.def - r.min : r.max - r.def;
    s[k] = r.def + u * amt * span;
  }
  if (wonky || rnd() < 0.15) s.pupil = pick(SCULPT_ENUMS.pupil);
  if (wonky && rnd() < 0.3) s.nose = pick(SCULPT_ENUMS.nose);
  if (wonky) for (const k of Object.keys(SCULPT_FLAGS)) if (rnd() < 0.18) s[k] = 1;
  if (wonky && rnd() < 0.4) s.iris = Math.floor(rnd() * 0xffffff);
  return sanitizeSculpt(s);
}

// two looks for the eyes the editor offers in one click
export const EYE_LOOKS = {
  crazy: { eyeSize: 0.75, pupilSize: -0.9, pupil: 'pinpoint', crazy: 1, lazy: 0.35, lids: -0.8, eyeAsym: 0.35, browTilt: -0.5 },
  scary: { pupil: 'slit', iris: 0xe0141e, sclera: 0xfff2b0, glow: 1, crazy: 0.15, lids: 0.35, lidTilt: 0.9, brow: 0.9, browTilt: 0.9, pupilSize: 0.2 },
  googly: { googly: 1, eyeSize: 0.6, pupilSize: 0.1, crazy: 0.6 },
};
