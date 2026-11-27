// Gameplay rules brought in line with Quake 3 (g_combat.c, g_items.c,
// g_main.c, g_weapon.c, g_team.c) and CPMA's Clan Arena / Freeze Tag.
import './fixtures/arenas.js'; // (the 'savanna' and 'frost' test arenas)
import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../shared/room.js';

function setup(extra = {}) {
  const room = new Room('Q3', { name: 't', map: 'savanna', fraglimit: 20, timelimit: 10, maxPlayers: 8, warmup: false, ...extra }, () => {});
  clearTimeout(room.timer);
  room.closed = true;
  const mk = (id) => {
    const inbox = [];
    const c = { id, name: 'p' + id, appearance: {}, ws: { readyState: 1, send: (s) => inbox.push(typeof s === 'string' ? JSON.parse(s) : s) }, send: (o) => inbox.push(o) };
    room.addPlayer(c);
    return { c, p: room.players.get(id), inbox };
  };
  const place = (pl, x, yaw = 0) => room.onMessage(pl.c, { type: 'st', n: pl.p.spawnCount, o: [x, -300, 24.125], v: [0, 0, 0], a: [0, yaw], fl: 0, gr: 1, w: pl.p.w });
  return { room, mk, place };
}

test('TossClientItems: no drop for the machine gun (only weapons past it)', () => {
  const { room, mk } = setup();
  const a = mk(1), b = mk(2);
  b.p.w = 'mg';
  assert.ok(b.p.ammo.mg > 0);
  room.damage(b.p, a.p, 500, [1, 0, 0], 'rg');
  assert.ok(b.p.dead);
  assert.equal(room.drops.size, 0);
});

test('TossClientItems: powerups drop with their whole seconds left (at least 1), but not in Team Deathmatch', () => {
  const { room, mk } = setup();
  const a = mk(1), b = mk(2);
  const t = Math.floor(performance.now());
  b.p.powerups = { quad: t + 600, haste: t + 12700, regen: t - 5 };
  room.damage(b.p, a.p, 500, [1, 0, 0], 'rg');
  const left = Object.fromEntries([...room.drops.values()].map((d) => [d.pw, d.left]));
  assert.deepEqual(left, { quad: 1000, haste: 12000 }, 'an expired one stays behind');
  const tdm = setup({ mode: 'tdm' });
  const c = tdm.mk(1), d = tdm.mk(2);
  d.p.team = c.p.team === 'red' ? 'blue' : 'red';
  d.p.powerups = { quad: t + 20000 };
  tdm.room.damage(d.p, c.p, 500, [1, 0, 0], 'rg');
  assert.ok(d.p.dead);
  assert.equal(tdm.room.drops.size, 0);
});

test('machine gun: 7 a bullet, 5 in Team Deathmatch (MACHINEGUN_TEAM_DAMAGE, GT_TEAM only)', () => {
  for (const [mode, dmg] of [['ffa', 7], ['tdm', 5], ['ctf', 7]]) {
    const { room, mk, place } = setup({ mode });
    const a = mk(1), b = mk(2);
    b.p.team = a.p.team === 'red' ? 'blue' : a.p.team === 'blue' ? 'red' : 'free';
    place(a, -200, 0); place(b, 0, 180);
    b.p.armor = 0;
    const hp = b.p.health;
    room.onMessage(a.c, { type: 'fire', w: 'mg', a: [0, 0], o: a.p.o, seed: 1 });
    assert.equal(hp - b.p.health, dmg, mode);
  }
});

