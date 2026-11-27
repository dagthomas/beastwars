// Pro mode: per-weapon mouse sensitivity (client/weaponsens.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { lookSensitivity, sanitizeWeaponSens, clampSens, SENS_MIN, SENS_MAX } from '../client/weaponsens.js';
import { WEAPON_ORDER } from '../shared/game.js';

test('off by default: every weapon uses the global sensitivity', () => {
  const ws = sanitizeWeaponSens(undefined);
  assert.equal(ws.enabled, false);
  for (const w of WEAPON_ORDER) assert.equal(ws[w], null);
  assert.equal(lookSensitivity({ sensitivity: 4, weaponSens: { enabled: false, rg: 2 } }, 'rg'), 4);
});

test('on: the held weapon uses its own value, unset ones the global', () => {
  const s = { sensitivity: 4, weaponSens: sanitizeWeaponSens({ enabled: true, rg: 2, lg: 5.5 }) };
  assert.equal(lookSensitivity(s, 'rg'), 2);
  assert.equal(lookSensitivity(s, 'lg'), 5.5);
  assert.equal(lookSensitivity(s, 'rl'), 4);
  assert.equal(lookSensitivity(s, undefined), 4);
  assert.equal(lookSensitivity(s, 'nope'), 4);
});

test('spectators always use the global sensitivity', () => {
  const s = { sensitivity: 4, weaponSens: { enabled: true, rg: 2 } };
  assert.equal(lookSensitivity(s, 'rg', { spectating: true }), 4);
});

test('saved values are validated and clamped', () => {
  const ws = sanitizeWeaponSens({ enabled: 'yes', rg: 999, lg: 0.001, mg: 'x', sg: -1, pg: '2.5', junk: 3 });
  assert.equal(ws.enabled, false);
  assert.equal(ws.rg, SENS_MAX);
  assert.equal(ws.lg, SENS_MIN);
  assert.equal(ws.mg, null);
  assert.equal(ws.sg, null);
  assert.equal(ws.pg, 2.5);
  assert.equal('junk' in ws, false);
  assert.equal(clampSens(''), null);
  assert.equal(clampSens(null), null);
  // a broken global falls back to the default
  assert.equal(lookSensitivity({ sensitivity: NaN, weaponSens: { enabled: true } }, 'rg'), 3);
});
