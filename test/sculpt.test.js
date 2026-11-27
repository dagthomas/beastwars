// Sculpt and gear in the appearance: sanitized the same on the server and
// the clients (clamped, unknown keys and ids dropped, NaN rejected), compact
// on the wire, backward compatible, and never able to push the hitbox past
// its limits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeAppearance, randomAppearance, PRESETS, beastSize } from '../shared/appearance.js';
import { SCULPT, SCULPT_ENUMS, SCULPT_FLAGS, SCULPT_VERSION, sanitizeSculpt, fullSculpt, randomSculpt, wonkiness, EYE_LOOKS } from '../shared/sculpt.js';
import { ACCESSORIES, ACC_SLOTS, sanitizeAcc, isUnlocked, newlyUnlocked, nextUnlock } from '../shared/accessories.js';
import { hitTops, STAND_TOP_MIN, STAND_TOP_MAX, DUCK_TOP_MIN, DUCK_TOP_MAX } from '../shared/hitbox.js';

test('sculpt: clamped, rounded, unknown keys and junk dropped, compact', () => {
  const s = sanitizeSculpt({
    eyeGap: 5, eyeY: -9, crazy: 0.333333, earLen: '0.5', snoutLen: NaN, tailCurl: Infinity, belly: null, chest: true,
    pupil: 'star', nose: 'banana', googly: true, unibrow: 'yes', lashes: 1, iris: 0xff0000, sclera: -5,
    hack: 1, __proto__: { evil: 1 }, constructor: 'x',
  });
  assert.equal(s.v, SCULPT_VERSION);
  assert.equal(s.eyeGap, 1, 'clamped to the max');
  assert.equal(s.eyeY, -1, 'clamped to the min');
  assert.equal(s.crazy, 0.33, 'rounded to 2 decimals');
  assert.equal(s.earLen, 0.5, 'numeric strings are numbers');
  for (const k of ['snoutLen', 'tailCurl', 'belly', 'chest', 'hack', 'evil', 'constructor', 'nose', 'unibrow', 'sclera']) assert.ok(!Object.hasOwn(s, k), `${k} dropped`);
  assert.equal(s.pupil, 'star');
  assert.equal(s.googly, 1);
  assert.equal(s.lashes, 1);
  assert.equal(s.iris, 0xff0000);
  // defaults aren't sent at all
  assert.deepEqual(sanitizeSculpt({ eyeGap: 0, crazy: SCULPT.crazy.def, pupil: 'auto', googly: 0 }), { v: SCULPT_VERSION });
  for (const junk of [null, undefined, 'x', 42, [1, 2], true]) assert.deepEqual(sanitizeSculpt(junk), { v: SCULPT_VERSION });
  // idempotent
  assert.deepEqual(sanitizeSculpt(s), s);
  // every slider's extremes are kept as given
  for (const [k, r] of Object.entries(SCULPT)) {
    const lo = sanitizeSculpt({ [k]: -100 }), hi = sanitizeSculpt({ [k]: 100 });
    assert.equal(lo[k] ?? r.def, r.min, k);
    assert.equal(hi[k] ?? r.def, r.max, k);
  }
});

test('sculpt: fullSculpt fills defaults; the worst case stays small on the wire', () => {
  const K = fullSculpt(null);
  for (const [k, r] of Object.entries(SCULPT)) assert.equal(K[k], r.def, k);
  assert.equal(K.pupil, 'auto');
  assert.equal(K.iris, -1);
  assert.equal(K.googly, 0);
  // everything maxed, every flag, colours, the longest enums
  const all = { pupil: 'pinpoint', nose: 'button', iris: 0xffffff, sclera: 0xffffff };
  for (const k of Object.keys(SCULPT)) all[k] = -0.99;
  for (const k of Object.keys(SCULPT_FLAGS)) all[k] = 1;
  const a = sanitizeAppearance({ ...PRESETS.wolf, sculpt: all, acc: { head: 'viking', eyes: 'aviators', neck: 'collar', back: 'backpack' } });
  const bytes = JSON.stringify(a).length;
  assert.ok(bytes < 2000, `a maxed-out appearance is ${bytes} bytes`);
});