test('a dropped flag that falls into a pit (trigger_hurt), lava or slime goes home at once', async () => {
  const Modes = await import('../shared/modes.js');
  const cases = [
    ['floor', null, 'dropped'],
    ['pit', (room) => { room.map = { ...room.map, hurts: [{ min: [-64, -364, -200], max: [64, -236, 10], dmg: 1000 }] }; }, 'base'],
    ['lava', (room) => { const w = room.world; room.world = Object.assign(Object.create(w), { pointContents: (p) => (Math.abs(p[0]) < 64 && p[2] < 10 ? 8 : 0) | w.pointContents(p) }); }, 'base'],
    ['slime', (room) => { const w = room.world; room.world = Object.assign(Object.create(w), { pointContents: (p) => (Math.abs(p[0]) < 64 && p[2] < 10 ? 16 : 0) | w.pointContents(p) }); }, 'base'],
  ];
  for (const [what, rig, state] of cases) {
    const { room, mk, place } = setup({ mode: 'ctf' });
    const a = mk(1), b = mk(2);
    if (a.p.team === b.p.team) b.p.team = a.p.team === 'red' ? 'blue' : 'red';
    rig?.(room);
    place(a, 0, 0);
    const enemy = a.p.team === 'red' ? 'blue' : 'red';
    const f = room.flags[enemy];
    f.state = 'taken'; f.carrier = a.p.id; a.p.carrying = enemy;
    room.events.length = 0;
    Modes.dropFlag(room, a.p, 1000);
    assert.equal(f.state, state, what);
    assert.equal(a.p.carrying, null);
    if (state === 'base') {
      assert.deepEqual(f.pos, f.base, what);
      assert.ok(room.events.some((e) => e.type === 'ctf' && e.e === 'return' && e.flag === enemy), what + ': return event');
    }
  }
});

test('sudden death: a tie at the time limit plays on until the next score breaks it (CheckExitRules ScoreIsTied)', () => {
  for (const mode of ['ffa', 'tdm', 'tourney']) {
    const { room, mk } = setup({ mode });
    const a = mk(1), b = mk(2);
    if (mode === 'tdm' && a.p.team === b.p.team) b.p.team = a.p.team === 'red' ? 'blue' : 'red';
    room.phase = 'match';
    a.p.frags = 3; b.p.frags = 3;
    room.matchStart -= 10 * 60000 + 1000;
    room.checkLimits();
    assert.equal(room.intermissionUntil, 0, mode + ': tied, no end');
    assert.ok(room.suddenDeath, mode + ': sudden death');
    room.checkLimits();
    a.p.frags = 4;
    room.checkLimits();
    assert.ok(room.intermissionUntil > 0, mode + ': the tie broken ends it');
    const end = room.events.find((e) => e.type === 'intermission');
    if (mode === 'tdm') assert.equal(end.winnerTeam, a.p.team); else assert.equal(end.winner, a.p.id);
  }
  // one player alone: nothing to tie, time up ends it
  const { room, mk } = setup();
  mk(1);
  room.phase = 'match';
  room.matchStart -= 10 * 60000 + 1000;
  room.checkLimits();
  assert.ok(room.intermissionUntil > 0);
});

test('Impressive: hits add up across the rail\'s targets, one shot through two players earns it (accurateCount += hits)', () => {
  const { room, mk, place } = setup();
  const a = mk(1), b = mk(2), c = mk(3);
  place(a, -300, 0); place(b, -100, 180); place(c, 100, 180);
  b.p.health = c.p.health = 999;
  a.p.weapons.add('rg'); a.p.ammo.rg = 10;
  const medals = () => room.events.filter((e) => e.type === 'medal' && e.medal === 'impressive').length;
  room.onMessage(a.c, { type: 'fire', w: 'rg', a: [0, 0], o: a.p.o });
  assert.ok(b.p.health < 999 && c.p.health < 999, 'the slug went through both');
  assert.equal(medals(), 1, 'two hits in one shot');
  assert.equal(a.p.railRun, 0, 'both used up');
});

// a Clan Arena match with its round under way
function caRound(n = 2) {
  const s = setup({ mode: 'ca', fraglimit: 10 });
  const pls = [];
  for (let i = 1; i <= n; i++) pls.push(s.mk(i));
  s.room.phase = 'warmup'; s.room.startMatch();
  s.room.round.at = 0; s.room.tick(); // the countdown's over: fight
  assert.equal(s.room.round.state, 'fight');
  return { ...s, pls };
}

