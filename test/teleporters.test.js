// Quake 3 teleporters (server/bsp.js): where a trigger_teleport sends you.
// Wicked (cpm1a) regression: its second teleporter targets "t2", a name the
// map also gives to the target_speaker humming inside that teleporter; the
// converter used to take whichever entity came last, so the exit was the
// speaker, inside the same trigger, and players were teleported back into
// it every frame (stuck). Exits sunk into the floor are lifted clear.
// The real-map checks run over every pk3 in maps/ (and BEASTWARS_MAPS) and
// are skipped when there are none (pk3s aren't in git).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { targetPicker, liftClear, parseBsp, convertBsp } from '../server/bsp.js';
import { Pk3 } from '../server/pk3.js';
import { CollisionWorld, boxBrush, MASK_PLAYERSOLID } from '../shared/collision.js';
import { boxesOverlap } from '../shared/game.js';
import { Pmove, createPlayerState, createUserCmd, PMF_TIME_KNOCKBACK, PLAYER_MINS, PLAYER_MAXS } from '../shared/pmove.js';

test('teleporter target: the destination entity wins over others sharing its name', () => {
  const ents = [
    { classname: 'misc_teleporter_dest', targetname: 't2', origin: '1608 3280 328', angle: '270' },
    { classname: 'trigger_teleport', model: '*6', target: 't2' },
    { classname: 'target_speaker', targetname: 't2', origin: '1088 2192 -112', noise: 'sound/world/portal01.wav' },
    { classname: 'target_position', targetname: 'p', origin: '0 0 0' },
    { classname: 'info_notnull', targetname: 'p', origin: '5 5 5' },
    { classname: 'target_speaker', targetname: 's', origin: '1 1 1' },
  ];
  const pick = targetPicker(ents);
  assert.equal(pick('t2').classname, 'misc_teleporter_dest');
  assert.equal(pick('p').classname, 'target_position');
  assert.equal(pick('s'), null, 'a speaker is never a destination');
  assert.equal(pick('missing'), null);
  assert.equal(pick(undefined), null);
});

test('teleporter exit: lifted out of the floor, left alone when clear', () => {
  const world = new CollisionWorld([boxBrush([-512, -512, -64], [512, 512, 0])]);
  // a target_position 8 units off the floor: the player's box (mins z -24) is in it
  const lifted = liftClear(world, [0, 0, 9]);
  assert.ok(lifted[2] >= 24 && lifted[2] <= 26, `lifted to ${lifted[2]}`);
  assert.equal(world.trace(lifted, lifted, PLAYER_MINS, PLAYER_MAXS, null, -1, MASK_PLAYERSOLID).startsolid, false);
  assert.deepEqual(liftClear(world, [0, 0, 100]), [0, 0, 100]);
  // buried too deep: left where it is
  assert.deepEqual(liftClear(world, [0, 0, -200]), [0, 0, -200]);
});

// ------------------------------------------------------------ real maps

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
function pk3Files() {
  const dirs = [path.join(ROOT, 'maps'), ...(process.env.BEASTWARS_MAPS ? process.env.BEASTWARS_MAPS.split(path.delimiter) : [])];
  const out = [];
  for (const d of dirs) if (fs.existsSync(d)) for (const f of fs.readdirSync(d)) if (/\.pk3$/i.test(f)) out.push(path.join(d, f));
  return out;
}

// every converted BSP that has teleporters: [{ name, conv }]
let converted = null;
function mapsWithTeleporters() {
  if (converted) return converted;
  const paks = pk3Files().map((f) => new Pk3(f));
  const seen = new Set();
  converted = [];
  for (const pak of paks) {
    for (const bn of pak.list('maps/', '.bsp')) {
      const name = path.basename(bn, '.bsp').toLowerCase();
      if (seen.has(name)) continue;
      seen.add(name);
      const bsp = parseBsp(pak.read(bn));
      if (!bsp.entities.some((e) => e.classname === 'trigger_teleport')) continue;
      converted.push({ name, bsp, conv: convertBsp(bsp, [pak, ...paks.filter((p) => p !== pak)], { name }) });
    }
  }
  return converted;
}

