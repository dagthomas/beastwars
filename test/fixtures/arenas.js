// The tests' arenas: two small hand-built maps (they're not in the game,
// which plays the converted Quake 3 maps). Importing this registers them
// with shared/maps.js, so a Room can be made on 'savanna' or 'frost'.
// Units and conventions are Quake 3's: z is up, the
// player box is 30x30x56 with its origin 24 units above the feet.
//
// Ledges marked "125" are 64 units tall: the maximum ledge you can climb
// with a jump is 62 units at 60 fps, 66 at 125 fps and 72 at 333 fps, so
// only players running at 125+ fps can take those shortcuts.

import { registerMap, MAP_LIST } from '../../shared/maps.js';
import { boxBrush, rampBrush } from '../../shared/collision.js';
import { jumpPadVelocity } from '../../shared/game.js';

function box(min, max, mat = 'stone') { return boxBrush(min, max, { mat }); }
function ramp(min, max, dir, mat = 'wood') { return rampBrush(min, max, dir, { mat }); }

// Mirror helpers
const mx = (b) => [[-b[1][0], b[0][1], b[0][2]], [-b[0][0], b[1][1], b[1][2]]];
const my = (b) => [[b[0][0], -b[1][1], b[0][2]], [b[1][0], -b[0][1], b[1][2]]];
const flipDir = { '+x': '-x', '-x': '+x', '+y': '-y', '-y': '+y' };

function pad(center, target, size = 64) {
  const h = size / 2;
  const min = [center[0] - h, center[1] - h, center[2]];
  const max = [center[0] + h, center[1] + h, center[2] + 16];
  const mid = [center[0], center[1], center[2] + 8];
  return { min, max, center: [...center], target, velocity: jumpPadVelocity(mid, target) };
}

