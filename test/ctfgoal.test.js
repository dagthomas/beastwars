// shared/modes.js ctfGoal: where a CTF bot heads (bots.js uses it as the
// flag goal). Characterization of the priorities, on a room-shaped object.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ctfGoal } from '../shared/modes.js';

const RED_BASE = [-1000, 0, 24], BLUE_BASE = [1000, 0, 24];
function room({ mode = 'ctf', red = {}, blue = {}, players = [] } = {}) {
  return {
    settings: { mode },
    flags: {
      red: { state: 'base', base: RED_BASE, pos: RED_BASE, carrier: null, ...red },
      blue: { state: 'base', base: BLUE_BASE, pos: BLUE_BASE, carrier: null, ...blue },
    },
    players: new Map(players.map((p) => [p.id, p])),
  };
}
const bot = (id, team, extra = {}) => ({ id, team, o: [id * 10, 0, 24], ...extra });

test('ctfGoal: nothing outside CTF, without flags, or for a player with no team flag', () => {
  assert.equal(ctfGoal(room({ mode: 'tdm' }), bot(2, 'red')), null);
  assert.equal(ctfGoal({ settings: { mode: 'ctf' }, flags: null, players: new Map() }, bot(2, 'red')), null);
  assert.equal(ctfGoal(room(), bot(2, 'free')), null);
});

test('ctfGoal: carrying the enemy flag, go home', () => {
  assert.equal(ctfGoal(room({ blue: { state: 'taken', carrier: 2 } }), bot(2, 'red', { carrying: true })), RED_BASE);
});

test('ctfGoal: our flag dropped, go and return it; taken, chase the carrier', () => {
  const dropped = [-300, 50, 24];
  assert.equal(ctfGoal(room({ red: { state: 'dropped', pos: dropped } }), bot(3, 'red')), dropped);
  const thief = bot(9, 'blue', { carrying: true });
  assert.equal(ctfGoal(room({ red: { state: 'taken', carrier: 9 }, players: [thief] }), bot(3, 'red')), thief.o);
  // the carrier has left the room: fall through to the role (even id attacks)
  assert.equal(ctfGoal(room({ red: { state: 'taken', carrier: 9 } }), bot(4, 'red')), BLUE_BASE);
  assert.equal(ctfGoal(room({ red: { state: 'taken', carrier: 9 } }), bot(3, 'red')), null);
});

test('ctfGoal: even ids attack the enemy flag where it lies, odd ids defend (null)', () => {
  assert.equal(ctfGoal(room(), bot(2, 'red')), BLUE_BASE);
  assert.equal(ctfGoal(room(), bot(5, 'red')), null);
  const lying = [200, 200, 24];
  assert.equal(ctfGoal(room({ blue: { state: 'dropped', pos: lying } }), bot(2, 'red')), lying);
  assert.equal(ctfGoal(room(), bot(2, 'blue')), RED_BASE);
});

test('ctfGoal: the enemy flag taken by a teammate, escort them (not yourself)', () => {
  const mate = bot(7, 'red', { carrying: true });
  const r = room({ blue: { state: 'taken', carrier: 7 }, players: [mate] });
  assert.equal(ctfGoal(r, bot(2, 'red')), mate.o);
  assert.equal(ctfGoal(r, bot(3, 'red')), mate.o);
  // the carrier entry pointing at yourself without `carrying` set: no escort
  const self = bot(4, 'red');
  assert.equal(ctfGoal(room({ blue: { state: 'taken', carrier: 4 }, players: [self] }), self), null);
  // carrier gone: nothing
  assert.equal(ctfGoal(room({ blue: { state: 'taken', carrier: 7 } }), bot(3, 'red')), null);
});