test('Clan Arena: someone joining (or rejoining) mid-round waits for the next round, dead', () => {
  const { room, mk, pls } = caRound(2);
  const c = mk(3);
  assert.ok(c.p.dead, 'no spawning into a round under way');
  room.onMessage(c.c, { type: 'respawn' });
  assert.ok(c.p.dead, 'and no respawn either');
  // the round ends; the next one brings them in
  const [a, b] = pls;
  const loser = a.p.team === c.p.team ? b : a, winner = loser === a ? b : a;
  room.damage(loser.p, winner.p, 1000, [1, 0, 0], 'rg');
  room.tick(); room.round.at = 0; room.tick();
  assert.equal(room.round.state, 'over');
  room.round.at = 0; room.tick();
  assert.equal(room.round.state, 'starting');
  assert.ok(!c.p.dead, 'in for the next round');
});

test('Clan Arena: a round is never won against an empty team; a side that empties makes it a draw', () => {
  // one team alone: a newcomer on the other side (waiting, dead) doesn't hand it the round
  const { room, mk } = caRound(1);
  const n = room.round.n;
  const b = mk(2);
  assert.notEqual(b.p.team, room.players.get(1).team);
  room.tick();
  assert.equal(room.roundWins.red + room.roundWins.blue, 0, 'no free round');
  assert.equal(room.round.n, n + 1, 'a fresh round starts with both sides');
  assert.ok(!b.p.dead);
  // the other side leaves mid-round: no winner
  const s = caRound(2);
  s.room.round.state = 'fight';
  s.room.removePlayer(s.pls[1].c);
  s.room.tick(); s.room.round.at = 0; s.room.tick();
  assert.equal(s.room.round.state, 'over');
  assert.equal(s.room.roundWins.red + s.room.roundWins.blue, 0, 'a draw');
});

test('Freeze Tag: a frozen player can\'t switch teams (or out of the popsicle)', () => {
  const s = setup({ mode: 'ft', fraglimit: 10 });
  const a = s.mk(1), b = s.mk(2), c = s.mk(3), d = s.mk(4);
  s.room.phase = 'warmup'; s.room.startMatch();
  s.room.round.state = 'fight';
  const [x, y] = [a, b, c, d].filter((q) => q.p.team === 'red'), foe = [a, b, c, d].find((q) => q.p.team === 'blue');
  s.room.damage(x.p, foe.p, 1000, [1, 0, 0], 'rg');
  assert.ok(x.p.frozen);
  s.room.onMessage(x.c, { type: 'team', team: 'blue' });
  assert.equal(x.p.team, 'red', 'stays');
  assert.ok(x.p.frozen, 'still frozen');
  // not frozen: a switch is allowed (it costs a life)
  s.room.onMessage(y.c, { type: 'team', team: 'blue' });
  assert.equal(y.p.team, 'blue');
});

test('bots don\'t fire while chasing an enemy out of sight (AINode_Battle_Chase has no BotCheckAttack)', () => {
  const room = new Room('CHASE', { name: 'c', map: 'savanna', fraglimit: 0, timelimit: 0, maxPlayers: 8, bots: 1, warmup: false }, () => {});
  clearTimeout(room.timer); room.closed = true;
  room.syncBots();
  const bot = [...room.bots.values()][0];
  const enemy = { id: 99, o: [200, -300, 24], v: [0, 0, 0], fl: 0, appearance: {}, dead: false, powerups: {} };
  bot.ps.origin.set([0, -300, 24]);
  bot.weapon = 'mg';
  bot.cmd.angles = [0, 0, 0];
  const t = 100000;
  const ready = (visible) => {
    bot.enemy = enemy; bot.enemyVisible = visible; bot.node = visible ? 'fight' : 'chase';
    bot.lastEnemyOrigin = [...enemy.o];
    bot.aimTarget = [enemy.o[0], enemy.o[1], enemy.o[2] + 8];
    bot.enemySightTime = 0; bot.teleportTime = 0; bot.weaponChangeTime = 0;
    bot.throttleWait = 0; bot.throttleShoot = t + 10000;
    bot.checkAttack(t);
    return bot.wantFire;
  };
  assert.equal(ready(true), true, 'in sight: fires');
  assert.equal(ready(false), false, 'out of sight: holds fire');
});