test('appearance: backward compatible, round trip, presets and random', () => {
  // an old client's appearance (no sculpt, no gear) is exactly the old beast
  const old = sanitizeAppearance(PRESETS.fox);
  assert.deepEqual(old.sculpt, { v: SCULPT_VERSION });
  assert.deepEqual(old.acc, {});
  assert.deepEqual(beastSize(old), beastSize({ ...old, sculpt: undefined }));
  for (const [k, p] of Object.entries(PRESETS)) assert.deepEqual(hitTops(sanitizeAppearance(p)), hitTops(p), k);
  // over the wire (JSON) and sanitized again: the same
  const a = sanitizeAppearance({ ...PRESETS.owl, sculpt: { eyeSize: 0.8, pupil: 'spiral', googly: 1, headTall: 1 }, acc: { head: 'crown', back: 'cape' } });
  assert.deepEqual(sanitizeAppearance(JSON.parse(JSON.stringify(a))), a);
  // random beasts: mild sculpts, valid gear kept, nothing invalid
  for (let i = 0; i < 200; i++) {
    const r = randomAppearance({ sculpt: i % 2 ? 'wonky' : 'mild', acc: { head: 'cap', eyes: 'nope' } });
    assert.deepEqual(sanitizeAppearance(r), sanitizeAppearance(sanitizeAppearance(r)));
    assert.deepEqual(r.acc, { head: 'cap' });
    const t = hitTops(r);
    assert.ok(t.stand >= STAND_TOP_MIN && t.stand <= STAND_TOP_MAX && t.duck >= DUCK_TOP_MIN && t.duck <= DUCK_TOP_MAX);
  }
  assert.deepEqual(randomAppearance({ sculpt: 'none' }).sculpt, { v: SCULPT_VERSION });
  // a seeded random sculpt is deterministic and already sanitized
  const seeded = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 1; i <= 50; i++) {
    const w = randomSculpt(true, seeded(i));
    assert.deepEqual(w, randomSculpt(true, seeded(i)));
    assert.deepEqual(sanitizeSculpt(w), w);
  }
});

test('hitbox: extreme sculpts stay inside the clamps; only the head\'s height counts', () => {
  const shapes = [
    { legs: 1, head: 1.8, neck: 3, width: 1.5, arms: 1.6, feet: 2.2, tail: 2.2, ears: 2.2 },
    { legs: -1, head: 0.6, neck: 0.5, width: 0.7, arms: 0.7, feet: 0.6, tail: 0.4, ears: 0.5 },
    {},
  ];
  const extremes = [-1, 1].map((v) => Object.fromEntries(Object.keys(SCULPT).map((k) => [k, v * 9])));
  for (const head of ['fox', 'frog', 'fish', 'owl', 'croc']) for (const legs of ['long', 'stubby']) for (const body of ['bulky', 'slim']) {
    for (const shape of shapes) for (const sculpt of [...extremes, { headTall: 1 }, { headTall: -1 }, {}]) {
      const t = hitTops({ ...PRESETS.fox, head, legs, body, shape, sculpt: { ...sculpt, pupil: 'x', googly: 1 } });
      assert.ok(t.stand >= STAND_TOP_MIN && t.stand <= STAND_TOP_MAX, `stand ${t.stand}`);
      assert.ok(t.duck >= DUCK_TOP_MIN && t.duck <= DUCK_TOP_MAX && t.duck <= t.stand, `duck ${t.duck}`);
    }
  }
  // a taller head counts in the beast's height like the proportion sliders
  // (the overall scale keeps it near Q3's, the box follows what you see)
  const base = hitTops(PRESETS.fox).stand;
  const tall = beastSize(sanitizeAppearance({ ...PRESETS.fox, sculpt: { headTall: 1 } })), plain = beastSize(sanitizeAppearance(PRESETS.fox));
  assert.ok(tall.sc < plain.sc, 'a taller head: the rest scales down to fit');
  assert.ok(Math.abs(hitTops({ ...PRESETS.fox, sculpt: { headTall: 1 } }).stand - base) <= 1.5);
  // nothing else in the sculpt touches it
  const rest = Object.fromEntries(Object.keys(SCULPT).filter((k) => k !== 'headTall').map((k) => [k, SCULPT[k].max]));
  assert.equal(hitTops({ ...PRESETS.fox, sculpt: rest }).stand, base);
  // gear never does
  assert.deepEqual(hitTops({ ...PRESETS.fox, acc: { head: 'tophat', back: 'jetpack' } }), hitTops(PRESETS.fox));
});

