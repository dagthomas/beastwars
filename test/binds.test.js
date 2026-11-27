// Default key binds v3 -> v4 (client/settings.js): weapons on letter keys,
// crouch on Ctrl, without trampling binds a player chose themselves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_BINDS, migrateBinds3 } from '../client/settings.js';

const V3 = {
  forward: ['KeyW', 'ArrowUp'], back: ['KeyS', 'ArrowDown'], left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'],
  jump: ['Space', 'Mouse2'], crouch: ['KeyC', 'ControlLeft'], attack: ['Mouse0', null],
  weapon_gt: ['Digit1', null], weapon_mg: ['Digit2', null], weapon_sg: ['Digit3', null], weapon_gl: ['Digit4', null],
  weapon_rl: ['Digit5', null], weapon_lg: ['Digit6', null], weapon_rg: ['Digit7', null], weapon_pg: ['Digit8', null],
  weapon_bfg: ['Digit9', null], weapon_next: ['WheelUp', 'KeyE'], weapon_prev: ['WheelDown', null], weapon_last: ['KeyQ', null],
};

test('new defaults: Q rail, E rocket, F lightning, C plasma, Z grenade, X shotgun, G machinegun, Ctrl crouch', () => {
  assert.equal(DEFAULT_BINDS.weapon_rg[0], 'KeyQ');
  assert.equal(DEFAULT_BINDS.weapon_rl[0], 'KeyE');
  assert.equal(DEFAULT_BINDS.weapon_lg[0], 'KeyF');
  assert.equal(DEFAULT_BINDS.weapon_pg[0], 'KeyC');
  assert.equal(DEFAULT_BINDS.weapon_gl[0], 'KeyZ');
  assert.equal(DEFAULT_BINDS.weapon_sg[0], 'KeyX');
  assert.equal(DEFAULT_BINDS.weapon_mg[0], 'KeyG');
  assert.deepEqual(DEFAULT_BINDS.crouch, ['ControlLeft', null]);
  // no key does two things
  const seen = new Map();
  for (const [a, codes] of Object.entries(DEFAULT_BINDS)) {
    for (const c of codes) if (c) { assert.ok(!seen.has(c), `${c} bound to ${seen.get(c)} and ${a}`); seen.set(c, a); }
  }
});

test('a player on the old defaults gets the new ones', () => {
  const binds = migrateBinds3(structuredClone(V3), structuredClone(V3));
  assert.deepEqual(binds.weapon_rg, ['KeyQ', 'Digit7']);
  assert.deepEqual(binds.crouch, ['ControlLeft', null]);
  assert.deepEqual(binds.weapon_next, ['WheelUp', null]);
});

test('custom binds survive, and new keys a player already uses stay free', () => {
  const saved = { ...structuredClone(V3), weapon_rl: ['Mouse1', null], jump: ['Space', 'KeyF'] };
  const binds = migrateBinds3(structuredClone(saved), saved);
  assert.deepEqual(binds.weapon_rl, ['Mouse1', null]); // their own choice: untouched
  assert.deepEqual(binds.jump, ['Space', 'KeyF']);
  assert.deepEqual(binds.weapon_lg, [null, 'Digit6']); // F is their jump: not taken
  assert.deepEqual(binds.weapon_rg, ['KeyQ', 'Digit7']);
});