// teleport like client/game.js touchTriggers, then run forward for 1.5 s
function goThrough(tp, teleports, world) {
  const ps = createPlayerState();
  for (let k = 0; k < 3; k++) ps.origin[k] = tp.dest[k];
  const yaw = tp.yaw * Math.PI / 180;
  ps.velocity[0] = Math.cos(yaw) * 400; ps.velocity[1] = Math.sin(yaw) * 400; ps.velocity[2] = 0;
  ps.pm_time = 160; ps.pm_flags |= PMF_TIME_KNOCKBACK;
  const cmd = createUserCmd();
  cmd.angles = [0, tp.yaw, 0];
  cmd.forwardmove = 127;
  let far = 0, retriggered = false;
  for (let f = 1; f <= 188; f++) {
    cmd.serverTime = f * 8;
    Pmove({ ps, cmd, world });
    const pmin = [0, 1, 2].map((k) => ps.origin[k] + ps.mins[k]), pmax = [0, 1, 2].map((k) => ps.origin[k] + ps.maxs[k]);
    // straight back into a teleporter the moment you come out is the stuck loop
    if (f <= 10 && teleports.some((t) => boxesOverlap(pmin, pmax, t.min, t.max))) retriggered = true;
    far = Math.max(far, Math.hypot(ps.origin[0] - tp.dest[0], ps.origin[1] - tp.dest[1], ps.origin[2] - tp.dest[2]));
  }
  return { far, retriggered, end: [...ps.origin] };
}

test('real maps: every teleporter lets you out at a clear spot you can walk away from', (t) => {
  const maps = mapsWithTeleporters();
  if (!maps.length) { t.skip('no Q3 maps with teleporters in maps/'); return; }
  for (const { name, conv } of maps) {
    const world = new CollisionWorld(conv.brushes);
    const tps = conv.meta.teleports;
    assert.ok(tps.length, `${name}: its teleporters were converted`);
    tps.forEach((tp, i) => {
      const d = tp.dest;
      const at = `${name} teleporter ${i} -> [${d}]`;
      assert.equal(world.trace(d, d, PLAYER_MINS, PLAYER_MAXS, null, -1, MASK_PLAYERSOLID).startsolid, false, `${at}: exit in solid`);
      const pmin = d.map((v, k) => v + PLAYER_MINS[k]), pmax = d.map((v, k) => v + PLAYER_MAXS[k]);
      assert.ok(!tps.some((o) => boxesOverlap(pmin, pmax, o.min, o.max)), `${at}: exit inside a teleporter trigger`);
      const run = goThrough(tp, tps, world);
      assert.equal(run.retriggered, false, `${at}: sent straight back into a teleporter`);
      assert.ok(run.far > 48, `${at}: stuck (moved ${run.far.toFixed(1)} units)`);
      assert.equal(world.trace(run.end, run.end, PLAYER_MINS, PLAYER_MAXS, null, -1, MASK_PLAYERSOLID).startsolid, false, `${at}: ended in solid`);
    });
  }
});

test('real maps: Wicked (cpm1a) teleporters go to their misc_teleporter_dest', (t) => {
  const wicked = mapsWithTeleporters().find((m) => m.name === 'cpm1a');
  if (!wicked) { t.skip('cpm1a.pk3 not in maps/'); return; }
  const dests = wicked.bsp.entities.filter((e) => e.classname === 'misc_teleporter_dest').map((e) => e.origin.split(' ').map(Number));
  const tps = wicked.conv.meta.teleports;
  assert.equal(tps.length, 2);
  for (const tp of tps) {
    assert.ok(dests.some((o) => o[0] === tp.dest[0] && o[1] === tp.dest[1] && tp.dest[2] - o[2] >= 1 && tp.dest[2] - o[2] <= 2),
      `exit [${tp.dest}] is not a misc_teleporter_dest`);
  }
});