// ------------------------------------------------------------ Savanna Pit
function savannaPit() {
  const brushes = [];
  const S = 1024;
  // floor + outer walls
  brushes.push(box([-S - 64, -S - 64, -64], [S + 64, S + 64, 0], 'sand'));
  brushes.push(box([-S - 64, S, 0], [S + 64, S + 64, 448], 'wall'));
  brushes.push(box([-S - 64, -S - 64, 0], [S + 64, -S, 448], 'wall'));
  brushes.push(box([S, -S, 0], [S + 64, S, 448], 'wall'));
  brushes.push(box([-S - 64, -S, 0], [-S, S, 448], 'wall'));

  // four corner towers (128 high)
  const tower = [[704, 704, 0], [S, S, 128]];
  for (const t of [tower, mx(tower), my(tower), my(mx(tower))]) brushes.push(box(t[0], t[1], 'stone'));

  // ramps along east/west walls up to the towers
  const r1 = [[896, 320, 0], [S, 704, 128]];
  brushes.push(ramp(r1[0], r1[1], '+y'));
  brushes.push(ramp(my(r1)[0], my(r1)[1], '-y'));
  brushes.push(ramp(mx(r1)[0], mx(r1)[1], '+y'));
  brushes.push(ramp(my(mx(r1))[0], my(mx(r1))[1], '-y'));

  // walkways along north/south walls between towers (you can run under them)
  const w = [[-704, 896, 112], [704, S, 128]];
  brushes.push(box(w[0], w[1], 'wood'));
  brushes.push(box(my(w)[0], my(w)[1], 'wood'));
  // walkway support posts
  for (const x of [-480, -160, 160, 480]) {
    brushes.push(box([x - 12, 996, 0], [x + 12, S, 112], 'wood'));
    brushes.push(box([x - 12, -S, 0], [x + 12, -996, 112], 'wood'));
  }

  // central dais: 64 tall ("125 ledge" on north/south faces), ramps east/west
  brushes.push(box([-192, -192, 0], [192, 192, 64], 'stone'));
  brushes.push(ramp([192, -112, 0], [384, 112, 64], '-x'));
  brushes.push(ramp([-384, -112, 0], [-192, 112, 64], '+x'));

  // pillars
  for (const [x, y] of [[480, 480], [-480, 480], [480, -480], [-480, -480]]) {
    brushes.push(box([x - 40, y - 40, 0], [x + 40, y + 40, 224], 'stone'));
  }
  // low cover crates
  for (const [x, y] of [[640, 0], [-640, 0]]) {
    brushes.push(box([x - 32, y - 96, 0], [x + 32, y + 96, 48], 'crate'));
  }
  // mid-height perches next to pillars ("125" ledges: 64 high)
  for (const [x, y] of [[0, 560], [0, -560]]) {
    brushes.push(box([x - 96, y - 48, 0], [x + 96, y + 48, 64], 'crate'));
  }

  const jumppads = [
    pad([0, 740, 0], [0, 960, 200]),
    pad([0, -740, 0], [0, -960, 200]),
    pad([760, 0, 0], [864, 760, 230]),
    pad([-760, 0, 0], [-864, -760, 230]),
  ];

  const items = [
    { type: 'health_mega', origin: [0, 0, 64 + 24] },
    { type: 'weapon_rl', origin: [0, 960, 128 + 24] },
    { type: 'weapon_rg', origin: [0, -960, 128 + 24] },
    { type: 'weapon_sg', origin: [640, 0, 48 + 24] },
    { type: 'weapon_gl', origin: [-640, 0, 48 + 24] },
    { type: 'weapon_lg', origin: [-300, -700, 24] },
    { type: 'ammo_mg', origin: [200, 400, 24] },
    { type: 'ammo_mg', origin: [-200, -400, 24] },
    { type: 'ammo_gl', origin: [-200, 400, 24] },
    { type: 'ammo_rg', origin: [200, -400, 24] },
    { type: 'weapon_pg', origin: [-700, 300, 24] },
    { type: 'ammo_pg', origin: [700, -300, 24] },
    // BFG on top of a pillar: rocket/grenade/plasma-jump up for it
    { type: 'weapon_bfg', origin: [480, 480, 224 + 24] },
    { type: 'ammo_bfg', origin: [-480, -480, 224 + 24] },
    { type: 'armor_red', origin: [864, 864, 128 + 24] },
    { type: 'armor_yellow', origin: [-864, -864, 128 + 24] },
    { type: 'ammo_rl', origin: [-864, 864, 128 + 24] },
    { type: 'ammo_rl', origin: [300, 700, 24] },
    { type: 'ammo_lg', origin: [864, -864, 128 + 24] },
    // powerups on the 64-unit crates ("125 fps" ledges) and the floor corners
    { type: 'powerup_quad', origin: [0, 560, 64 + 24] },
    { type: 'powerup_regen', origin: [0, -560, 64 + 24] },
    { type: 'powerup_haste', origin: [-600, -600, 24] },
    { type: 'ammo_sg', origin: [250, 150, 24] },
    { type: 'ammo_sg', origin: [-250, -150, 24] },
    { type: 'health', origin: [480, 300, 24] },
    { type: 'health', origin: [-480, -300, 24] },
    { type: 'health', origin: [-480, 300, 24] },
    { type: 'health', origin: [480, -300, 24] },
    { type: 'armor_shard', origin: [-300, 960, 128 + 24] },
    { type: 'armor_shard', origin: [-360, 960, 128 + 24] },
    { type: 'armor_shard', origin: [300, -960, 128 + 24] },
    { type: 'armor_shard', origin: [360, -960, 128 + 24] },
    { type: 'health_small', origin: [960, 380, 40] },
    { type: 'health_small', origin: [960, 520, 90] },
    { type: 'health_small', origin: [-960, -380, 40] },
    { type: 'health_small', origin: [-960, -520, 90] },
  ];

  const spawns = [
    [-800, 0, 24.125, 0], [800, 0, 24.125, 180],
    [0, 800, 24.125, -90], [0, -800, 24.125, 90],
    [860, 860, 152.125, -135], [-860, -860, 152.125, 45],
    [-860, 860, 152.125, -45], [860, -860, 152.125, 135],
    [300, 300, 24.125, -135], [-300, -300, 24.125, 45],
  ].map(([x, y, z, yaw]) => ({ origin: [x, y, z], yaw }));

  return {
    id: 'savanna', name: 'Savanna Pit',
    theme: {
      sky: 0xf3b27a, skyTop: 0x6aa6d8, fog: 0xf0c49a, fogNear: 900, fogFar: 4200,
      sun: 0xfff0d6, ambient: 0xffd6aa, ground: 0x8a6a4a,
      mats: {
        sand: 0xd9b46c, wall: 0xb07a4f, stone: 0xa89b88, wood: 0x8b5a33,
        crate: 0xa0703f, pad: 0x40e0a0,
      },
    },
    // CTF bases: on the north / south walkways, reached by the jump pads
    flags: { red: [0, 960, 152.125], blue: [0, -960, 152.125] },
    brushes, jumppads, items, spawns,
    decor: 'savanna',
  };
}

