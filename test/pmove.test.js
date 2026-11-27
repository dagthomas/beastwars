import './fixtures/arenas.js'; // (the 'savanna' and 'frost' test arenas)
import test from 'node:test';
import assert from 'node:assert/strict';
import { CollisionWorld, boxBrush } from '../shared/collision.js';
import { Pmove, createPlayerState, createUserCmd, PM_NORMAL } from '../shared/pmove.js';

const world = new CollisionWorld([boxBrush([-2000, -2000, -64], [2000, 2000, 0])]);

function spawn() {
  const ps = createPlayerState();
  ps.origin[2] = 24.125;
  return ps;
}

function jumpApex(msec) {
  const ps = spawn();
  const cmd = createUserCmd();
  let t = 0, apex = 0;
  // settle
  for (let i = 0; i < 20; i++) { t += msec; cmd.serverTime = t; Pmove({ ps, cmd, world }); }
  const base = ps.origin[2];
  cmd.upmove = 127;
  for (let i = 0; i < 2000 / msec; i++) {
    t += msec; cmd.serverTime = t; Pmove({ ps, cmd, world });
    apex = Math.max(apex, ps.origin[2] - base);
  }
  return apex;
}

test('jump height depends on frame rate like Q3', () => {
  const h = {};
  for (const fps of [60, 125, 333]) h[fps] = jumpApex(Math.floor(1000 / fps));
  console.log('apex by fps', h);
  assert.ok(h[125] > h[60] + 2, '125fps jumps higher than 60fps');
  assert.ok(h[333] > h[125], '333fps jumps higher still');
});

function maxLedge(msec) {
  // highest ledge the player can climb onto by jumping forward into it
  let best = 0;
  for (let H = 40; H <= 80; H += 1) {
    const w = new CollisionWorld([
      boxBrush([-2000, -2000, -64], [2000, 2000, 0]),
      boxBrush([100, -500, 0], [600, 500, H]),
    ]);
    const ps = spawn();
    ps.origin[0] = -400;
    const cmd = createUserCmd();
    let t = 0;
    cmd.forwardmove = 127;
    for (let i = 0; i < 3000 / msec; i++) {
      cmd.upmove = ps.origin[0] > 100 - 15 - 40 ? 127 : 0;
      t += msec; cmd.serverTime = t; Pmove({ ps, cmd, world: w });
    }
    if (ps.origin[0] > 150 && ps.origin[2] > H) best = H;
  }
  return best;
}

test('max climbable ledge', () => {
  const r = { 60: maxLedge(16), 125: maxLedge(8), 333: maxLedge(3) };
  console.log('max ledge by fps', r);
  assert.ok(r[125] > r[60]);
});

test('strafe jumping gains speed', () => {
  const ps = spawn(); const cmd = createUserCmd(); let t = 0;
  cmd.forwardmove = 127;
  for (let i = 0; i < 200; i++) { t += 8; cmd.serverTime = t; Pmove({ ps, cmd, world }); }
  const runSpeed = Math.hypot(ps.velocity[0], ps.velocity[1]);
  cmd.rightmove = 127; cmd.upmove = 127;
  let yaw = 0;
  for (let i = 0; i < 1250; i++) {
    // turn so velocity stays ~optimal angle to wishdir
    const vel = Math.atan2(ps.velocity[1], ps.velocity[0]) * 180 / Math.PI;
    const v = Math.hypot(ps.velocity[0], ps.velocity[1]);
    const theta = Math.acos(Math.min(1, (320 - 2.56) / v)) * 180 / Math.PI;
    cmd.angles[1] = vel - theta + 45; // wishdir is forward+right (yaw-45)
    cmd.upmove = i % 2 ? 127 : 0;
    t += 8; cmd.serverTime = t; Pmove({ ps, cmd, world });
  }
  const sp = Math.hypot(ps.velocity[0], ps.velocity[1]);
  console.log('run', runSpeed, 'strafe', sp);
  assert.ok(sp > runSpeed + 100);
});

test('flight powerup: jump rises, idle hovers, crouch sinks', () => {
  const ps = spawn(); ps.flight = true;
  const cmd = createUserCmd(); let t = 0;
  const run = (n) => { for (let i = 0; i < n; i++) { t += 8; cmd.serverTime = t; Pmove({ ps, cmd, world }); } };
  cmd.upmove = 127; run(125);
  const high = ps.origin[2];
  assert.ok(high > 200, `rose to ${high}`);
  cmd.upmove = 0; run(250); // coast (flight friction)
  // no gravity; like Q3, SnapVector leaves a slow residual drift (~20 u/s at 125 fps)
  assert.ok(ps.velocity[2] >= 0 && ps.velocity[2] <= 20, `drift ${ps.velocity[2]}`);
  const high2 = ps.origin[2];
  cmd.upmove = -127; run(60);
  assert.ok(ps.origin[2] < high2 - 50, 'crouch sinks');
});