test('wonkiness: 0 for a plain beast, grows with the sculpt, capped at 100', () => {
  assert.equal(wonkiness(null), 0);
  assert.equal(wonkiness({ v: 1 }), 0);
  const some = wonkiness(sanitizeSculpt({ eyeSize: 0.5 }));
  const lots = wonkiness(sanitizeSculpt({ ...EYE_LOOKS.crazy, snoutLen: 1, earLen: -1, tailCurl: 1, googly: 1 }));
  assert.ok(some > 0 && lots > some && lots <= 100, `${some} ${lots}`);
  const max = wonkiness(Object.fromEntries(Object.keys(SCULPT).map((k) => [k, SCULPT[k].max])));
  assert.ok(max <= 100);
  for (const k of Object.keys(EYE_LOOKS)) assert.deepEqual(sanitizeSculpt(EYE_LOOKS[k]), sanitizeSculpt(sanitizeSculpt(EYE_LOOKS[k])));
  assert.ok(SCULPT_ENUMS.pupil.includes(EYE_LOOKS.crazy.pupil) && SCULPT_ENUMS.pupil.includes(EYE_LOOKS.scary.pupil));
});

test('gear: only known ids in their own slot; unlock thresholds', () => {
  assert.deepEqual(sanitizeAcc({ head: 'crown', eyes: 'cap', neck: 'chain', back: 'cape', tail: 'cape', hat: 'crown' }), { head: 'crown', neck: 'chain', back: 'cape' });
  for (const junk of [null, 'crown', 7, ['crown'], { head: 5 }, { head: 'toString' }, { head: '__proto__' }]) assert.deepEqual(sanitizeAcc(junk), {});
  for (const [id, it] of Object.entries(ACCESSORIES)) {
    assert.ok(ACC_SLOTS.includes(it.slot), id);
    assert.ok(Number.isInteger(it.cost) && it.cost >= 0, id);
    assert.equal(isUnlocked(id, it.cost), true);
    assert.equal(isUnlocked(id, Math.max(0, it.cost - 1)), it.cost === 0);
  }
  // each slot has a free starter
  for (const slot of ACC_SLOTS) assert.ok(Object.values(ACCESSORIES).some((a) => a.slot === slot && a.cost === 0), slot);
  assert.equal(isUnlocked('nope', 1e9), false);
  assert.equal(isUnlocked('crown', 'lots'), false);
  // crossing thresholds
  assert.deepEqual(newlyUnlocked(0, 0), []);
  assert.ok(newlyUnlocked(4, 5).includes('beanie') && newlyUnlocked(4, 5).includes('shades'));
  assert.deepEqual(newlyUnlocked(5, 5), []);
  assert.deepEqual(newlyUnlocked(99, 100), ['crown']);
  assert.equal(nextUnlock(0), Object.keys(ACCESSORIES).filter((k) => ACCESSORIES[k].cost > 0).sort((a, b) => ACCESSORIES[a].cost - ACCESSORIES[b].cost)[0]);
  assert.equal(nextUnlock(1e6), null);
  // the appearance keeps gear through the server's sanitizer
  const a = sanitizeAppearance({ ...PRESETS.bear, acc: { head: 'crown', eyes: 'monocle' } });
  assert.deepEqual(a.acc, { head: 'crown', eyes: 'monocle' });
});