// ------------------------------------------------------------ Frost Temple
function frostTemple() {
  const brushes = [];
  const S = 896;
  // outer ring floor at z=0 with a sunken pit in the middle (z=-128)
  brushes.push(box([-S - 64, -S - 64, -192], [S + 64, S + 64, -128], 'ice'));
  // ring floor segments around pit [-384,384]
  brushes.push(box([-S, 384, -128], [S, S, 0], 'snow'));
  brushes.push(box([-S, -S, -128], [S, -384, 0], 'snow'));
  brushes.push(box([384, -384, -128], [S, 384, 0], 'snow'));
  brushes.push(box([-S, -384, -128], [-384, 384, 0], 'snow'));
  // walls
  brushes.push(box([-S - 64, S, -128], [S + 64, S + 64, 512], 'wall'));
  brushes.push(box([-S - 64, -S - 64, -128], [S + 64, -S, 512], 'wall'));
  brushes.push(box([S, -S, -128], [S + 64, S, 512], 'wall'));
  brushes.push(box([-S - 64, -S, -128], [-S, S, 512], 'wall'));

  // stairs down into the pit on the east and west sides (16-unit steps)
  for (let i = 0; i < 8; i++) {
    const top = -16 * (i + 1);
    brushes.push(box([352 - i * 32, -96, -128], [384 - i * 32, 96, top], 'stone'));
    brushes.push(box([-384 + i * 32, -96, -128], [-352 + i * 32, 96, top], 'stone'));
  }
  // bridge across the pit north-south
  brushes.push(box([-64, -384, -16], [64, 384, 0], 'wood'));
  // central pillar island in the pit
  brushes.push(box([-48, -48, -128], [48, 48, 0], 'stone'));

  // raised shrines in the corners, 64 high ("125" ledges) with ramps
  const shrine = [[576, 576, 0], [S, S, 64]];
  const shrines = [shrine, mx(shrine), my(shrine), my(mx(shrine))];
  for (const s of shrines) brushes.push(box(s[0], s[1], 'stone'));
  const sr = [[576, 352, 0], [736, 576, 64]];
  brushes.push(ramp(sr[0], sr[1], '+y'));
  brushes.push(ramp(mx(sr)[0], mx(sr)[1], '+y'));
  brushes.push(ramp(my(sr)[0], my(sr)[1], '-y'));
  brushes.push(ramp(my(mx(sr))[0], my(mx(sr))[1], '-y'));

  // high ledges along east/west walls (192) reached by jump pads
  brushes.push(box([768, -256, 0], [S, 256, 192], 'stone'));
  brushes.push(box([-S, -256, 0], [-768, 256, 192], 'stone'));

  // cover columns on the ring
  for (const [x, y] of [[0, 640], [0, -640], [-560, 0], [560, 0]]) {
    brushes.push(box([x - 32, y - 32, 0], [x + 32, y + 32, 288], 'ice'));
  }
  brushes.push(box([-320, 520, 0], [-224, 616, 40], 'crate'));
  brushes.push(box([224, -616, 0], [320, -520, 40], 'crate'));

  const jumppads = [
    pad([-128, -216, -128], [-560, -60, 60]),
    pad([128, 216, -128], [560, 60, 60]),
    pad([660, -200, 0], [832, 0, 250]),
    pad([-660, 200, 0], [-832, 0, 250]),
  ];

  const items = [
    { type: 'weapon_rl', origin: [0, -250, -128 + 24] },
    { type: 'weapon_gl', origin: [0, 250, -128 + 24] },
    { type: 'weapon_lg', origin: [832, 0, 192 + 24] },
    { type: 'weapon_rg', origin: [-832, 0, 192 + 24] },
    { type: 'weapon_sg', origin: [0, 740, 24] },
    { type: 'weapon_lg', origin: [0, -740, 24] },
    { type: 'health_mega', origin: [0, 0, 24] },
    { type: 'armor_red', origin: [-760, 760, 64 + 24] },
    { type: 'armor_yellow', origin: [760, -760, 64 + 24] },
    { type: 'armor_yellow', origin: [-760, -760, 64 + 24] },
    { type: 'health_large', origin: [760, 760, 64 + 24] },
    { type: 'ammo_rl', origin: [250, -250, -128 + 24] },
    { type: 'ammo_gl', origin: [-250, 250, -128 + 24] },
    { type: 'ammo_mg', origin: [-480, 700, 24] },
    { type: 'powerup_quad', origin: [-100, 150, -128 + 24] },
    { type: 'powerup_invis', origin: [560, 300, 24] },
    { type: 'powerup_flight', origin: [-832, 160, 192 + 24] },
    { type: 'powerup_battlesuit', origin: [100, -150, -128 + 24] },
    { type: 'ammo_mg', origin: [480, -700, 24] },
    { type: 'weapon_pg', origin: [560, -300, 24] },
    { type: 'ammo_pg', origin: [-560, -300, 24] },
    { type: 'weapon_bfg', origin: [0, 640, 288 + 24] },
    { type: 'ammo_bfg', origin: [0, -640, 288 + 24] },
    { type: 'ammo_lg', origin: [832, 160, 192 + 24] },
    { type: 'ammo_rg', origin: [-832, -160, 192 + 24] },
    { type: 'ammo_lg', origin: [480, 700, 24] },
    { type: 'ammo_sg', origin: [-480, -700, 24] },
    { type: 'health', origin: [-250, -250, -128 + 24] },
    { type: 'health', origin: [250, 250, -128 + 24] },
    { type: 'health', origin: [600, 0, 24] },
    { type: 'health', origin: [-600, 0, 24] },
    { type: 'armor_shard', origin: [0, 100, 24] },
    { type: 'armor_shard', origin: [0, -100, 24] },
  ];

  const spawns = [
    [-700, 0, 24.125, 0], [700, 200, 24.125, 180],
    [0, 560, 24.125, -90], [0, -560, 24.125, 90],
    [-760, 760, 88.125, -45], [760, -760, 88.125, 135],
    [200, -200, -103.875, 135], [-200, 200, -103.875, -45],
    [832, -180, 216.125, 180], [-832, 180, 216.125, 0],
  ].map(([x, y, z, yaw]) => ({ origin: [x, y, z], yaw }));

  return {
    id: 'frost', name: 'Frost Temple',
    theme: {
      sky: 0xcfe3f5, skyTop: 0x5a7fb8, fog: 0xd8e6f2, fogNear: 700, fogFar: 3600,
      sun: 0xeaf4ff, ambient: 0xbcd4ff, ground: 0x6d7f96,
      mats: {
        snow: 0xeef4fa, ice: 0x9fd0ea, wall: 0x7c8ea8, stone: 0x9aa4b2, wood: 0x7a5a44,
        crate: 0x8a6a4c, pad: 0x60a0ff,
      },
    },
    // cold ground fog pooling in the central pit (rendered as a fluid sim)
    fogVolumes: [{ min: [-384, -384, -128], max: [384, 384, -52], color: [0.8, 0.87, 0.97], dist: 150 }],
    // CTF bases: the two diagonal shrines
    flags: { red: [-760, 760, 88.125], blue: [760, -760, 88.125] },
    brushes, jumppads, items, spawns,
    decor: 'frost',
  };
}

export const ARENAS = { savanna: savannaPit, frost: frostTemple };
// registered, and listed as playable (a test server loads no Quake 3 maps)
for (const [id, build] of Object.entries(ARENAS)) {
  registerMap(id, build);
  if (!MAP_LIST.some((m) => m.id === id)) MAP_LIST.push({ id, name: build().name });
}