test('no spawn point is inside a wall', async () => {
  const { getMap } = await import('../shared/maps.js');
  const { ARENAS } = await import('./fixtures/arenas.js');
  const { CollisionWorld } = await import('../shared/collision.js');
  for (const id of Object.keys(ARENAS)) {
    const map = getMap(id);
    const world = new CollisionWorld(map.brushes);
    for (const s of map.spawns) {
      const tr = world.trace(s.origin, s.origin, [-15, -15, -24], [15, 15, 32]);
      assert.ok(!tr.startsolid, `${id} spawn ${s.origin} is in solid`);
    }
  }
});

test('water: waterlevel, swimming up to the surface, no falling damage (PM_WaterMove)', () => {
  const world = new CollisionWorld([
    boxBrush([-1000, -1000, -400], [1000, 1000, -384], { contents: 1 }), // pool bottom
    boxBrush([-1000, -1000, -384], [1000, 1000, 0], { contents: 32 }),  // 384 deep water
  ]);
  const ps = createPlayerState();
  ps.origin.set([0, 0, 200]);
  const cmd = createUserCmd();
  const events = [];
  let deepest = Infinity;
  for (let i = 0; i < 400; i++) { // fall in and sink, 3.2 s
    cmd.serverTime = ps.commandTime + 8;
    Pmove({ ps, cmd, world, events });
    deepest = Math.min(deepest, ps.origin[2]);
  }
  assert.equal(ps.waterlevel, 3, 'fully under');
  assert.ok(ps.origin[2] < -100, `sank (${ps.origin[2].toFixed(0)})`);
  assert.ok(!events.some((e) => e.type === 'land' && e.fall), 'no falling damage into deep water');
  cmd.upmove = 127; // swim up
  for (let i = 0; i < 125 * 5; i++) { cmd.serverTime = ps.commandTime + 8; Pmove({ ps, cmd, world }); }
  assert.ok(ps.origin[2] > -40, `reached the surface (${ps.origin[2].toFixed(0)})`);
  assert.ok(ps.waterlevel >= 1 && ps.waterlevel <= 2, `treading water (level ${ps.waterlevel})`);
});

test('water: swimming into a ledge at the surface jumps out (PM_CheckWaterJump)', () => {
  const world = new CollisionWorld([
    boxBrush([-1000, -1000, -400], [1000, 1000, -384], { contents: 1 }),
    boxBrush([-1000, -1000, -384], [100, 1000, 0], { contents: 32 }),
    boxBrush([100, -1000, -384], [1000, 1000, 8], { contents: 1 }), // the bank, 8 above the water
  ]);
  const ps = createPlayerState();
  ps.origin.set([0, 0, -10]);
  const cmd = createUserCmd();
  cmd.forwardmove = 127;
  cmd.upmove = 127;
  for (let i = 0; i < 125 * 4; i++) { cmd.serverTime = ps.commandTime + 8; Pmove({ ps, cmd, world }); }
  assert.ok(ps.origin[0] > 120 && ps.origin[2] > 20, `climbed out onto the bank (${[...ps.origin].map((v) => v.toFixed(0))})`);
  assert.equal(ps.waterlevel, 0);
});

test('point-blank missiles hit the wall in front instead of passing through (prestep is traced)', async () => {
  const g = await import('../shared/game.js');
  const world = new CollisionWorld([boxBrush([64, -500, -500], [200, 500, 500], { contents: 1 })]);
  for (const kind of ['rocket', 'plasma']) {
    const muzzle = [40, 0, 0];
    const tr = g.missileTrajectory(kind, muzzle, [1, 0, 0], 1000);
    const m = { kind, tr, pos: [...muzzle], lastT: 1000, born: 1000 };
    const res = g.stepMissile(m, 1000, world, [], -1);
    assert.ok(res?.explode, `${kind} explodes on the first step`);
    assert.ok(Math.abs(res.pos[0] - 64) < 1, `${kind} explodes at the wall (x ${res.pos[0].toFixed(1)})`);
  }
});

