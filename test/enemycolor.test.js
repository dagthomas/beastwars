// Pro mode: forced enemy colours (client/enemycolor.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeEnemyColors, isEnemy, forcedLook, lookKey, forcedAppearance, ENEMY_DEFAULT } from '../client/enemycolor.js';

const me = { id: 1, team: 'free' };
const bot = { id: 2, team: 'free' };

test('sanitize: off by default, bad colours fall back', () => {
  assert.deepEqual(sanitizeEnemyColors(null), ENEMY_DEFAULT);
  const s = sanitizeEnemyColors({ enabled: true, color: 'red', teamColor: '#ABCDEF', bright: false, team: 1 });
  assert.equal(s.enabled, true);
  assert.equal(s.color, ENEMY_DEFAULT.color);
  assert.equal(s.teamColor, '#abcdef');
  assert.equal(s.bright, false);
  assert.equal(s.team, false);
});

test('isEnemy: everyone else in FFA, the other team in team modes', () => {
  assert.equal(isEnemy(me, bot, false), true);
  assert.equal(isEnemy(me, me, false), null);
  assert.equal(isEnemy(null, bot, false), null);
  assert.equal(isEnemy({ id: 1, team: 'spectator' }, bot, false), null);
  assert.equal(isEnemy(me, { id: 3, team: 'spectator' }, false), null);
  const red = { id: 1, team: 'red' };
  assert.equal(isEnemy(red, { id: 2, team: 'blue' }, true), true);
  assert.equal(isEnemy(red, { id: 2, team: 'red' }, true), false);
  // a team-less player in a team mode (not placed yet) counts as an enemy
  assert.equal(isEnemy(red, { id: 2, team: 'free' }, true), true);
  // team names are ignored outside team modes
  assert.equal(isEnemy(red, { id: 2, team: 'red' }, false), true);
});

test('forcedLook: the chosen colour for enemies only, teammates when asked', () => {
  const ec = { enabled: true, color: '#00ffff', bright: true };
  assert.deepEqual(forcedLook(ec, me, bot, false), { color: 0x00ffff, bright: true });
  assert.equal(forcedLook({ ...ec, enabled: false }, me, bot, false), null);
  assert.equal(forcedLook(ec, me, me, false), null);
  assert.equal(forcedLook(ec, { id: 1, team: 'spectator' }, bot, false), null);
  const red = { id: 1, team: 'red' }, mate = { id: 2, team: 'red' }, foe = { id: 3, team: 'blue' };
  assert.equal(forcedLook(ec, red, mate, true), null);
  assert.equal(forcedLook(ec, red, foe, true).color, 0x00ffff);
  assert.deepEqual(forcedLook({ ...ec, team: true, teamColor: '#ffffff', bright: false }, red, mate, true), { color: 0xffffff, bright: false });
  // teammate colour works even with the enemy colour off
  assert.equal(forcedLook({ enabled: false, team: true, teamColor: '#ffffff' }, red, mate, true).color, 0xffffff);
  assert.equal(forcedLook({ enabled: false, team: true, teamColor: '#ffffff' }, red, foe, true), null);
});

test('lookKey changes with colour and brightness', () => {
  assert.equal(lookKey(null), '');
  assert.notEqual(lookKey({ color: 1, bright: true }), lookKey({ color: 1, bright: false }));
  assert.notEqual(lookKey({ color: 1, bright: true }), lookKey({ color: 2, bright: true }));
});

test('forcedAppearance recolours, keeps the beast', () => {
  const a = { head: 'cat', body: 'slim', fur: 0x123456, belly: 0xffffff, accent: 0, face: 'skull', shape: { head: 1.2 } };
  const f = forcedAppearance(a, 0xff0000);
  assert.equal(f.fur, 0xff0000);
  assert.equal(f.belly, 0xff5959);
  assert.equal(f.accent, 0x730000);
  assert.equal(f.face, 'none');
  assert.equal(f.head, 'cat');
  assert.deepEqual(f.shape, { head: 1.2 });
  assert.equal(a.fur, 0x123456); // the original is untouched
});