test('plasma climbing: facing a wall, looking down ~70 degrees, jump + fire climbs it', async () => {
  const g = await import('../shared/game.js');
  const { PMF_TIME_KNOCKBACK } = await import('../shared/pmove.js');
  const world = new CollisionWorld([boxBrush([-1000, -1000, -16], [1000, 1000, 0], { contents: 1 }), boxBrush([64, -1000, 0], [200, 1000, 2000], { contents: 1 })]);
  const ps = createPlayerState(); ps.origin.set([48, 0, 24.125]);
  const cmd = createUserCmd(); cmd.angles = [70, 0, 0]; cmd.forwardmove = 127; cmd.upmove = 127;
  const missiles = []; let t = 0, next = 0, top = 0;
  for (let i = 0; i < 125 * 3; i++) {
    t += 8; cmd.serverTime = ps.commandTime + 8;
    Pmove({ ps, cmd, world });
    if (t >= next) {
      next = t + g.WEAPONS.pg.fireTime;
      const { muzzle, forward } = g.muzzlePoint(ps.origin, 26, [70, 0, 0]);
      missiles.push({ kind: 'plasma', tr: g.missileTrajectory('plasma', muzzle, forward, t), pos: [...muzzle], lastT: t, born: t });
    }
    for (const m of missiles) {
      if (m.dead) continue;
      const res = g.stepMissile(m, t, world, [], -1);
      if (!res?.explode) continue;
      m.dead = true;
      const rd = g.radiusDamage(res.pos, ps.origin, ps.mins, ps.maxs, g.WEAPONS.pg.splashDamage, g.WEAPONS.pg.splashRadius);
      const kb = rd && g.knockbackVelocity(rd.dir, rd.points);
      if (kb) { for (let k = 0; k < 3; k++) ps.velocity[k] += kb.kvel[k]; if (!ps.pm_time) { ps.pm_time = kb.time; ps.pm_flags |= PMF_TIME_KNOCKBACK; } }
    }
    top = Math.max(top, ps.origin[2]);
  }
  assert.ok(top - 24 > 150, `climbed ${Math.round(top - 24)} units`);
});

test('ProMode: a jump right after landing is a double jump; air control turns you', () => {
  const run = (promode, steps, setup) => {
    const ps = spawn();
    ps.promode = promode;
    const cmd = createUserCmd();
    let t = 0;
    for (let i = 0; i < 20; i++) { t += 8; cmd.serverTime = t; Pmove({ ps, cmd, world }); }
    return setup(ps, cmd, () => { t += 8; cmd.serverTime = t; Pmove({ ps, cmd, world }); });
  };
  // jump, land, jump again straight away (hold the key: auto re-jump by releasing a frame)
  const second = (promode) => run(promode, 0, (ps, cmd, step) => {
    cmd.upmove = 127; step();
    cmd.upmove = 0;
    let landed = false;
    for (let i = 0; i < 200 && !landed; i++) { step(); landed = ps.groundEntityNum !== -2 && ps.velocity[2] === 0; }
    ps.jumpTime = 200; // (as if we landed on a step 200 ms into the jump)
    cmd.upmove = 127; step();
    return ps.velocity[2];
  });
  assert.ok(second(false) < 280, 'VQ3: a plain jump');
  assert.ok(second(true) >= 360, 'double jump adds lift');
  // air control: holding only forward bends a sideways flight towards the view
  const turn = (promode) => run(promode, 0, (ps, cmd, step) => {
    ps.origin[2] = 500; ps.velocity[0] = 0; ps.velocity[1] = 400; ps.groundEntityNum = -2;
    cmd.forwardmove = 127; cmd.angles = [0, 45, 0];
    for (let i = 0; i < 30; i++) step();
    return Math.atan2(ps.velocity[1], ps.velocity[0]) * 180 / Math.PI;
  });
  assert.ok(Math.abs(turn(true) - 45) < Math.abs(turn(false) - 45) - 5, 'ProMode steers towards the view');
});

test('arena modes (RA, CA) spawn with the CPMA arena ammo and no BFG', async () => {
  const g = await import('../shared/game.js');
  const all = ['gt', 'mg', 'sg', 'rl', 'rg', 'bfg'];
  const ra = g.spawnLoadout({ mode: 'ra', weapons: all });
  assert.deepEqual(ra.weapons, ['gt', 'mg', 'sg', 'rl', 'rg'], 'no BFG');
  assert.deepEqual([ra.ammo.mg, ra.ammo.sg, ra.ammo.rl, ra.ammo.rg, ra.ammo.bfg], [200, 100, 50, 50, 0]);
  assert.equal(ra.weapon, 'rl');
  const ca = g.spawnLoadout({ mode: 'ca', weapons: all });
  assert.deepEqual([ca.ammo.sg, ca.ammo.rg], [50, 15]);
  // other modes keep the room's loadout
  assert.deepEqual(g.spawnLoadout({ mode: 'ffa', loadout: 'standard', weapons: all }).weapons, ['gt', 'mg']);
  assert.equal(g.spawnLoadout({ mode: 'ffa', loadout: 'all', weapons: ['rl'] }).ammo.rl, g.WEAPONS.rl.startAmmo);
});
